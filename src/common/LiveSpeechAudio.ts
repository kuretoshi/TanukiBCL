import { StonePcm } from './VoiceStoneAudio';

/** Short overlapping utterances. The native worker performs the actual Silero VAD.
 * The energy gate here only avoids submitting silence and never decides a word. */
export class LiveSpeechAudio {
	private chunks: { at: number; samples: Float32Array; rate: number }[] = [];
	private started = 0;
	private voiced = 0;
	private submitted = 0;
	private pendingMs = 0;
	private dirty = false;
	append(samples: Float32Array, rate: number, at: number): void {
		if (!samples.length || rate < 16000 || !Number.isFinite(rate)) return;
		const end = at + (samples.length * 1000) / rate;
		if (this.chunks.length && at - this.chunks[this.chunks.length - 1].at > 500) this.reset();
		let energy = 0;
		for (const s of samples) if (Number.isFinite(s)) energy += s * s;
		this.chunks.push({ at, samples: samples.slice(), rate });
		this.chunks = this.chunks.filter((c) => c.at + (c.samples.length * 1000) / c.rate > end - 8000);
		if (energy / samples.length >= 0.000001) {
			if (!this.started) this.started = at;
			this.voiced = end;
			this.dirty = true;
		}
		if (!this.started) this.chunks = this.chunks.filter((c) => c.at > end - 300);
		this.pendingMs = this.started
			? this.pendingMs + (samples.length * 1000) / rate
			: this.chunks.reduce((ms, c) => ms + (c.samples.length * 1000) / c.rate, 0);
	}
	ended(now: number): boolean {
		return this.started > 0 && this.dirty && now - this.started >= 150 && now - this.voiced >= 350;
	}
	take(now: number): Uint8Array | undefined {
		return this.takeLive(now, false)?.wav;
	}
	takeLive(now: number, transform: boolean) {
		if (!this.started || !this.dirty || now - this.started < 150) return;
		const final = this.ended(now);
		// Additional previews never advance the normal NG / task submission clock.
		const heroOnly = !final && now - Math.max(this.started, this.submitted) < 1200;
		// Use complete 400 ms audio steps, independent of microphone and polling jitter.
		// Keep the trailing samples in the buffer for the next preview or final pass.
		const stepMs = 400;
		if (heroOnly && (!transform || this.pendingMs < stepMs)) return;
		this.pendingMs = heroOnly ? this.pendingMs % stepMs : 0;
		let remaining = this.chunks.reduce((ms, c) => ms + (c.samples.length * 1000) / c.rate, 0) - this.pendingMs;
		const pcm = new StonePcm();
		for (const c of this.chunks) {
			if (remaining <= 0) break;
			const count = Math.round((remaining * c.rate) / 1000);
			pcm.append(count < c.samples.length ? c.samples.subarray(0, count) : c.samples, c.rate);
			remaining -= (c.samples.length * 1000) / c.rate;
		}
		if (!heroOnly) this.submitted = now;
		this.dirty = transform; // Keep the final pass even when speech stops exactly at a preview.
		const wav = pcm.wav();
		if (final) this.reset();
		return wav && { wav, heroOnly, final };
	}
	reset(): void {
		this.chunks = [];
		this.started = this.voiced = this.submitted = this.pendingMs = 0;
		this.dirty = false;
	}
}
