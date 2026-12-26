const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdtempSync, readFileSync, realpathSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { dirname, join } = require('node:path');

if (!process.versions.electron) {
	const temp = realpathSync(tmpdir());
	const profile = mkdtempSync(join(temp, 'bettercrewlink-radio-test-'));
	assert.equal(dirname(realpathSync(profile)), temp);
	try {
		execFileSync(require('electron'), [__filename, profile, ...process.argv.slice(2)], {
			stdio: 'inherit',
			windowsHide: true,
			timeout: 150000,
		});
	} finally {
		rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
	}
} else {
	void runElectron();
}

async function runElectron() {
	const { app, BrowserWindow } = require('electron');
	const { build } = require('esbuild');
	app.setPath('userData', process.argv[2]);
	app.setPath('sessionData', process.argv[2]);
	app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
	app.disableHardwareAcceleration();
	await app.whenReady();
	const win = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
	try {
		const doubles = {
			SettingsStore: 'export default { get store() { return globalThis.radioTest.settings; } }',
			gameStore: 'export const gameStore = { getSnapshot: () => ({gameState: globalThis.radioTest.state()}) };',
			'electron-bridge': 'export const platform = "win32"; export const ipcRenderer = globalThis.radioTestIpc;',
		};
		const built = await build({
			stdin: {
				resolveDir: process.cwd(),
				contents: `
				export { VoiceController } from './src/renderer/voice/VoiceController';
				export { default as PeerConnection } from './src/renderer/lib/PeerConnection';
				export { GameState } from './src/common/AmongUsState';
				export { MapType, CameraLocation } from './src/common/AmongusMap';
				export { IpcRendererMessages } from './src/common/ipc-messages';
				export { pushToTalkOptions } from './src/common/pushToTalkOptions';
				export { defaultLobbySettings as defaults } from './src/common/defaultLobbySettings';
				export { calculateVoiceAudio } from './src/renderer/voice/spatialAudio';`,
			},
			bundle: true,
			write: false,
			format: 'iife',
			globalName: 'radioApp',
			platform: 'browser',
			define: { 'import.meta.env.DEV': 'false', 'process.env.BETTERCREWLINK_LITE': '""', 'process.execPath': '""' },
			loader: { '.wav': 'empty', '.png': 'empty' },
			plugins: [
				{
					name: 'local-radio-test',
					setup(api) {
						api.onResolve({ filter: /\/(SettingsStore|gameStore|electron-bridge)$/ }, ({ path }) => ({
							path: path.split('/').at(-1),
							namespace: 'fixture',
						}));
						api.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({ contents: doubles[path] }));
					},
				},
			],
		});
		const wav = readFileSync('static/sounds/radio_on.wav').toString('base64');
		const panel = readFileSync('src/renderer/settings/SettingsPanel.tsx', 'utf8');
		const preset = panel.match(/RADIO_ONLY_FORCED_SETTINGS[^=]*= (\{[\s\S]+?\n\});/)[1];
		await win.loadURL('data:text/html,<title>BetterCrewLink local radio test</title>');
		win.webContents.on('console-message', (details) => {
			if (details.message.startsWith('PASS ')) console.log(details.message);
		});
		await win.webContents.executeJavaScript(
			`globalThis.radioTestIpc = {
				send: (_message, _topic, data) => globalThis.radioTest.overlay(data),
				on: (channel, listener) => globalThis.radioTest.hotkeys.set(channel, listener),
				off: (channel) => globalThis.radioTest.hotkeys.delete(channel)
			};\n${built.outputFiles[0].text}\n(${verify.toString()})(radioApp, ${JSON.stringify(wav)}, ${preset}, ${process.argv.includes('--transitions')})`,
			true
		);
		app.exit(0);
	} catch (error) {
		console.error(error);
		app.exit(1);
	}
}

async function verify(entries, wav, preset, transitionsOnly) {
	const {
		VoiceController,
		PeerConnection,
		GameState,
		MapType,
		CameraLocation,
		IpcRendererMessages,
		pushToTalkOptions,
		defaults,
		calculateVoiceAudio,
	} = entries;
	const lobby = { ...defaults, ...preset };
	const settings = {
		myLobbySettings: lobby,
		enableOverlay: true,
		enableSpatialAudio: true,
		masterVolume: 100,
		crewVolumeAsGhost: 100,
		ghostVolumeAsImpostor: 100,
	};
	const hotkeys = new Map();
	let current;
	globalThis.radioTest = {
		settings,
		hotkeys,
		state: () => current.state,
		overlay: (data) => {
			current.overlay = data;
		},
	};
	const context = new AudioContext();
	await context.resume();
	const silentOutput = context.createGain();
	silentOutput.gain.value = 0;
	silentOutput.connect(context.destination);
	const input = context.createMediaStreamDestination();
	const sample = context.createBufferSource();
	sample.buffer = await context.decodeAudioData(Uint8Array.from(atob(wav), (v) => v.charCodeAt(0)).buffer);
	sample.loop = true;
	sample.connect(input);
	sample.start();

	const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
	const check = (condition, description) => {
		if (!condition) throw new Error(description);
	};
	async function until(predicate, description) {
		const end = performance.now() + 10000;
		while (!predicate()) {
			check(performance.now() < end, description);
			await wait(20);
		}
	}
	const act = (actor, fn) => {
		current = actor;
		return fn();
	};
	const hostPeer = 'p0';
	const deliver = (actor, payload) =>
		act(actor, () => actor.voice.connection.emit('peerData', hostPeer, JSON.parse(payload)));

	function link(id) {
		const config = { iceServers: [] };
		const outbound = new PeerConnection({ initiator: true, stream: input.stream, config });
		const inbound = new PeerConnection({ initiator: false, stream: new MediaStream(), config });
		outbound.on('signal', (signal) => void inbound.signal(signal));
		inbound.on('signal', (signal) => void outbound.signal(signal));
		const analyser = context.createAnalyser();
		analyser.fftSize = 2048;
		analyser.connect(silentOutput);
		const peer = { id, outbound, inbound, analyser, samples: new Float32Array(analyser.fftSize) };
		inbound.on('stream', (stream) => {
			peer.stream = stream;
		});
		inbound.on('data', (payload) => {
			if (peer.delayed) peer.delayed.push(payload);
			else if (peer.actor) deliver(peer.actor, payload);
		});
		return peer;
	}
	const peers = Array.from({ length: 14 }, (_, i) => link(i + 1));
	const audible = (peak) => peak > 0.0001;
	async function levels(links, settle = 135, reads = 10) {
		const peaks = links.map(() => 0);
		if (settle) await wait(settle);
		for (let i = 0; i < reads; i++) {
			for (const [n, peer] of links.entries()) {
				peer.analyser.getFloatTimeDomainData(peer.samples);
				for (const sample of peer.samples) peaks[n] = Math.max(peaks[n], Math.abs(sample));
			}
			await wait(20);
		}
		return peaks.map(audible);
	}
	function makeRoster(mod, size, solo) {
		return Array.from({ length: size }, (_, id) => {
			const isImpostor = id === 0 || (!solo && (id === 1 || id === 4));
			const neutral = mod !== 'NONE' && (id === 5 || id === 6 || (solo && id === 3));
			return {
				id,
				clientId: 101 + id,
				x: id * 12,
				y: 0,
				isImpostor,
				isDead: id === 3 || id === 4 || (neutral && id === 5),
				...(mod === 'NoS' ? { nosPlayer: { isNeutral: neutral, isImpostor } } : {}),
				...(mod === 'SUPER_NEW_ROLES' && neutral
					? { snrRole: { role: { name: id === 5 ? 'Jackal' : 'Sidekick', value: 1 }, modifier: null, ghostRole: null } }
					: {}),
			};
		});
	}
	function verifyOrdinaryPairs(roster, state, name) {
		for (const me of roster)
			for (const other of roster) {
				if (me === other) continue;
				const result = calculateVoiceAudio({
					state,
					settings,
					activeLobbySettings: lobby,
					me,
					other,
					maxDistance: lobby.maxDistance,
					impostorRadioClientId: -1,
				});
				const expected = state.gameState === GameState.DISCUSSION && (!other.isDead || me.isDead);
				check(result.gain > 0 === expected, `${name}: ${state.gameState} ordinary audio ${other.id}→${me.id}`);
			}
	}

	async function testLobby(mod, size, solo = false, map = MapType.SKELD) {
		const roster = makeRoster(mod, size, solo);
		const name = `${mod}/${size}${solo ? ' (one impostor)' : ''}`;
		const links = peers.slice(0, size - 1);
		const clients = Object.fromEntries(roster.map((p) => [`p${p.id}`, { clientId: p.clientId }]));
		const radios = [
			{
				kind: 0,
				hearableMask: roster.reduce((mask, p) => (p.isImpostor ? mask | (1 << p.id) : mask), 0),
				nameLength: 0,
				name: '',
			},
		];
		const actors = roster.map((player) => {
			const voice = new VoiceController();
			voice.connection.clients = clients;
			voice.host.parsedHostId = roster[0].clientId;
			voice.wireConnection();
			const state = {
				mod,
				lobbyCode: 'RADIOA',
				clientId: player.clientId,
				hostId: roster[0].clientId,
				isHost: player === roster[0],
				map,
				currentCamera: CameraLocation.NONE,
				gameState: GameState.TASKS,
				closedDoors: [],
				players: roster.map((p) => ({ ...p, isLocal: p === player })),
				...(mod === 'NoS' ? { nosRadios: player.isImpostor ? radios : [] } : {}),
			};
			return { voice, state, player };
		});
		const [sender, ...listeners] = actors;
		for (const peer of links) {
			const actor = actors[peer.id];
			peer.actor = actor;
			sender.voice.connection.peers.set(`p${peer.id}`, peer.outbound);
			actor.voice.connection.peers.set(hostPeer, peer.inbound);
			actor.voice.audio.context = context;
			actor.voice.audio.maxDistance = lobby.maxDistance;
			actor.voice.audio.masterGain = context.createGain();
			actor.voice.audio.masterGain.connect(peer.analyser);
			actor.voice.connection.emit('peerStream', hostPeer, peer.stream.clone());
		}
		const phase = (gameState) =>
			actors.forEach(({ state }) => {
				state.gameState = gameState;
			});
		const key = (actor, pressed) => act(actor, () => actor.voice.onImpostorRadioKey(null, pressed));
		const ptt = (pressed) => act(sender, () => hotkeys.get(IpcRendererMessages.PUSH_TO_TALK)(null, pressed));
		const setMode = (mode) => act(sender, () => sender.voice.audio.setPushToTalkMode(mode));
		const updateAudio = () =>
			actors.forEach((actor) =>
				act(actor, () => {
					actor.voice.updatePeerAudio(actor.state, actor.state.players[actor.player.id]);
					actor.voice.publishOverlayVoiceState();
				})
			);
		const permitted = (player) => player.isImpostor || player.isDead;
		const checkRadioAudio = async (description, pending = levels(links)) => {
			const received = await pending;
			check(
				received.every((hasAudio, index) => hasAudio === permitted(roster[index + 1])),
				`${name}: ${description}: ${received}`
			);
		};
		const checkMarks = (active) => {
			for (const actor of actors) {
				const expected = active && actor.player.isImpostor;
				const id = sender.player.clientId;
				check(
					actor.voice.getVisibleRadioClientIds(actor.state).includes(id) === expected,
					`${name}: radio mark for app player ${actor.player.id}`
				);
				check(
					actor.overlay.impostorRadioClientIds.includes(id) === expected,
					`${name}: radio mark for overlay player ${actor.player.id}`
				);
			}
		};
		const changePhase = (gameState) => {
			for (const actor of actors) actor.state = { ...actor.state, oldGameState: actor.state.gameState, gameState };
			for (const actor of actors) act(actor, () => actor.voice.onGameState(actor.state));
		};
		const radioState = (active) =>
			listeners.every((l) => l.voice.getSnapshot().impostorRadioClientIds.includes(sender.player.clientId) === active);
		async function changeRadio(pressed) {
			if (!pressed) ptt(false);
			key(sender, pressed);
			if (pressed) ptt(true);
			await until(() => radioState(pressed), `${name}: radio ${pressed ? 'press' : 'release'} delivered`);
			updateAudio();
		}
		const holdNotices = () =>
			links.forEach((peer) => {
				peer.delayed = [];
			});
		const releaseNotices = () =>
			links.forEach((peer) => {
				const packets = peer.delayed.splice(0);
				peer.delayed = undefined;
				packets.forEach((payload) => deliver(peer.actor, payload));
			});
		async function verifyTransitions() {
			await changeRadio(true);
			await checkRadioAudio('tasks before the meeting');
			holdNotices();
			changePhase(GameState.DISCUSSION);
			await until(
				() => links.every((peer) => peer.delayed.some((payload) => JSON.parse(payload).impostorRadio === true)),
				`${name}: held radio is announced again on entering the meeting`
			);
			await checkRadioAudio('entry to the meeting before the held-radio announcement arrives');
			releaseNotices();
			await changeRadio(false);
			await changeRadio(true);
			await checkRadioAudio('a fresh radio press in the meeting');
			changePhase(GameState.TASKS);
			await checkRadioAudio('return to tasks with the radio held');
			await changeRadio(false);
			holdNotices();
			key(sender, true);
			ptt(true);
			const firstAudio = levels(links, 0, 18);
			await until(
				() => links.every((peer) => peer.delayed.some((payload) => JSON.parse(payload).impostorRadio === true)),
				`${name}: fresh radio press after the meeting can be delayed`
			);
			check(radioState(false), `${name}: the fresh radio status is still pending after the meeting`);
			const audio = await firstAudio;
			check(
				audio.every((heard, index) => !heard || permitted(roster[index + 1])),
				`${name}: unauthorized voice while the fresh radio press is pending after the meeting`
			);
			releaseNotices();
			await until(() => radioState(true), `${name}: fresh radio press delivered after the meeting`);
			updateAudio();
			await checkRadioAudio('fresh radio press in tasks after the meeting');
			checkMarks(true);
			await changeRadio(false);
			checkMarks(false);
		}
		try {
			act(sender, () => {
				sender.voice.audio.inputStream = input.stream;
				sender.voice.audio.stream = input.stream;
				sender.voice.wireAudio();
				sender.voice.audio.registerHotkeys();
				sender.voice.patch({ activeLobbySettings: lobby });
				sender.voice.broadcastLobbySettings();
			});
			setMode(transitionsOnly ? pushToTalkOptions.PUSH_TO_TALK : pushToTalkOptions.VOICE);
			if (transitionsOnly) changePhase(GameState.TASKS);
			await until(
				() => listeners.every((l) => l.voice.activeLobbySettings.impostorRadioOnlyMode),
				`${name}: host preset received`
			);
			if (mod === 'NoS') {
				act(sender, () => sender.voice.syncNosRadioReports(sender.state, sender.state.players[0]));
				await until(
					() => listeners.every((l) => l.voice.getSnapshot().nosRadiosByPlayer[0]),
					`${name}: NoS radio mask received`
				);
			}
			if (transitionsOnly) {
				await verifyTransitions();
				return;
			}
			verifyOrdinaryPairs(roster, sender.state, name);
			updateAudio();
			check(
				(await levels(links)).every((on) => !on),
				`${name}: tasks mute normal speech`
			);
			phase(GameState.DISCUSSION);
			verifyOrdinaryPairs(roster, sender.state, name);
			updateAudio();
			check((await levels(links)).every(Boolean), `${name}: discussion admits normal speech`);
			for (const listener of listeners.filter(({ player }) => !player.isImpostor || player.isDead)) {
				key(listener, true);
				check(!listener.voice.impostorRadioPressed, `${name}: invalid radio sender accepted`);
			}
			setMode(pushToTalkOptions.PUSH_TO_TALK);
			check(
				links.every((peer) => !peer.outbound.outboundAudioTrack.enabled),
				`${name}: PTT disables the outgoing tracks immediately`
			);
			// A receiver can still play buffered ordinary speech from before PTT was selected.
			await wait(350);
			check(
				(await levels(links)).every((on) => !on),
				`${name}: PTT starts muted`
			);
			for (const peer of links) peer.delayed = [];
			key(sender, true);
			ptt(true);
			check(
				links.every((peer) => peer.outbound.outboundAudioTrack.enabled === permitted(roster[peer.id])),
				`${name}: the press gates the tracks before any notifications are applied`
			);
			const pressAudio = levels(links, 0, 18);
			await until(() => links.every((peer) => peer.delayed.length), `${name}: control packets available to delay`);
			check(
				listeners.every((l) => !l.voice.getSnapshot().impostorRadioClientIds.length),
				`${name}: hold every press notification`
			);
			await checkRadioAudio('audio while the press notification is delayed', pressAudio);
			for (const peer of links) {
				const held = peer.delayed;
				peer.delayed = undefined;
				held.forEach((payload) => deliver(peer.actor, payload));
			}
			updateAudio();
			await checkRadioAudio('discussion radio audio after notification');
			checkMarks(true);
			if (size === 15) {
				act(sender, () => sender.voice.connection.emit('lobbyReset'));
				check(sender.voice.impostorRadioPressed, `${name}: reconnecting in the same room preserves a held radio`);
				sender.voice.connection.replaceOutboundTrack(input.stream.getAudioTracks()[0], true);
				await checkRadioAudio('replacement microphone track respects the filter');
			}
			phase(GameState.TASKS);
			updateAudio();
			await checkRadioAudio('task radio audio');
			ptt(false);
			key(sender, false);
			await until(
				() => actors.every((a) => !a.voice.getSnapshot().impostorRadioClientIds.length),
				`${name}: release received`
			);
			updateAudio();
			checkMarks(false);
			phase(GameState.DISCUSSION);
			ptt(true);
			updateAudio();
			check((await levels(links)).every(Boolean), `${name}: normal meeting audio resumes`);
		} finally {
			sender.voice.audio.unregisterHotkeys();
			for (const peer of links) {
				peer.actor.voice.audio.removePeer(hostPeer);
				peer.actor.voice.audio.masterGain.disconnect();
				peer.delayed = peer.actor = undefined;
			}
		}
	}

	try {
		await until(
			() => peers.every((p) => p.outbound.writable && p.inbound.writable && p.stream),
			'All 14 local WebRTC links connected'
		);
		for (const mod of ['NONE', 'SUPER_NEW_ROLES', 'NoS']) {
			for (let size = 4; size <= 15; size++) await testLobby(mod, size);
			await testLobby(mod, 4, true, transitionsOnly ? MapType.AIRSHIP : MapType.SKELD);
			console.log(
				transitionsOnly
					? `PASS ${mod}: 4–15 players, tasks → meeting → tasks, held radio and new presses, including 4 on Airship`
					: `PASS ${mod}: every lobby size from 4 to 15, including delayed radio notices, ghost audio and radio marks`
			);
		}
	} finally {
		for (const { outbound, inbound } of peers) {
			outbound.destroy();
			inbound.destroy();
		}
		sample.stop();
		for (const track of input.stream.getTracks()) track.stop();
		await context.close();
	}
}
