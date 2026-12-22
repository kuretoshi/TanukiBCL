import assert from 'node:assert/strict';
import { build } from 'esbuild';

const built = await build({
	stdin: {
		contents: `export { HeroSpeech } from './src/renderer/voice/heroSpeech';
			export { voiceStoneRecognition } from './src/renderer/voice/voiceStoneRecognition';
			export { GameState } from './src/common/AmongUsState';`,
		resolveDir: process.cwd(),
		loader: 'ts',
	},
	bundle: true,
	platform: 'node',
	format: 'esm',
	write: false,
	define: { 'import.meta.env.DEV': 'false' },
	plugins: [
		{
			name: 'ipc',
			setup(b) {
				b.onResolve({ filter: /electron-bridge$/ }, () => ({ path: 'ipc', namespace: 'test' }));
				b.onLoad({ filter: /.*/, namespace: 'test' }, () => ({
					contents: 'export const ipcRenderer=globalThis.__stoneVisibilityIpc;',
				}));
			},
		},
	],
});
const originals = {
	now: Date.now,
	interval: globalThis.setInterval,
	clear: globalThis.clearInterval,
	window: globalThis.window,
	document: globalThis.document,
};
let now = 10000,
	speech,
	descriptor,
	allowed = true;
const sent = [],
	pending = [];
const node = () => ({ connect() {}, disconnect() {} });
const context = {
	sampleRate: 48000,
	destination: node(),
	createScriptProcessor: node,
	createGain: () => ({ ...node(), gain: { value: 1 } }),
};
const game = {
	mod: 'NoS',
	nosAddonIds: ['tanuki.bcl.roles'],
	isHost: true,
	lobbyCode: 'TEST',
	gameState: undefined,
	players: [{ id: 1, isLocal: true }, { id: 3 }],
};
const stone = (request, playerId = 1) => ({
	playerId,
	kind: 'stone',
	request,
	expires: now + 5000,
	words: [],
	maxCharacters: 8,
});
const ready = () => new Promise((r) => setImmediate(r));
try {
	globalThis.__stoneVisibilityIpc = {
		send: (...args) => sent.push(args),
		invoke: async (name, ...args) => {
			if (name === 'NOS_HERO_SPEECH_STATE') return descriptor;
			assert.equal(name, 'VOICE_STONE_LOCAL_TRANSCRIBE');
			return new Promise((resolve, reject) => pending.push({ args, resolve, reject }));
		},
	};
	Date.now = () => now;
	globalThis.setInterval = () => 0;
	globalThis.clearInterval = () => {};
	globalThis.window = {
		Vosk: {
			createModel: async () => ({
				terminate() {},
				KaldiRecognizer: class {
					events = {};
					on(name, callback) {
						this.events[name] = callback;
					}
					remove() {}
					acceptWaveform() {}
					setWords() {}
				},
			}),
		},
	};
	globalThis.document = { createElement: () => ({}), head: { appendChild: (element) => element.onload() } };
	const {
		HeroSpeech,
		voiceStoneRecognition: view,
		GameState,
	} = await import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].contents).toString('base64')}`);
	game.gameState = GameState.TASKS;
	speech = new HeroSpeech(context);
	speech.setContext(game);
	speech.setInput('local', node(), 1, () => allowed);
	speech.setInput('web', node(), 3, () => true);
	speech.setPeerPlatform('web', 'web');
	descriptor = { pid: 99, session: 'a'.repeat(32), players: [stone(1), stone(1, 3)] };
	await speech.poll();
	await speech.poll();
	assert.deepEqual(view.getSnapshot(), { engine: 'vosk', phase: 'listening', text: '' });
	const capture = speech.captures.get(1).recognizer;
	speech.captures
		.get(3)
		.recognizer.events.result({ result: { text: '他人の声', result: [{ word: '他人', conf: 1 }] } });
	assert.equal(view.getSnapshot().text, '', 'Host-recognised remote speech never replaces the local display');
	capture.events.partialresult({ result: { partial: 'インポスター' } });
	assert.equal(view.getSnapshot().text, '', 'An unfinished hypothesis is not presented as a final transcript');
	capture.events.result({ result: { text: 'えっと', result: [{ word: 'えっと', conf: .1 }] } });
	assert.equal(view.getSnapshot().text, 'えっと');
	assert.equal(view.getSnapshot().word, undefined, 'Low-confidence speech is visible without becoming a stone');
	capture.events.result({
		result: {
			text: '音 ポスター',
			result: [
				{ word: '音', conf: 0.9 },
				{ word: 'ポスター', conf: 0.841748 },
			],
		},
	});
	assert.deepEqual(view.getSnapshot(), {
		engine: 'vosk',
		phase: 'result',
		text: 'えっと 音 ポスター',
		word: '音ポスター',
	});
	assert.equal(sent.find((m) => m[0] === 'NOS_HERO_SPEECH_WORD' && m[2] === 1)?.[5], '音ポスター');
	const completed = view.getSnapshot();
	capture.events.result({ result: { text: '猫', result: [{ word: '猫', conf: 1 }] } });
	assert.equal(view.getSnapshot(), completed, 'A replay cannot replace the adopted word');
	descriptor.players = [stone(0)];
	await speech.poll();
	assert.equal(view.getSnapshot(), completed, 'The latest result survives the ability returning to idle');
	descriptor.players = [stone(2)];
	await speech.poll();
	assert.equal(view.getSnapshot().text, '', 'A new recording clears the previous transcript');
	speech.setContext({ ...game, gameState: GameState.DISCUSSION });
	await speech.poll();
	assert.equal(view.getSnapshot(), undefined, 'Meeting clears the display even before its old descriptor disappears');
	speech.setContext(game);
	await speech.poll();
	speech.setContext({ ...game, players: [{ id: 1, isLocal: true, isDead: true }] });
	await speech.poll();
	assert.equal(view.getSnapshot(), undefined, "A stale descriptor cannot reveal a dead player's transcript");
	speech.setContext(game);
	await speech.poll();
	allowed = false;
	await speech.poll();
	assert.equal(view.getSnapshot(), undefined, 'Muting clears the local display');
	allowed = true;
	descriptor.players = [];
	await speech.poll();
	assert.equal(view.getSnapshot(), undefined, 'Losing the role clears its text');

	// Use the real buffered capture path; only native inference is represented by
	// a deferred IPC response. This checks async display ownership and stale jobs.
	now = 20000;
	descriptor = {
		pid: 99,
		session: 'b'.repeat(32),
		localNeuralConfigured: true,
		players: [{ ...stone(0), recognizer: 'local', recordStarted: 0, recordUntil: 0 }],
	};
	await speech.poll();
	function arm(request) {
		descriptor.players = [
			{
				...stone(request),
				recognizer: 'local-neural',
				recordStarted: now,
				recordUntil: now + 5000,
				expires: now + 25000,
			},
		];
	}
	async function speak() {
		now += 200;
		speech.recordings.get('1|stone').processor.onaudioprocess({
			inputBuffer: {
				getChannelData: () => new Float32Array(9600).fill(0.1),
			},
		});
		now += 350;
		await speech.poll();
	}
	arm(10);
	await speech.poll();
	assert.equal(view.getSnapshot().engine, 'sensevoice', 'Display follows the actual selected engine');
	await speak();
	assert.equal(view.getSnapshot().phase, 'processing');
	assert.equal(pending[0].args.at(-1), true, 'Capture explicitly requests transcript details');
	pending[0].resolve({ text: 'インポスターが来た', word: 'インポスター', sent: true });
	await ready();
	assert.deepEqual(view.getSnapshot(), {
		engine: 'sensevoice',
		phase: 'result',
		text: 'インポスターが来た',
		word: 'インポスター',
	});
	arm(11);
	await speech.poll();
	await speak();
	pending[1].resolve({ text: 'あの', word: '候補', sent: false });
	await ready();
	assert.equal(view.getSnapshot().text, 'あの');
	assert.equal(
		view.getSnapshot().word,
		undefined,
		'A transcript is visible but an unsent candidate is never presented as adopted'
	);
	await speak();
	pending[2].resolve({ text: 'あの 猫です', word: '猫', sent: true });
	await ready();
	assert.equal(
		view.getSnapshot().text,
		'あの 猫です',
		'Neural retries replace the cumulative transcript without duplication'
	);
	arm(12);
	await speech.poll();
	await speak();
	arm(13);
	await speech.poll();
	pending[3].resolve({ text: '古い音声', word: '古い', sent: true });
	await ready();
	assert.equal(view.getSnapshot().text, '', 'A late result cannot overwrite a newer request');
	await speak();
	speech.setContext({ ...game, lobbyCode: 'OTHER' });
	pending[4].resolve({ text: '前の部屋', word: '部屋', sent: true });
	await ready();
	assert.equal(view.getSnapshot(), undefined, 'Lobby change discards pending text');
	speech.setContext(game);
	descriptor.session = 'c'.repeat(32);
	arm(14);
	await speech.poll();
	await speak();
	pending[5].reject(new Error('native inference failed'));
	await ready();
	assert.equal(view.getSnapshot().phase, 'error', 'Inference failure is visible');
	arm(15);
	await speech.poll();
	await speak();
	speech.dispose();
	speech = new HeroSpeech(context);
	speech.setContext(game);
	speech.setInput('local', node(), 1, () => allowed);
	await speech.poll();
	pending[6].reject(new Error('old audio engine failed after disposal'));
	await ready();
	assert.equal(
		view.getSnapshot().phase,
		'listening',
		"An old engine cannot replace a new engine's display with a late failure"
	);
	speech.dispose();
	assert.equal(view.getSnapshot(), undefined, 'Disposing the audio engine clears all displayed speech');
	console.log(
		'PASS stone recognition display: Vosk/SenseVoice full text and selected word, local-only results, retries, stale requests, meeting/death/mute/role/lobby cleanup and errors'
	);
} finally {
	speech?.dispose();
	Date.now = originals.now;
	globalThis.setInterval = originals.interval;
	globalThis.clearInterval = originals.clear;
	globalThis.window = originals.window;
	globalThis.document = originals.document;
	delete globalThis.__stoneVisibilityIpc;
}
