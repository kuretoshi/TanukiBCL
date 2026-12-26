import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import electron from 'electron';
import { build } from 'esbuild';
import { registerAutoPitchProcessor } from '../src/renderer/voice/autoPitchProcessor.ts';

// Feed complete 40 ms windows to two independent worklets, including a pause,
// a noisy microphone and a single octave outlier between stable vowels.
let Processor;
runInNewContext(`(${registerAutoPitchProcessor.toString()})();`, {
	sampleRate: 48000,
	AudioWorkletProcessor: class {
		port = {};
	},
	registerProcessor: (_, value) => {
		Processor = value;
	},
});
const high = new Processor(),
	low = new Processor();
let seed = 91;
function feed(processor, hz, noise = 0) {
	const samples = new Float32Array(128);
	const output = new Float32Array(128);
	for (let block = 0; block < 15; block++) {
		for (let i = 0; i < samples.length; i++) {
			seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
			const phase = (2 * Math.PI * hz * (128 * block + i)) / 48000;
			samples[i] = 0.1 * Math.sin(phase) + noise * (seed / 4294967296 - 0.5);
		}
		assert.ok(processor.process([[samples]], [[output]], { timbre: [0.7] }));
		assert.ok(output.every(Number.isFinite));
	}
}
for (let i = 0; i < 10; i++) feed(high, 0, 0.03);
assert.equal(high.previous, 0);
for (let i = 0; i < 5; i++) {
	feed(high, 280, 0.01);
	feed(low, 105, 0.01);
	if (i === 1) assert.ok(Math.abs(high.ratio * 280 - 220) < 8, 'correct the first syllable promptly');
}
const ratio = low.targetRatio;
const profile = low.bands.map((band) => band.average);
for (let i = 0; i < 10; i++) feed(low, 0, i % 2 ? 0 : 0.03);
assert.equal(low.targetRatio, ratio);
assert.deepEqual(
	low.bands.map((band) => band.average),
	profile,
	'silence and noise must not train the tone profile'
);
assert.notDeepEqual(
	high.bands.map((band) => band.average),
	profile,
	'tone profiles are per speaker'
);
feed(low, 210);
assert.ok(Math.abs(low.targetRatio - ratio) < 0.01);
assert.ok(high.targetRatio < 1 && low.targetRatio > 1);
low.port.onmessage({ data: 'stop' });
assert.equal(low.process([], []), false);

async function render(effects) {
	const results = [];
	for (const [rate, hz, strength] of [
		[48000, 100, 100],
		[44100, 155, 100],
		[16000, 220, 100],
		[48000, 300, 100],
		[96000, 255, 100],
		[48000, 80, 100],
		[48000, 145, 0],
	]) {
		const ctx = new OfflineAudioContext(2, rate * 2, rate);
		await effects.prepareSourceFilter(ctx);
		const fx = effects.createAutoPitchEffect(ctx, strength);
		const source = ctx.createBufferSource();
		source.buffer = ctx.createBuffer(2, rate * 2, rate);
		const left = source.buffer.getChannelData(0);
		const right = source.buffer.getChannelData(1);
		for (let i = 0; i < rate * 1.5; i++) {
			const phase = (2 * Math.PI * hz * i) / rate;
			// A stronger second harmonic must not cause octave errors.
			left[i] = 0.08 * Math.sin(phase) + 0.12 * Math.sin(phase * 2) + 0.04 * Math.sin(phase * 3);
			right[i] = left[i] * 0.25;
		}
		source.connect(fx.input);
		fx.output.connect(ctx.destination);
		source.start();
		const audio = await ctx.startRendering();
		const a = audio.getChannelData(0),
			b = audio.getChannelData(1);
		for (let i = 0; i < a.length; i++) {
			if (!Number.isFinite(a[i] + b[i]) || Math.abs(a[i]) >= 1) throw Error('Invalid output');
			if (strength === 0 && a[i] !== left[i]) throw Error('Zero strength should bypass the effect');
			if (Math.abs(a[i] * 0.25 - b[i]) > 1e-5) throw Error('Lost stereo position');
			if (i > rate * 1.6 && Math.abs(a[i]) > 1e-6) throw Error('Unexpected noise after speech');
		}
		// Only search below the second harmonic of the expected output.
		let peak = 0,
			best = 0;
		for (let f = 80; f < 280; f++) {
			let re = 0,
				im = 0;
			for (let i = rate; i < rate * 1.5; i++) {
				const phase = (2 * Math.PI * f * i) / rate;
				re += a[i] * Math.cos(phase);
				im += a[i] * Math.sin(phase);
			}
			const power = re * re + im * im;
			if (power > best) {
				best = power;
				peak = f;
			}
		}
		if (Math.sqrt(best) / rate < 0.001) throw Error('Inaudible output');
		results.push({ rate, hz, strength, peak });
		effects.disconnectProcessingEffect(fx);
	}

	// Two voices with identical pitch and different harmonic envelopes. Change
	// only tone matching during playback, and compare the normalized spectra.
	const rate = 48000;
	async function renderTone(tilt) {
		const ctx = new OfflineAudioContext(1, rate * 2, rate);
		await effects.prepareSourceFilter(ctx);
		const fx = effects.createAutoPitchEffect(ctx, 100, 0);
		const source = ctx.createBufferSource();
		source.buffer = ctx.createBuffer(1, ctx.length, rate);
		const data = source.buffer.getChannelData(0);
		for (let h = 1; h <= 16; h++) {
			const f = h * 200;
			const magnitude =
				(0.22 + Math.exp(-(((f - 650) / 220) ** 2)) + 0.8 * Math.exp(-(((f - 1600) / 400) ** 2))) * h ** tilt;
			for (let i = 0; i < data.length; i++) data[i] += magnitude * Math.sin((2 * Math.PI * f * i) / rate + h * h);
		}
		const max = data.reduce((peak, sample) => Math.max(peak, Math.abs(sample)), 0);
		for (let i = 0; i < data.length; i++) data[i] *= 0.4 / max;
		source.connect(fx.input);
		fx.output.connect(ctx.destination);
		source.start();
		const steps = [70, 100, 0].map((value, i) => ({ value, at: ctx.suspend(0.5 * (i + 1)) }));
		const rendering = ctx.startRendering();
		for (const { value, at } of steps) {
			await at;
			effects.updateAutoPitchStrength(fx, 100, value);
			await ctx.resume();
		}
		const samples = (await rendering).getChannelData(0);
		effects.disconnectProcessingEffect(fx);
		for (const sample of samples)
			if (!Number.isFinite(sample) || Math.abs(sample) >= 1) throw Error('Invalid transition');
		return [0, 0.5, 1, 1.5].map((start) => {
			const magnitudes = [];
			for (let h = 1; h <= 16; h++) {
				let re = 0,
					im = 0;
				for (let i = 0; i < rate / 5; i++) {
					const phase = (2 * Math.PI * 220 * h * i) / rate;
					const sample = samples[start * rate + 12000 + i];
					re += sample * Math.cos(phase);
					im += sample * Math.sin(phase);
				}
				magnitudes.push(Math.hypot(re, im) / (rate / 5));
			}
			const level = Math.hypot(...magnitudes);
			if (level < 0.005) throw Error('Expected harmonics at the corrected pitch');
			return { level, shape: magnitudes.map((m) => m / level) };
		});
	}
	const dark = await renderTone(-0.8),
		bright = await renderTone(0.3);
	const distances = dark.map(({ shape }, step) => Math.hypot(...shape.map((m, i) => m - bright[step].shape[i])));
	for (const voice of [dark, bright]) {
		for (const { level } of voice) {
			if (Math.abs(20 * Math.log10(level / voice[0].level)) > 3)
				throw Error('Tone processing changed level by over 3 dB');
		}
	}
	return { results, distances };
}

const bundle = await build({
	stdin: {
		contents: "export * from './src/renderer/voiceEffect'; export * from './src/renderer/voice/sourceFilterEffect';",
		resolveDir: process.cwd(),
	},
	bundle: true,
	format: 'iife',
	globalName: 'effects',
	target: 'chrome132',
	minify: true,
	write: false,
});
const script = `${bundle.outputFiles[0].text}\n(${render.toString()})(effects)`;
await mkdir('.cache', { recursive: true });
const dir = await mkdtemp(resolve('.cache/auto-pitch-'));
try {
	const runner = resolve(dir, 'runner.cjs');
	await writeFile(resolve(dir, 'empty.html'), '<!doctype html>');
	await writeFile(
		runner,
		`
		const { app, BrowserWindow } = require('electron');
		app.setPath('userData', __dirname);
		app.whenReady().then(async () => {
			const win = new BrowserWindow({ show: false });
			await win.loadFile('empty.html');
			const rows = await win.webContents.executeJavaScript(${JSON.stringify(script)});
			console.log('RESULT:' + JSON.stringify(rows));
			app.exit(0);
		}).catch(error => { console.error(error); app.exit(1); });
	`
	);
	const env = { ...process.env };
	delete env.ELECTRON_RUN_AS_NODE;
	const result = spawnSync(electron, [runner], { env, encoding: 'utf8', windowsHide: true, timeout: 30000 });
	assert.equal(result.status, 0, result.stderr || String(result.error));
	const { results: rows, distances } = JSON.parse(
		result.stdout
			.split(/\r?\n/)
			.find((line) => line.startsWith('RESULT:'))
			.slice(7)
	);
	console.table(rows);
	console.log('Harmonic envelope distance at 0%, 70%, 100%, then 0%:', distances);
	assert.ok(distances[1] < distances[0] * 0.75, 'default tone matching brings bright and dark voices closer');
	assert.ok(distances[2] < distances[1], 'full tone matching further reduces the gap');
	assert.ok(Math.abs(distances[3] - distances[0]) < 0.01, 'zero restores the pitch-only sound');
	for (const row of rows) {
		const expected = row.strength === 0 ? row.hz : Math.min(220, 2.25 * row.hz);
		assert.ok(Math.abs(row.peak - expected) <= 2, JSON.stringify(row));
	}
} finally {
	await rm(dir, { recursive: true, force: true, maxRetries: 3 });
}
