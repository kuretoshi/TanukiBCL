// Serialized into the audio worklet. Each peer has its own estimate and stereo delay line.
export function registerAutoPitchProcessor() {
	const scope = globalThis as unknown as {
		sampleRate: number;
		AudioWorkletProcessor: new () => { port: MessagePort };
		registerProcessor: (name: string, processor: unknown) => void;
	};
	const rate = scope.sampleRate;
	const stride = Math.max(1, Math.round(rate / 8000));
	const analysisRate = rate / stride;
	const pitchLowpass = 1 - Math.exp((-2 * Math.PI * 850) / rate);
	const minLag = Math.floor(analysisRate / 380);
	const maxLag = Math.ceil(analysisRate / 70);
	const fadeLength = Math.round(rate * 0.005);
	const bufferLength = Math.ceil(rate * 0.04);
	// Aim for a moderately high disguise voice without extreme shifts at either end.
	const correction = (hz: number) => Math.max(0.6, Math.min(2.25, 220 / hz));

	// Measure the shifted voice around the first harmonics of 220 Hz and in
	// wider bands above them. Reference power shares sum to one, so distance
	// and player volume don't determine the correction.
	const centers = [220, 440, 660, 880, 1100, 1350, 1650, 2020, 2490, 3030, 3700];
	const reference = [0.14, 0.17, 0.18, 0.15, 0.105, 0.065, 0.055, 0.045, 0.035, 0.03, 0.025];
	const gainStep = 1 - Math.exp(-1 / (rate * 0.045));

	class TimbreBand {
		b: number;
		a1: number;
		a2: number;
		z1 = new Float64Array(2);
		z2 = new Float64Array(2);
		power = 0;
		average = 0;
		gain = 0;
		target = 0;

		constructor(center: number) {
			// Constant-peak bandpass biquad, bandwidth at least 120 Hz.
			const w = (2 * Math.PI * center) / rate;
			const alpha = Math.sin(w) / (2 * Math.min(8, center / 120));
			this.b = alpha / (1 + alpha);
			this.a1 = (2 * Math.cos(w)) / (1 + alpha);
			this.a2 = (alpha - 1) / (1 + alpha);
		}

		filter(x: number, c: number) {
			const input = this.b * x;
			const y = input + this.z1[c];
			this.z1[c] = this.a1 * y + this.z2[c];
			this.z2[c] = this.a2 * y - input;
			this.power += y * y;
			if (c === 0) this.gain += gainStep * (this.target - this.gain);
			return y * this.gain;
		}
	}

	class AutoPitchProcessor extends scope.AudioWorkletProcessor {
		static get parameterDescriptors() {
			return [{ name: 'timbre', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' }];
		}
		bands = centers.map((center) => new TimbreBand(center));
		timbre = 0;
		filtering = false;
		profileFrames = 0;
		frame = new Float32Array(Math.round(analysisRate * 0.04));
		correlation = new Float32Array(maxLag + 2);
		sum = 0;
		low1 = 0;
		low2 = 0;
		count = 0;
		cursor = 0;
		previous = 0;
		older = 0;
		baseline = 0;
		period = rate / 150;
		targetRatio = 1.25;
		ratio = this.targetRatio;
		delay = rate * 0.018;
		jump = 0;
		fade = 0;
		write = 0;
		channels = [new Float32Array(bufferLength), new Float32Array(bufferLength)];
		stopped = false;

		constructor() {
			super();
			this.port.onmessage = (event) => {
				if (event.data === 'stop') this.stopped = true;
			};
		}

		// Look for the first strong repetition, including when harmonics dominate the fundamental.
		detectPitch() {
			const data = this.frame;
			let mean = 0;
			for (let i = 0; i < data.length; i++) mean += data[i];
			mean /= data.length;
			let energy = 0;
			for (let i = 0; i < data.length; i++) {
				data[i] -= mean;
				energy += data[i] * data[i];
			}
			if (energy < data.length * 0.000001) return 0;

			const scores = this.correlation;
			let best = 0;
			for (let lag = minLag - 1; lag <= maxLag + 1; lag++) {
				let cross = 0,
					power = 0;
				for (let i = lag; i < data.length; i++) {
					const a = data[i],
						b = data[i - lag];
					cross += a * b;
					power += a * a + b * b;
				}
				scores[lag] = power > 0 ? (2 * cross) / power : 0;
				if (lag > minLag && scores[lag - 1] > scores[lag - 2] && scores[lag - 1] >= scores[lag])
					best = Math.max(best, scores[lag - 1]);
			}
			if (best < 0.72) return 0;
			for (let lag = minLag; lag <= maxLag; lag++) {
				const left = scores[lag - 1],
					peak = scores[lag],
					right = scores[lag + 1];
				if (peak < best * 0.92 || peak <= left || peak < right) continue;
				const offset = (right - left) / (2 * (2 * peak - left - right));
				return analysisRate / (lag + offset);
			}
			return 0;
		}

		updateTimbre(voiced: boolean) {
			if (!this.filtering) return;
			let power = 0;
			for (const band of this.bands) power += band.power;
			if (this.timbre && voiced && power > 1e-6) {
				// Learn the speaker's spectral balance over many vowels. Keep the
				// quick changes that distinguish syllables, and ignore sibilants.
				this.profileFrames = Math.min(12, this.profileFrames + 1);
				for (let i = 0; i < this.bands.length; i++) {
					const band = this.bands[i];
					const share = band.power / power;
					band.average += (share - band.average) / this.profileFrames;
					// The parallel filters overlap. Limit cuts and boosts to about 8 dB
					// and add only the change to the original shifted signal.
					const ratio = (reference[i] / Math.max(0.003, band.average)) ** 0.6;
					band.target = Math.max(0.4, Math.min(2.4, ratio)) - 1;
				}
			}
			// Let the filters ring out before skipping the bank for quiet peers.
			this.filtering = this.timbre > 0 && power >= 1e-12;
			for (const band of this.bands) {
				band.power = 0;
				if (!this.filtering) {
					band.z1.fill(0);
					band.z2.fill(0);
				}
			}
		}

		trackPitch() {
			const hz = this.detectPitch();
			this.updateTimbre(hz > 0 && this.previous > 0);
			if (!hz) return; // Hold the last correction through pauses and unvoiced consonants.
			this.period = rate / hz;
			if (!this.previous) {
				// Start correcting the first syllable while the median window fills.
				this.targetRatio = correction(hz);
			} else if (this.older) {
				const low = Math.min(this.older, this.previous);
				const high = Math.max(this.older, this.previous);
				const median = Math.min(high, Math.max(low, hz));
				// Follow the speaker's register slowly enough to preserve inflection.
				this.baseline = this.baseline ? this.baseline + 0.08 * (median - this.baseline) : median;
				this.targetRatio = correction(this.baseline);
			}
			this.older = this.previous;
			this.previous = hz;
		}

		read(channel: Float32Array, delay: number) {
			let index = this.write - delay;
			if (index < 0) index += bufferLength;
			const i = Math.floor(index);
			const next = i + 1 === bufferLength ? 0 : i + 1;
			return channel[i] + (channel[next] - channel[i]) * (index - i);
		}

		process(inputs: Float32Array[][], outputs: Float32Array[][], parameters: Record<string, Float32Array>) {
			if (this.stopped) return false;
			const input = inputs[0],
				output = outputs[0];
			const timbre = parameters.timbre[0];
			const mixStep = 1 / (rate * 0.02);
			for (let i = 0; i < output[0].length; i++) {
				// Vary the delay to transpose. Crossfade to a read position a whole
				// number of pitch periods away before either end of the buffer.
				this.ratio += (this.targetRatio - this.ratio) / (rate * (this.baseline ? 0.045 : 0.012));
				this.delay += 1 - this.ratio;
				if (!this.fade && (this.delay < rate * 0.01 || this.delay > rate * 0.026)) {
					const periods = Math.max(1, Math.round((rate * 0.016) / this.period));
					this.jump = (this.delay < rate * 0.01 ? 1 : -1) * periods * this.period;
					this.fade = fadeLength;
				}
				const t = this.fade / fadeLength;
				const weight = t * t * (3 - 2 * t);
				this.timbre += Math.max(-mixStep, Math.min(mixStep, timbre - this.timbre));
				let mono = 0;
				for (let c = 0; c < output.length; c++) {
					const channel = this.channels[c];
					const sample = input[c]?.[i] ?? 0;
					channel[this.write] = Number.isFinite(sample) ? sample : 0;
					mono += channel[this.write];
					const a = this.read(channel, this.delay);
					const shifted = this.fade ? a * weight + this.read(channel, this.delay + this.jump) * (1 - weight) : a;
					let change = 0;
					if (this.timbre > 0 && shifted !== 0) this.filtering = true;
					if (this.filtering) {
						for (let k = 0; k < this.bands.length; k++) change += this.bands[k].filter(shifted, c);
					}
					output[c][i] = shifted + this.timbre * change;
				}
				if (this.fade && --this.fade === 0) this.delay += this.jump;
				if (++this.write === bufferLength) this.write = 0;
				// Keep strong upper resonances from producing spurious pitch periods
				// when downsampling. Only the detector receives this low-pass signal.
				this.low1 += pitchLowpass * (mono / output.length - this.low1);
				this.low2 += pitchLowpass * (this.low1 - this.low2);
				this.sum += this.low2;
				if (++this.count === stride) {
					this.frame[this.cursor++] = this.sum / stride;
					this.sum = this.count = 0;
					if (this.cursor === this.frame.length) {
						this.trackPitch();
						this.cursor = 0;
					}
				}
			}
			return true;
		}
	}
	scope.registerProcessor('disguise-auto-pitch', AutoPitchProcessor);
}
