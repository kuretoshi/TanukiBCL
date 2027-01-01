import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { link, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { once } from 'node:events';
import { build } from 'esbuild';

async function integratedJapanese(root) {
	const hash = createHash('sha256');
	for await (const bytes of createReadStream(join(root, 'sensevoice/model.int8.onnx'))) hash.update(bytes);
	return hash.digest('hex') === '4d6896718ca71263daeaaa3f62b3b3191652df73c4498df789a5e7c2066cd462';
}

const { AbortSignal, Buffer, console, fetch, process, setTimeout, TextDecoder, URL } = globalThis;
const root = resolve(import.meta.dirname, '..');
const children = [];
const captionFlags = [];
const handlers = new Map();
const listeners = new Map();
const changes = new Set();
const settings = {
	obsCaptions: false,
	obsCaptionPeers: true,
	obsCaptionShowNames: true,
	obsCaptionPlayerColors: true,
	obsCaptionTextColor: '#ffffff',
	obsCaptionFontFamily: '',
	obsCaptionFontSize: 0,
	obsCaptionOutlineColor: 'white',
	obsCaptionOutlineCount: 1,
	obsCaptionOutlineColors: [],
	obsCaptionOutlineWidths: [],
};
const event = { sender: { id: 1 } };
const captionTest = {
	track(child) {
		children.push(child);
		const write = child.stdin.write.bind(child.stdin);
		child.stdin.write = (line, ...args) => {
			const { vad, captions } = JSON.parse(line);
			if (vad) captionFlags.push(captions);
			return write(line, ...args);
		};
	},
	store: {
		store: settings,
		get: (key) => settings[key],
		set(key, value) {
			settings[key] = value;
			for (const change of changes) change(settings);
		},
		onDidAnyChange(callback) {
			changes.add(callback);
			return () => changes.delete(callback);
		},
	},
	ipcRenderer: {
		invoke: (name, ...args) => handlers.get(name)(event, ...args),
		send: (name, ...args) => listeners.get(name)(event, ...args),
	},
};

globalThis.captionTest = captionTest;
const source = await build({
	absWorkingDir: root,
	stdin: {
		resolveDir: root,
		contents: `export { registerObsCaptions } from './src/main/obsCaptions';
			export { ObsCaptionSource } from './src/main/obsCaptionSource';
			export { prepareJapaneseSpeech } from './src/main/japaneseSpeech';
			export { sharedSpeechRoot, sharedSpeechState } from './src/main/sharedSpeech';
			export { ObsCaptionCapture } from './src/renderer/voice/obsCaptionCapture';`,
	},
	bundle: true,
	write: false,
	format: 'esm',
	platform: 'node',
	plugins: [
		{
			name: 'caption-test',
			setup(plugin) {
				plugin.onResolve({ filter: /settingsStore$|electron-bridge$|^node:child_process$/ }, ({ path }) => ({
					path,
					namespace: 'test',
				}));
				plugin.onLoad({ filter: /settingsStore$/, namespace: 'test' }, () => ({
					contents: 'export default globalThis.captionTest.store;',
				}));
				plugin.onLoad({ filter: /electron-bridge$/, namespace: 'test' }, () => ({
					contents: 'export const { ipcRenderer } = globalThis.captionTest;',
				}));
				plugin.onLoad({ filter: /^node:child_process$/, namespace: 'test' }, () => ({
					contents: `import { spawn as nativeSpawn } from 'child_process';
				export function spawn(...args) { const child = nativeSpawn(...args); globalThis.captionTest.track(child); return child; }`,
				}));
			},
		},
	],
});
const {
	registerObsCaptions,
	ObsCaptionSource,
	prepareJapaneseSpeech,
	sharedSpeechRoot,
	sharedSpeechState,
	ObsCaptionCapture,
} = await import(`data:text/javascript;base64,${Buffer.from(source.outputFiles[0].contents).toString('base64')}`);

const speaker = { id: 'peer:test', name: 'あお', color: '#132ed1' };
const localSpeaker = { id: 'local', name: '自分', color: '#c51111' };
const folder = await mkdtemp(join(tmpdir(), 'tbcl-obs-ja-'));
try {
	const base = join(folder, 'Speech', 'sherpa-2.0.2');
	const adapted = join(folder, 'ObsCaptions', 'ja-v1');
	assert.equal(await prepareJapaneseSpeech(base), base);
	const installed = sharedSpeechRoot();
	if (sharedSpeechState(installed) === 'ready') {
		await mkdir(join(base, 'sensevoice'), { recursive: true });
		// A locally trained model already contains ja-v1. Exercise both that selection
		// and the original external-adapter checks with the preserved stock weights.
		let stock = join(installed, 'sensevoice/model.int8.onnx');
		const manifest = await readFile(join(installed, 'sensevoice/complete.json'), 'utf8').catch((error) => {
			if (error.code !== 'ENOENT') throw error;
			return '{}';
		});
		if (JSON.parse(manifest).localAdaptation?.integratedJapaneseGraph || (await integratedJapanese(installed))) {
			assert.equal(await prepareJapaneseSpeech(installed), installed, 'avoid applying ja-v1 twice');
			stock = join(installed, '../../ObsCaptions/ja-v1/sensevoice/shared.onnx');
		}
		await link(stock, join(base, 'sensevoice/model.int8.onnx'));
		for (const file of ['sensevoice/tokens.txt', 'silero_vad.onnx']) {
			await link(join(installed, file), join(base, file));
		}
		assert.equal(await prepareJapaneseSpeech(base), adapted);
		assert.equal(await prepareJapaneseSpeech(base), adapted);
		await writeFile(join(adapted, 'sensevoice/model.int8.onnx'), 'broken');
		assert.equal(await prepareJapaneseSpeech(base), base, 'damaged adapter falls back to shared speech');
		await rm(join(base, 'sensevoice/tokens.txt'));
		await writeFile(join(base, 'sensevoice/tokens.txt'), 'replacement');
		assert.equal(await prepareJapaneseSpeech(base), base, 'never combine files from different installs');
	}
} finally {
	await rm(folder, { recursive: true });
}

// Continuous Japanese should survive the old 3.5-second cut, but never overflow the worker.
{
	const requests = [];
	const originalInvoke = captionTest.ipcRenderer.invoke;
	const originalSend = captionTest.ipcRenderer.send;
	captionTest.ipcRenderer.send = () => {};
	captionTest.ipcRenderer.invoke = async (_, __, wav) =>
		requests.push((Buffer.from(wav, 'base64').length - 44) / 32000);
	const processor = { bufferSize: 2048, connect() {}, disconnect() {} };
	const capture = new ObsCaptionCapture({
		sampleRate: 16000,
		createScriptProcessor: () => processor,
		createGain: () => ({ gain: {}, connect() {}, disconnect() {} }),
	});
	try {
		capture.attach({ connect() {}, disconnect() {} }, () => localSpeaker);
		const feed = async (blocks, value) => {
			const samples = new Float32Array(2048).fill(value);
			for (let i = 0; i < blocks; i++) {
				processor.onaudioprocess({ inputBuffer: { getChannelData: () => samples } });
				await Promise.resolve();
			}
		};
		await feed(32, 0.1);
		await feed(4, 0);
		assert.ok(requests[0] < 1.4 && requests.at(-1) >= 4, 'preview and complete phrase');
		await feed(75, 0.1);
		assert.ok(Math.max(...requests) >= 7.5 && Math.max(...requests) <= 8);
	} finally {
		capture.close();
		captionTest.ipcRenderer.invoke = originalInvoke;
		captionTest.ipcRenderer.send = originalSend;
	}
}
const browser = new ObsCaptionSource();
const localUrl = await browser.open();
const getPage = () => fetch(localUrl);
const getCaptions = (url = localUrl) => fetch(`${url}/captions`).then((res) => res.json());
try {
	assert.match(await (await getPage()).text(), /speaker\.textContent = name/);
	assert.match(await (await getPage()).text(), /new EventSource/);
	assert.equal((await fetch(new URL('/captions', localUrl))).status, 404);
	const response = await fetch(`${localUrl}/events`, { signal: AbortSignal.timeout(5000) });
	assert.match(response.headers.get('Content-Type'), /text\/event-stream/);
	const stream = response.body.getReader();
	let buffered = '';
	const decode = new TextDecoder();
	async function nextCaptionEvent() {
		while (!buffered.includes('\n\n')) {
			const chunk = await stream.read();
			assert.equal(chunk.done, false);
			buffered += decode.decode(chunk.value, { stream: true });
		}
		const end = buffered.indexOf('\n\n');
		const data = buffered
			.slice(0, end)
			.split('\n')
			.find((line) => line.startsWith('data: '));
		buffered = buffered.slice(end + 2);
		return JSON.parse(data.slice(6));
	}
	try {
		assert.deepEqual((await nextCaptionEvent()).lines, []);
		browser.show(speaker, 'すぐ表示');
		assert.equal((await nextCaptionEvent()).lines[0].text, 'すぐ表示');
		browser.clear();
		assert.deepEqual((await nextCaptionEvent()).lines, []);
	} finally {
		await stream.cancel();
	}
	browser.show(speaker, '<あいう>');
	browser.show({ id: 'local', name: '自分' }, 'おはよう');
	assert.deepEqual((await getCaptions()).lines, [
		{ name: 'あお', color: '#132ed1', text: '<あいう>' },
		{ name: '自分', text: 'おはよう' },
	]);
	browser.showNames = false;
	assert.deepEqual((await getCaptions()).lines, [
		{ name: '', color: '#132ed1', text: '<あいう>' },
		{ name: '', text: 'おはよう' },
	]);
	browser.showNames = true;
	browser.textColor = '#83aaff';
	browser.colorSpeakers = false;
	assert.deepEqual(await getCaptions(), {
		textColor: '#83aaff',
		fontFamily: '',
		fontSize: 0,
		outlineColor: 'white',
		outlineColors: ['#ffffff'],
		outlineWidths: [0],
		lines: [
			{ name: 'あお', text: '<あいう>' },
			{ name: '自分', text: 'おはよう' },
		],
	});
	browser.show({ id: 'peer:green', name: 'みどり' }, 'こんにちは');
	browser.show({ id: 'peer:red', name: 'あか' }, '聞こえます');
	assert.deepEqual(
		(await getCaptions()).lines.map(({ name }) => name),
		['自分', 'みどり', 'あか']
	);
	browser.show({ id: 'peer:green', name: 'みどり' }, 'もう一言');
	assert.deepEqual(
		(await getCaptions()).lines.map(({ name }) => name),
		['自分', 'あか', 'みどり']
	);
	browser.maxSpeakers = 1;
	assert.deepEqual(
		(await getCaptions()).lines.map((line) => line.name),
		['みどり']
	);
	browser.maxSpeakers = 20;
	assert.deepEqual(
		(await getCaptions()).lines.map((line) => line.name),
		['あお', '自分', 'あか', 'みどり']
	);
	for (let i = 0; i < 21; i++) browser.show({ id: 'test' + i, name: String(i) }, 'test');
	assert.equal((await getCaptions()).lines.length, 20);
	browser.clear();
	assert.deepEqual((await getCaptions()).lines, []);
} finally {
	browser.close();
}

function checkRecognizedSpeakers(lines) {
	for (const player of [speaker, localSpeaker]) {
		const line = lines.find(({ name }) => name === player.name);
		assert.equal(line?.color, player.color);
		assert.match(line.text, /[ぁ-んァ-ン一-龯]/u);
		if (process.env.BCL_EXPECT_CAPTION) {
			assert.ok(line.text.includes(process.env.BCL_EXPECT_CAPTION), 'expected Japanese term in caption');
		}
	}
}

const model = sharedSpeechRoot();
const sample = model && (process.env.BCL_OBS_CAPTION_TEST_WAV || join(model, 'sensevoice/ja.wav'));
const wav = sample
	? await readFile(sample).catch((error) => {
			if (error.code !== 'ENOENT' || process.env.BCL_OBS_CAPTION_TEST_WAV) throw error;
		})
	: undefined;
async function waitForCaptionLines(url, count, attempts) {
	let lines = [];
	for (let attempt = 0; lines.length < count && attempt < attempts; attempt++) {
		await new Promise((resolve) => setTimeout(resolve, 100));
		lines = (await getCaptions(url)).lines;
	}
	return lines;
}

async function verifySharedSpeech(wav) {
	const service = registerObsCaptions(
		{
			handle: (name, handler) => handlers.set(name, handler),
			on: (name, listener) => listeners.set(name, listener),
		},
		(id) => id === 1
	);
	try {
		const status = handlers.get('OBS_CAPTIONS_STATUS');
		const transcribe = handlers.get('OBS_CAPTIONS_TRANSCRIBE');
		assert.deepEqual(await status(), { state: 'ready', modelInstalled: true, url: undefined });
		captionTest.store.set('obsCaptions', true);
		const { url } = await status();
		captionTest.store.set('obsCaptionFontFamily', 'Yu Gothic');
		captionTest.store.set('obsCaptionFontSize', 56);
		captionTest.store.set('obsCaptionOutlineColor', 'black');
		const style = await getCaptions(url);
		assert.equal(style.fontFamily, 'Yu Gothic');
		assert.equal(style.fontSize, 56);
		assert.equal(style.outlineColor, 'black');
		assert.deepEqual(style.outlineColors, ['#000000']);
		captionTest.store.set('obsCaptionOutlineCount', 3);
		captionTest.store.set('obsCaptionOutlineColors', ['#eeee66', '#001155', '#ffaaaa']);
		captionTest.store.set('obsCaptionOutlineWidths', [2, 0, 6]);
		assert.deepEqual((await getCaptions(url)).outlineColors, ['#eeee66', '#001155', '#ffaaaa']);
		assert.deepEqual((await getCaptions(url)).outlineWidths, [2, 0, 6]);
		captionTest.store.set('obsCaptionOutlineCount', 2);
		assert.deepEqual((await getCaptions(url)).outlineColors, ['#eeee66', '#001155']);
		assert.deepEqual((await getCaptions(url)).outlineWidths, [2, 0]);
		captionTest.store.set('obsCaptionOutlineCount', 3);
		assert.deepEqual((await getCaptions(url)).outlineColors, ['#eeee66', '#001155', '#ffaaaa']);
		assert.deepEqual((await getCaptions(url)).outlineWidths, [2, 0, 6]);
		captionTest.store.set('obsCaptionFontFamily', '');
		captionTest.store.set('obsCaptionFontSize', 0);
		captionTest.store.set('obsCaptionOutlineColor', 'white');
		captionTest.store.set('obsCaptionOutlineCount', 1);
		captionTest.store.set('obsCaptionOutlineColors', []);
		captionTest.store.set('obsCaptionOutlineWidths', []);
		const defaults = await getCaptions(url);
		assert.equal(defaults.fontFamily, '');
		assert.equal(defaults.fontSize, 0);
		assert.equal(defaults.outlineColor, 'white');
		assert.deepEqual(defaults.outlineColors, ['#ffffff']);
		assert.deepEqual(defaults.outlineWidths, [0]);
		assert.equal(children.length, 0, 'turning captions on without active audio does not load the model');
		await transcribe({ sender: { id: 2 } }, speaker, wav.toString('base64'));
		assert.equal(children.length, 0, 'only the main voice renderer can submit audio');
		const processors = [];
		const capture = new ObsCaptionCapture({
			sampleRate: 16000,
			createScriptProcessor() {
				const processor = { bufferSize: 2048, connect() {}, disconnect() {} };
				processors.push(processor);
				return processor;
			},
			createGain: () => ({ gain: {}, connect() {}, disconnect() {} }),
		});
		for (let i = 0; i < 500 && !children.length; i++) await new Promise((resolve) => setTimeout(resolve, 20));
		assert.equal(children.length, 1, 'active capture prepares the model before speech');
		assert.equal(children[0].spawnargs.at(-1), await prepareJapaneseSpeech(model));
		if (process.env.BCL_EXPECT_OBS_JA === '1' && children[0].spawnargs.at(-1) === model)
			assert(await integratedJapanese(model), 'expected integrated Japanese speech');
		capture.attach({ connect() {}, disconnect() {} }, () => speaker);
		capture.attach({ connect() {}, disconnect() {} }, () => localSpeaker);
		const feed = (input) => {
			for (const processor of processors) processor.onaudioprocess({ inputBuffer: { getChannelData: () => input } });
		};
		try {
			const feedChunk = (offset) => {
				const samples = new Float32Array(2048);
				for (let i = 0; i < samples.length && offset + 2 * i < wav.length; i++) {
					samples[i] = wav.readInt16LE(offset + 2 * i) / 32768;
				}
				feed(samples);
			};
			let offset = 44;
			for (; offset < Math.min(wav.length, 44 + 16 * 4096); offset += 4096) feedChunk(offset);
			if (!process.env.BCL_OBS_CAPTION_TEST_WAV) {
				const [preview] = await waitForCaptionLines(url, 1, 75);
				assert.equal(preview?.name, speaker.name, 'long speech displays a preview before the rest arrives');
			}
			for (; offset < wav.length; offset += 4096) feedChunk(offset);
			for (let i = 0; i < 4; i++) feed(new Float32Array(2048));
			const lines = await waitForCaptionLines(url, 2, 50);
			assert.equal(lines.length, 2, 'overlapping speech from two inputs appears as separate captions');
			captionTest.store.set('obsCaptionMaxSpeakers', 1);
			assert.equal((await getCaptions(url)).lines.length, 1);
			captionTest.store.set('obsCaptionMaxSpeakers', 3);
			assert.equal((await getCaptions(url)).lines.length, 2);
			checkRecognizedSpeakers(lines);
			assert.ok(captionFlags.length > 0 && captionFlags.every((flag) => flag === true), 'request laughter for OBS');
			assert.equal(children.length, 1);
			capture.clear();
			assert.equal(children[0].exitCode, null, 'clearing a game phase keeps the active model ready');
			assert.deepEqual((await getCaptions(url)).lines, []);
			const exited = once(children[0], 'exit');
			captionTest.store.set('obsCaptions', false);
			await exited;
			assert.deepEqual((await getCaptions(url)).lines, []);
			captionTest.store.set('obsCaptions', true);
			assert.equal((await status()).url, url);
			assert.equal(children.length, 1, 'reenabling captions waits for new audio');
		} finally {
			capture.close();
		}
		console.log('PASS shared Japanese model, voice capture, speaker attribution, and model release');
	} finally {
		service.close();
	}
}

if (sharedSpeechState(model) === 'ready' && wav) {
	await verifySharedSpeech(wav);
} else if (process.env.BCL_EXPECT_OBS_JA === '1') {
	assert.fail('Japanese caption model test was required but the model or audio fixture is missing');
} else {
	console.log('SKIP native recognition: shared model or Japanese WAV fixture is unavailable');
}
console.log('PASS local OBS browser source, speaker colors, text color, and clearing');
