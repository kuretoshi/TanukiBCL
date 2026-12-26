import type { ObsCaptionSpeaker } from '../../common/ObsCaptions';
import { encodeCaptionWav } from '../../common/ObsCaptionAudio';
import { IpcHandlerMessages, IpcMessages } from '../../common/ipc-messages';
import { ipcRenderer } from '../lib/electron-bridge';

// The shared worker accepts 16 kHz mono PCM in the same WAV format as TanukiBCL.
class SpeechPcm {
	private readonly pcm = new Int16Array(128_000);
	private count = 0;
	private phase = 0;
	private sum = 0;
	private frames = 0;

	append(samples: Float32Array, sampleRate: number): void {
		for (const sample of samples) {
			if (this.count === this.pcm.length) break;
			this.sum += Math.max(-1, Math.min(1, sample));
			this.frames++;
			this.phase += 16_000;
			if (this.phase < sampleRate) continue;
			this.pcm[this.count++] = Math.round((this.sum / this.frames) * 32767);
			this.phase -= sampleRate;
			this.sum = this.frames = 0;
		}
	}

	wav(): string | undefined {
		if (this.count < 1600) return;
		const bytes = encodeCaptionWav(this.pcm.subarray(0, this.count));
		let binary = '';
		for (let offset = 0; offset < bytes.length; offset += 8192) {
			binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
		}
		return btoa(binary);
	}
}

export interface ObsCaptionTap {
	connect: () => void;
	disconnect: () => void;
}

interface Utterance {
	speaker: ObsCaptionSpeaker;
	wav: string;
	at: number;
}

export class ObsCaptionCapture {
	private readonly silent: GainNode;
	private readonly taps = new Map<ObsCaptionTap, () => void>();
	private readonly queue = new Map<string, Utterance>();
	private sending = false;

	constructor(private readonly context: AudioContext) {
		this.silent = context.createGain();
		this.silent.gain.value = 0;
		this.silent.connect(context.destination);
		ipcRenderer.send(IpcMessages.OBS_CAPTIONS_CAPTURE_ACTIVE, true);
	}

	attach(source: AudioNode, getSpeaker: () => ObsCaptionSpeaker | undefined): ObsCaptionTap {
		const processor = this.context.createScriptProcessor(2048, 1, 1);
		const rate = this.context.sampleRate;
		const lead = new Float32Array(processor.bufferSize);
		let hasLead = false;
		let active:
			{ speaker: ObsCaptionSpeaker; pcm: SpeechPcm; frames: number; quiet: number; previewAt: number } | undefined;
		const reset = () => {
			hasLead = false;
			active = undefined;
		};
		processor.onaudioprocess = ({ inputBuffer }) => {
			if (rate < 16_000) return;
			const speaker = getSpeaker();
			const input = inputBuffer.getChannelData(0);
			let energy = 0;
			if (speaker) for (const sample of input) energy += sample * sample;
			// Silero in the shared worker verifies speech. This gate keeps silence out of its queue.
			const voiced = energy / input.length >= 0.000001;
			if (active && speaker && (active.speaker.name !== speaker.name || active.speaker.color !== speaker.color)) {
				reset();
			}
			if (!active && voiced) {
				active = { speaker, pcm: new SpeechPcm(), frames: 0, quiet: 0, previewAt: 0 };
				if (hasLead) active.pcm.append(lead, rate);
			}
			if (active) {
				if (speaker) active.pcm.append(input, rate);
				active.frames += input.length;
				active.quiet = voiced ? 0 : active.quiet + input.length;
				// Keep Japanese words and their context together. Prefer a breath over a fixed cut.
				const ended =
					active.quiet >= rate * 0.36 ||
					(active.frames >= rate * 3.5 && active.quiet >= rate * 0.12) ||
					active.frames >= rate * 7.5;
				// A preview uses the full segment so far. Leave the worker available for queued finished speech.
				const preview =
					voiced && !this.sending && active.frames < rate * 7 && active.frames - active.previewAt >= rate * 1.15;
				if (ended || preview) {
					const wav = active.pcm.wav();
					if (wav) this.enqueue({ speaker: active.speaker, wav, at: Date.now() });
					if (ended) reset();
					else active.previewAt = active.frames;
				}
			} else if (speaker) {
				lead.set(input);
				hasLead = true;
			} else {
				hasLead = false;
			}
		};
		const tap = {
			connect: () => source.connect(processor),
			disconnect: () => {
				if (!this.taps.delete(tap)) return;
				processor.onaudioprocess = null;
				source.disconnect(processor);
				processor.disconnect();
				reset();
			},
		};
		this.taps.set(tap, reset);
		tap.connect();
		processor.connect(this.silent);
		return tap;
	}

	private enqueue(utterance: Utterance): void {
		this.queue.delete(utterance.speaker.id);
		this.queue.set(utterance.speaker.id, utterance);
		if (this.queue.size > 4) this.queue.delete(this.queue.keys().next().value);
		if (!this.sending) void this.flush();
	}

	private async flush(): Promise<void> {
		this.sending = true;
		try {
			while (this.queue.size) {
				const utterance = this.queue.values().next().value as Utterance;
				this.queue.delete(utterance.speaker.id);
				if (Date.now() - utterance.at > 5000) continue;
				await ipcRenderer.invoke(IpcHandlerMessages.OBS_CAPTIONS_TRANSCRIBE, utterance.speaker, utterance.wav);
			}
		} catch {
			this.queue.clear();
		} finally {
			this.sending = false;
		}
	}

	clear(): void {
		this.queue.clear();
		for (const reset of this.taps.values()) reset();
		ipcRenderer.send(IpcMessages.OBS_CAPTIONS_CLEAR);
	}

	close(): void {
		this.queue.clear();
		for (const tap of this.taps.keys()) tap.disconnect();
		this.silent.disconnect();
		ipcRenderer.send(IpcMessages.OBS_CAPTIONS_CAPTURE_ACTIVE, false);
	}
}
