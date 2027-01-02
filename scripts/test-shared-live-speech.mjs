import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const dir = await mkdtemp(join(tmpdir(), 'tanuki-live-speech-'));
const realNow = Date.now,
	realInterval = globalThis.setInterval,
	realClear = globalThis.clearInterval;
let now = 10000;
async function load(entry, name, plugins = []) {
	const b = await build({
		entryPoints: [entry],
		bundle: true,
		platform: 'node',
		format: 'esm',
		write: false,
		define: { 'import.meta.env.DEV': 'false' },
		plugins,
	});
	const file = join(dir, name + '.mjs');
	await writeFile(file, b.outputFiles[0].contents);
	return import(pathToFileURL(file));
}
try {
	Date.now = () => now;
	const { LiveSpeechAudio } = await load('src/common/LiveSpeechAudio.ts', 'audio');
	const { StonePcm } = await load('src/common/VoiceStoneAudio.ts', 'wav');
	const voice = Float32Array.from({ length: 4800 }, (_, i) => Math.sin(i * 0.03) * 0.1);
	const a = new LiveSpeechAudio();
	for (let i = 0; i < 20; i++) a.append(new Float32Array(4800), 48000, 10000 + i * 100);
	assert.equal(a.take(12500), undefined, 'silence never submits');
	for (let i = 0; i < 12; i++) a.append(voice, 48000, 13000 + i * 100);
	assert(a.take(14200));
	assert.equal(a.take(14201), undefined);
	a.append(voice, 48000, 14200);
	assert(a.take(14650).length > 40000, 'overlap preserves a word crossing an intermediate boundary');
	assert.equal(a.take(14800), undefined, 'silence flush occurs only once');
	for (let i = 0; i < 300; i++) a.append(voice, 48000, 15000 + i * 100);
	assert(a.take(45000).length <= 44 + 8100 * 32, 'continuous speech has bounded memory');
	a.append(voice, 48000, 46000);
	a.reset();
	assert.equal(a.take(46500), undefined, 'muting/request changes discard PCM');
	const jittered = new LiveSpeechAudio();
	for (let i = 0; i < 11; i++) {
		jittered.append(voice, 48000, 1000 + i * 100);
		if (i === 5 || i === 10) {
			const clip = jittered.takeLive(1100 + i * 100, true);
			assert.equal(clip.wav.length, 44 + (i === 5 ? 400 : 800) * 32, 'preview boundaries follow PCM, not poll jitter');
		}
	}
	assert.equal(jittered.takeLive(2450, true).wav.length, 44 + 1100 * 32, 'the final pass keeps the whole tail');
	const pcm = new StonePcm();
	pcm.append(voice, 48000);
	const wav = pcm.wav();
	const sent = [],
		handlers = new Map();
	let resolve,
		calls = 0,
		profile;
	globalThis.__live = {
		status: { enabled: true },
		isWarm: false,
		get profile() {
			return profile;
		},
		sent,
		transcribeText: async () => {
			calls++;
			return new Promise((r) => (resolve = r));
		},
	};
	const mock = {
		name: 'native-mock',
		setup(b) {
			// Exercise the production matcher even when the Windows reading helper is unavailable.
			b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'no-ime' }));
			b.onLoad({ filter: /.*/, namespace: 'no-ime' }, () => ({
				contents: 'export const app={getAppPath(){throw Error("No IME")}};',
			}));
			b.onResolve({ filter: /\.\/localStoneSpeech$/ }, () => ({ path: 'local', namespace: 'mock' }));
			b.onResolve({ filter: /\.\/nosAddonLink$/ }, () => ({ path: 'link', namespace: 'mock' }));
			b.onLoad({ filter: /.*/, namespace: 'mock' }, ({ path }) => ({
				contents:
					path === 'local'
						? 'export const localSpeechStatus=()=>globalThis.__live.status;export const localStoneWorker={get isWarm(){return globalThis.__live.isWarm},idle(){},close(){},transcribeText:(...a)=>globalThis.__live.transcribeText(...a)}'
						: 'export const nosAddonLink={current:()=>globalThis.__live.profile,endpoint:()=>1234,sendCommand:(pid,kind,fields)=>{globalThis.__live.sent.push({pid,kind,fields});return true}}',
			}));
		},
	};
	const { registerHeroSpeechBridge } = await load('src/main/heroSpeechBridge.ts', 'bridge', [mock]);
	const context = {
		pid: 99,
		state: {
			mod: 'NoS',
			nosAddonIds: ['tanuki.bcl.roles'],
			gameState: 2,
			isHost: false,
			players: [{ id: 1, isLocal: true }, { id: 2 }],
		},
	};
	const close = registerHeroSpeechBridge(
		{ handle: (n, f) => handlers.set(n, f), on: (n, f) => handlers.set(n, f) },
		() => context,
		(id) => id === 42
	);
	const session = 'a'.repeat(32),
		event = { sender: { id: 42 } };
	const hero = { playerId: 1, kind: 'hero', request: 1, words: ['蒸着', 'じょうちゃく'], expires: 15000 };
	const ng = { playerId: 1, kind: 'ng', request: 2, words: ['タスク', 'たすく'], expires: 11400 };
	profile = { session, unixMs: now, channels: { speech: [hero, ng] } };
	const poll = () => handlers.get('NOS_HERO_SPEECH_STATE')(event);
	const transcribe = (refs, player = 1, at = now, ev = event) =>
		handlers.get('HERO_SPEECH_LOCAL_TRANSCRIBE')(ev, session, player, refs, at, wav);
	const refs = [
		{ kind: 'hero', request: 1 },
		{ kind: 'ng', request: 2 },
	];
	poll();
	const first = transcribe(refs);
	assert.equal(calls, 1);
	assert.equal(await transcribe(refs), false, 'one pending clip per speaker');
	now = 12000;
	ng.expires = 13400;
	poll();
	resolve('じょうちゃく。タスクだ。');
	assert.equal(await first, true);
	assert.deepEqual(
		sent.map((s) => s.fields.speechKind).sort(),
		['hero', 'ng'],
		'full transcript satisfies both canonical jobs after an NG heartbeat renewal'
	);
	now++;
	const duplicate = transcribe(refs);
	resolve('蒸着、タスク');
	await duplicate;
	assert.equal(sent.length, 2, 'reports are deduplicated');
	assert.equal(await transcribe(refs, 2), false, 'another PC microphone is not owned');
	assert.equal(await transcribe(refs, 1, now - 6000), false, 'old audio rejected');
	assert.equal(await transcribe(refs, 1, now + 1000), false, 'future audio rejected');
	assert.equal(
		await transcribe(refs, 1, now, { sender: { id: 9 } }),
		false,
		'settings/untrusted renderer cannot submit'
	);
	assert.equal(await transcribe([{ kind: 'hero', request: 99 }]), false, 'arbitrary requests rejected');
	now++;
	hero.request = 3;
	const custom = transcribe([{ kind: 'hero', request: 3 }]);
	resolve('変身');
	await custom;
	assert.equal(sent.length, 2, 'default transformation does not override a custom phrase');
	now++;
	const changed = transcribe([{ kind: 'hero', request: 3 }]);
	hero.words = ['闇落ち'];
	poll();
	resolve('蒸着');
	await changed;
	assert.equal(sent.length, 2, 'a late result cannot use replaced words');
	now++;
	const handedOff = transcribe([{ kind: 'hero', request: 3 }]);
	handlers.get('NOS_HERO_SPEECH_STATE')(event, []);
	resolve('闇落ち');
	assert.equal(await handedOff, false, 'handoff cancels the old recognizer even when the job is unchanged');
	assert.equal(sent.length, 2);
	poll();
	now++;
	const absent = transcribe([{ kind: 'hero', request: 3 }]);
	context.state.nosAddonIds = [];
	poll();
	resolve('闇落ち');
	await absent;
	assert.equal(sent.length, 2, 'addon loss cancels pending results');
	const before = calls;
	assert.equal(await transcribe(refs), false);
	assert.equal(calls, before, 'no addon starts no worker');
	context.state.nosAddonIds = ['tanuki.bcl.roles'];
	for (const [i, text] of ['タスクを終わらせます', '今からタスクを終わらせます', '最後に残ったのはタスク', '今から、タ ス クを終わらせます！', 'いまからたすくをおわらせます', '今から投票します'].entries()) {
		now++;
		ng.request = 100 + i;
		ng.expires = now + 1400;
		profile = { session, unixMs: now, channels: { speech: [ng] } };
		poll();
		const previousReports = sent.length;
		const sentenceResult = transcribe([{ kind: 'ng', request: ng.request }]);
		resolve(text);
		assert.equal(await sentenceResult, i < 5, 'shared model checks the whole sentence for the assigned NG word');
		assert.equal(sent.length - previousReports, i < 5 ? 1 : 0, 'sentence match sends exactly the corresponding NG command');
	}
	for (const [i, text] of ['これはエヌジーワードです', 'ＮＧワードです', 'エムジーワードです'].entries()) {
		now += 100;
		ng.request = 200 + i;
		ng.words = ['NGワード'];
		ng.expires = now + 1400;
		profile = { session, unixMs: now, channels: { speech: [ng] } };
		const previousReports = sent.length;
		const result = transcribe([{ kind: 'ng', request: ng.request }]);
		resolve(text);
		assert.equal(await result, i < 2, 'shared-model NG initialism uses its Japanese pronunciation');
		assert.equal(sent.length - previousReports, i < 2 ? 1 : 0);
	}
	now++;
	const armedHero = { ...hero, request: 300, words: ['蒸着', 'じょうちゃく'], expires: now + 5000 };
	profile = { session, unixMs: now, channels: { speech: [armedHero, ng] } };
	poll();
	const beforePreview = sent.length;
	const preview = [{ kind: 'hero', request: armedHero.request, partial: true }];
	const homophone = transcribe(preview);
	resolve('乗着');
	assert.equal(await homophone, false, 'previews cannot apply a final-only homophone correction');
	now++;
	const early = transcribe(preview);
	resolve('ここからジョウ チャクしてタスクを');
	assert.equal(await early, true);
	now++;
	const late = transcribe([{ ...preview[0], partial: false }]);
	resolve('ここから蒸着してタスクを終わらせます');
	assert.equal(await late, false);
	assert.deepEqual(sent.slice(beforePreview).map((s) => s.fields.speechKind), ['hero'], 'first match sends just one hero report');
	const shot = { ...hero, request: 700000001, words: ['GOシュート', 'ゴーシュート', 'Go shoot'], expires: now + 5000 };
	profile = { session, unixMs: now, channels: { speech: [shot] } };
	poll();
	const beforeShot = sent.length;
	async function hearShot(text, partial = false) {
		const result = transcribe([{ kind: 'hero', request: shot.request, partial }], 1, ++now);
		resolve(text);
		return result;
	}
	assert.equal(await hearShot('5シュート', true), false);
	for (const text of ["ゴー", "シュート", "5", "シュート！", "ゴーシュー", "豪州", "ゴー、しよう", "豪州との試合", "5シュート目", "GO", "shoot"]) assert.equal(await hearShot(text), false, text);
	assert.equal(await hearShot('ゴ州ト！'), true);
	assert.equal(await hearShot('ゴーシュート！'), false);
	assert.deepEqual(sent.slice(beforeShot).map(s => s.fields), [{ playerId: 1, request: shot.request, speechKind: 'hero' }]);
	const { heardTransformation } = await load('src/common/HeroSpeech.ts', 'shot');
	for (const text of ["ゴ州と", "５シュート！", "五 シュート", "５州と", "豪州と", "合州ト", "ゴ州ュート", "五シュト", "ゴシュート", "ごうしゅうと", "ウ州ト", "ォ州ュート", "5シュ途", "利オシュート", "利王 シュート", "剛州ト", "理オ シュート"]) {
		assert(heardTransformation(text, shot.words, true), text);
		assert(!heardTransformation(text, shot.words, false), text);
	}
	assert(!heardTransformation('5シュート', ['ゴーシュート']));
	assert(heardTransformation('GOシュート！', shot.words, false));
	// Simulate a first decode that outlasts the 5 s stale-audio guard. The addon renews
	// the same word every 200 ms. A hero sharing this recording retains the 5 s limit.
	async function delayedResult(ms, cold, expected, change = '') {
		now++;
		const request = ++ng.request;
		const armed = { ...ng, words: ['タスク'], expires: now + 1400 };
		const other = { ...hero, request, words: ['変身'], expires: now + 15000 };
		profile = { session, unixMs: now, channels: { speech: [armed, other] } };
		globalThis.__live.isWarm = !cold;
		poll();
		const start = sent.length;
		const pending = transcribe([{ kind: 'ng', request }, { kind: 'hero', request }]);
		for (let elapsed = 0; elapsed < ms; elapsed += 200) {
			now += 200;
			profile.unixMs = now;
			profile.channels.speech[0] = {
				...armed,
				expires: now + 1400,
				words: change === 'word' ? ['投票'] : armed.words,
			};
			// Even if the same jobs reappear, leaving the game must cancel this clip.
			context.state.gameState = change === 'leave' && elapsed === 200 ? 0 : 2;
			poll();
		}
		globalThis.__live.isWarm = true;
		resolve('変身してタスクと投票を済ませます');
		assert.equal(await pending, expected);
		assert.deepEqual(sent.slice(start).map((s) => s.fields), expected ? [{ playerId: 1, request, speechKind: 'ng' }] : []);
	}
	await delayedResult(6800, true, true);
	await delayedResult(6800, false, false);
	await delayedResult(6800, true, false, 'word');
	await delayedResult(6800, true, false, 'leave');
	await delayedResult(18200, true, false);
	close();
	// Exercise the renderer routing without Vosk or a real microphone.
	globalThis.setInterval = () => 0;
	globalThis.clearInterval = () => {};
	let snapshot,
		invoked = [];
	globalThis.__ipc = {
		invoke: async (name, ...args) => {
			if (name === 'NOS_HERO_SPEECH_STATE') return snapshot;
			invoked.push([name, ...args]);
		},
		send() {},
	};
	const rendererMock = {
		name: 'renderer',
		setup(b) {
			b.onResolve({ filter: /electron-bridge$/ }, () => ({ path: 'ipc', namespace: 'ipc' }));
			b.onLoad({ filter: /.*/, namespace: 'ipc' }, () => ({ contents: 'export const ipcRenderer=globalThis.__ipc;' }));
		},
	};
	const { HeroSpeech } = await load('src/renderer/voice/heroSpeech.ts', 'renderer', [rendererMock]);
	const audio = () => ({ connect() {}, disconnect() {} });
	const speech = new HeroSpeech({
		sampleRate: 48000,
		createScriptProcessor: audio,
		createGain: () => ({ ...audio(), gain: { value: 1 } }),
		destination: audio(),
	});
	context.state.nosAddonIds = ['tanuki.bcl.roles'];
	const state = { ...context.state, lobbyCode: 'ROOM', isHost: true };
	speech.setContext(state);
	for (const [key, id] of [
		['local', 1],
		['pc', 2],
		['web', 3],
		['unknown', 4],
	])
		speech.setInput(key, audio(), id, () => true);
	speech.setPeerPlatform('pc', 'desktop');
	speech.setPeerPlatform('web', 'web');
	snapshot = {
		session,
		localNeuralConfigured: true,
		players: [1, 2, 3, 4].flatMap((playerId) => [
			{ ...hero, playerId, expires: now + 5000 },
			{ ...ng, playerId, expires: now + 1400 },
		]),
	};
	await speech.poll();
	assert.deepEqual([...speech.live.keys()].sort(), [1, 3], 'shared model respects local PC/host Web routing');
	assert.equal(speech.captures.size, 0);
	assert.equal(speech.model, undefined, 'Vosk is not loaded alongside the shared live model');
	const capture = speech.live.get(1);
	for (let i = 0; i < 12; i++) {
		now += 100;
		capture.processor.onaudioprocess({ inputBuffer: { getChannelData: () => voice } });
		if (i === 3) {
			await speech.poll();
			assert.deepEqual(invoked[0]?.[3], [{ kind: 'hero', request: hero.request, partial: true }], 'only the hero receives the 400 ms preview');
		}
	}
	snapshot.players.forEach((p) => (p.expires = now + 1400));
	await speech.poll();
	assert.equal(invoked.filter((i) => i[0] === 'HERO_SPEECH_LOCAL_TRANSCRIBE').length, 2);
	assert.equal(invoked[1][3].length, 2, 'normal 1200 ms clip is still shared by hero and NG');
	assert.equal(invoked[1][3][0].partial, true, 'ongoing speech cannot apply final-only corrections');
	now += 350;
	await speech.poll();
	assert.equal(invoked[2][3][0].partial, false, 'a pause still produces a final result after a preview');
	await speech.poll();
	assert.equal(invoked.length, 3, 'silence cannot repeat the last result');
	const original = speech.live.get(1);
	snapshot.players.forEach((p) => (p.expires = now + 1400));
	await speech.poll();
	assert.equal(speech.live.get(1), original, 'heartbeat updates preserve the capture');
	// Completing the hero first must not erase an unfinished NG utterance.
	for (let i = 0; i < 4; i++) {
		now += 100;
		capture.processor.onaudioprocess({ inputBuffer: { getChannelData: () => voice } });
	}
	await speech.poll();
	assert.equal(invoked.at(-1)[3][0].partial, true);
	const pendingNg = snapshot.players.find((p) => p.playerId === 1 && p.kind === 'ng');
	snapshot.players = snapshot.players.filter((p) => p.playerId !== 1 || p.kind === 'ng');
	now += 350;
	await speech.poll();
	assert.deepEqual(invoked.at(-1)[3], [{ kind: 'ng', request: pendingNg.request, partial: false }], 'NG receives the original audio after a hero hit');
	snapshot.players.push({ ...hero, request: 99, expires: now + 5000 });
	await speech.poll();
	assert.notEqual(speech.live.get(1), original, 'a new hero cannot hear audio from before the button');
	const fakeModel = {
		terminate() {},
		KaldiRecognizer: class { on() {} remove() {} acceptWaveform() {} },
	};
	globalThis.window = { Vosk: { createModel: async () => fakeModel } };
	globalThis.document = { createElement: () => ({}), head: { appendChild: (element) => element.onload() } };
	snapshot.localNeuralConfigured = false;
	await speech.poll(); await speech.poll();
	assert.equal(speech.live.size, 0, 'switching off tears down shared captures');
	assert.deepEqual([...speech.captures.keys()].sort(), [1, 3], 'Vosk fallback keeps the same speaker ownership');
	speech.setContext({ ...state, nosAddonIds: [] });
	assert.equal(speech.live.size, 0);
	assert.equal(speech.captures.size, 0);
	assert.equal(speech.model, undefined, 'addon loss releases the fallback model as well');
	speech.dispose();
	console.log(
		'PASS shared live speech: bounded utterances, overlap, canonical hero/NG matching, ownership, stale/cancel/duplicate guards, lazy model and routing'
	);
} finally {
	Date.now = realNow;
	globalThis.setInterval = realInterval;
	globalThis.clearInterval = realClear;
	delete globalThis.__live;
	delete globalThis.__ipc;
	delete globalThis.window; delete globalThis.document;
	await rm(dir, { recursive: true, force: true });
}
