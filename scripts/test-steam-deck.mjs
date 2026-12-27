import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { createRequire } from 'node:module';
import { PassThrough } from 'node:stream';
import { mock } from 'node:test';
import { build } from 'esbuild';
import { join } from 'node:path';
import { createSteamDeckRadioHold } from '../src/main/steamDeckRadio.ts';
import { normalizeVoiceServerUrl } from '../src/common/voiceServerUrl.ts';
import { getSteamDeckCommand, getSteamDeckModLaunch, launchSteamDeckGame } from '../src/main/steamDeck.ts';
import {
	findLinuxGameAssembly,
	findLinuxGamePattern,
	isLinuxProcessDescendant,
	readLinuxGameCode,
} from '../src/main/linuxGame.ts';

const gameArgs = ['/Steam Library/Proton/proton', 'waitforexitandrun', '/Steam Library/Among Us/Among Us.exe', '-foo'];
const launchArgs = ['/home/deck/TanukiBCL', '--steam-deck', '--', ...gameArgs];
assert.deepEqual(getSteamDeckCommand(launchArgs, 'linux'), gameArgs);
assert.equal(getSteamDeckCommand(launchArgs, 'win32'), undefined);
assert.equal(getSteamDeckCommand(['bcl', '--', '--steam-deck'], 'linux'), undefined);
assert.deepEqual(getSteamDeckCommand(['bcl', '--steam-deck'], 'linux'), []);
assert.equal(getSteamDeckModLaunch(gameArgs), undefined);
for (const [profile, folder] of [
	['nos', 'AmongUs NoS'],
	['snr', 'AmongUs SNR'],
]) {
	const mod = getSteamDeckModLaunch([...gameArgs, `--tanukibcl-deck-mod=${profile}`], '/test/deck');
	assert.equal(mod.modId, profile === 'nos' ? 'NoS' : 'SUPER_NEW_ROLES');
	assert.equal(mod.gameDirectory, join('/test/deck', 'Applications', folder));
	assert.deepEqual(mod.launchArgs, [gameArgs[0], gameArgs[1], join(mod.gameDirectory, 'Among Us.exe'), '-foo']);
}
assert.throws(() => getSteamDeckModLaunch([...gameArgs, '--tanukibcl-deck-mod=other']), /Choose one/);

const child = launchSteamDeckGame([
	process.execPath,
	'-e',
	'process.exit(process.argv[1] === "Among Us & Proton" && process.argv[2] === "--steam-deck" ? 17 : 18)',
	'--',
	'Among Us & Proton',
	'--steam-deck',
]);
const childExit = once(child, 'exit');
if (process.platform === 'linux') {
	assert.equal(isLinuxProcessDescendant(child.pid, process.pid), true);
	assert.equal(isLinuxProcessDescendant(process.pid, child.pid), false);
}
assert.deepEqual(await childExit, [17, null]);

const oldDisplay = process.env.DISPLAY;
try {
	process.env.DISPLAY = ':0';
	process.env.BETTERCREWLINK_GAMESCOPE_OVERLAY = '1';
	process.env.BETTERCREWLINK_GAME_DISPLAY = ':1';
	const game = launchSteamDeckGame([
		process.execPath,
		'-e',
		'process.exit(process.env.DISPLAY === ":1" && !process.env.BETTERCREWLINK_GAMESCOPE_OVERLAY ? 0 : 1)',
	]);
	assert.deepEqual(await once(game, 'exit'), [0, null]);
} finally {
	if (oldDisplay === undefined) delete process.env.DISPLAY;
	else process.env.DISPLAY = oldDisplay;
	delete process.env.BETTERCREWLINK_GAMESCOPE_OVERLAY;
	delete process.env.BETTERCREWLINK_GAME_DISPLAY;
}

const maps = [
	'180000000-180001000 r--p 00000000 08:01 10 /Steam Library/Among Us/OtherGameAssembly.dll',
	'181001000-181002000 r-xp 00001000 08:01 11 /Steam Library/Among Us/GameAssembly.dll',
	'190000000-190001000 r--p 00000000 08:01 12 /Steam Library/Among Us/GameAssembly.dll',
].join('\n');
assert.equal(findLinuxGameAssembly(17, maps).modBaseAddr, 0x190000000);
assert.equal(findLinuxGameAssembly(17, maps).szExePath, '/Steam Library/Among Us/GameAssembly.dll');
assert.equal(findLinuxGameAssembly(17, ''), null);

const image = Buffer.alloc(0x3000);
image.write('MZ');
image.writeUInt32LE(0x80, 0x3c);
image.writeUInt32LE(0x4550, 0x80);
image.writeUInt16LE(2, 0x86);
image.writeUInt16LE(0xf0, 0x94);
const firstSection = 0x80 + 24 + 0xf0;
for (const [offset, rva, flags] of [
	[firstSection, 0x1000, 0x20000000],
	[firstSection + 40, 0x2000, 0x40000000],
]) {
	image.writeUInt32LE(16, offset + 8);
	image.writeUInt32LE(rva, offset + 12);
	image.writeUInt32LE(16, offset + 16);
	image.writeUInt32LE(flags, offset + 36);
	Buffer.from('00a1b201c3d400a1b202c3d40000a1b2', 'hex').copy(image, rva);
}
const code = readLinuxGameCode((rva, length) => image.subarray(rva, rva + length));
assert.equal(code.length, 1);
assert.equal(findLinuxGamePattern(code, 'A1 B2 ? C3 D4', 0), 0x1001);
assert.equal(findLinuxGamePattern(code, '? A1 B2 ?? C3 D4', 1), 0x1006);
assert.equal(findLinuxGamePattern(code, 'A1 B2 ? C3 D4', 2), undefined);
assert.equal(findLinuxGamePattern(code, 'A1 B2 00', 0), undefined);
assert.throws(() => readLinuxGameCode((_rva, length) => Buffer.alloc(length)), /Cannot read GameAssembly/);
console.log('PASS Steam Deck launch arguments, watched command exit, Proton module path and in-memory PE signatures');

assert.equal(normalizeVoiceServerUrl(' https://VOICE.example:8443/ '), 'https://voice.example:8443');
assert.equal(normalizeVoiceServerUrl('http://[::1]:3000'), 'http://[::1]:3000');
for (const url of [
	'voice.example',
	'javascript:alert(1)',
	'http:///voice.example',
	'https://voice.example/path',
	'https://voice.example/?token=abcd',
	'https://user:secret@voice.example',
	'https://discord.gg',
	'https://voice.example:65536',
	'https://voice.example\nhttps://other.example',
]) {
	assert.equal(normalizeVoiceServerUrl(url), undefined);
}
console.log('PASS Steam Deck accepts HTTP(S) server origins and rejects malformed addresses');

const listeners = new Map();
globalThis.window = {
	electron: {
		ipcRenderer: {
			on: (channel, listener) => listeners.set(channel, listener),
			off: (channel) => listeners.delete(channel),
			invoke: async (channel) => (channel === 'GET_INITIAL_STATE' ? {} : undefined),
		},
	},
};
const bundled = await build({
	entryPoints: ['src/renderer/state/gameStore.ts'],
	bundle: true,
	write: false,
	format: 'esm',
	platform: 'node',
});
const { gameStore, startGameStore, stopGameStore } = await import(
	'data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].contents).toString('base64')
);
startGameStore();
listeners.get('NOTIFY_GAME_OPENED')(undefined, true);
assert.deepEqual(gameStore.getSnapshot().gameState.players, []);
await new Promise(setImmediate);
assert.deepEqual(gameStore.getSnapshot().gameState.players, []);
const liveState = { ...gameStore.getSnapshot().gameState, players: [{ isLocal: true }] };
listeners.get('NOTIFY_GAME_STATE_CHANGED')(undefined, liveState);
assert.equal(gameStore.getSnapshot().gameState, liveState);
stopGameStore();
delete globalThis.window;
console.log('PASS the voice renderer has a valid game state before the first game update');

const trackerBundle = await build({
	entryPoints: ['src/main/nosSnapshotTracker.ts'],
	bundle: true,
	write: false,
	format: 'esm',
	platform: 'node',
});
const { NosSnapshotTracker } = await import(
	'data:text/javascript;base64,' + Buffer.from(trackerBundle.outputFiles[0].contents).toString('base64')
);
let attempts = 0;
const tracker = new NosSnapshotTracker(() => {
	attempts++;
	return Promise.reject(new Error('fixture'));
});
const read = () => assert.fail('An unresolved snapshot must not read memory');
assert.equal(tracker.update(42, 'lobby', read, false), undefined);
assert.equal(tracker.update(42, 'round-1', read, false), undefined);
assert.equal(attempts, 0, 'Wait for the verified Proton PID before launching the snapshot reader');
assert.equal(tracker.update(42, 'round-1', read, true), undefined);
assert.equal(attempts, 1, 'Start snapshot discovery as soon as the add-on connects in a match');
await new Promise(setImmediate);
console.log('PASS NoS snapshot discovery waits for the Proton add-on and starts when it connects');

const radioMessages = [];
const radio = createSteamDeckRadioHold((pressed, pending) => radioMessages.push([pressed, pending]));
mock.timers.enable({ apis: ['setTimeout'] });
try {
	radio.release();
	assert.deepEqual(radioMessages, [], 'releasing an inactive radio leaves ordinary audio alone');
	radio.hold();
	mock.timers.tick(750);
	radio.hold();
	mock.timers.tick(750);
	assert.deepEqual(radioMessages, [[true, false]], 'renewal preserves the radio without duplicate key presses');
	mock.timers.tick(450);
	assert.deepEqual(radioMessages.at(-1), [false, true], 'a missing release leaves ordinary meeting audio muted');
	radio.release();
	assert.deepEqual(radioMessages.at(-1), [false, false], 'a release restores ordinary meeting audio');
	radio.hold();
	mock.timers.tick(100);
	radio.release();
	assert.deepEqual(radioMessages.at(-1), [false, false]);
	mock.timers.tick(1_200);
	assert.equal(radioMessages.length, 5, 'a released radio cannot time out later');
} finally {
	mock.timers.reset();
}
console.log('PASS Steam Deck radio keeps its route while held and fails closed if the input disappears');

// Run the real socket handlers with a stand-in for the GTK child and the Electron window.
const controlsBundle = await build({
	stdin: {
		contents: `
			export { startSteamDeckControls } from './src/main/steamDeckControls';
			export { defaultLobbySettings } from './src/common/defaultLobbySettings';
			export { GameState } from './src/common/AmongUsState';
		`,
		resolveDir: process.cwd(),
	},
	platform: 'node',
	format: 'cjs',
	bundle: true,
	write: false,
	define: { 'process.resourcesPath': '"/app"', 'process.env.BETTERCREWLINK_GAME_DISPLAY': '":1"' },
	external: ['./settingsStore', './steamDeckControlSocket', './localStoneSpeech'],
});
const require = createRequire(import.meta.url);
const childProcess = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stdin: new PassThrough() });
const fixture = { exports: {} };
let readControls, applyControl;
const substitutes = {
	'node:child_process': { spawn: () => childProcess },
	'./settingsStore': {
		currentSettings: () => settings,
		onDidAnyChange: () => () => {},
		setSetting: (key, value) => {
			settings[key] = value;
		},
		set: (key, value) => {
			settings[key] = value;
		},
		delete: (key) => {
			delete settings[key];
		},
	},
	'./localStoneSpeech': { localSpeechStatus: () => ({}) },
	'./steamDeckControlSocket': {
		startSteamDeckControlSocket: (read, apply) => {
			readControls = read;
			applyControl = apply;
		},
	},
};
new Function('module', 'require', controlsBundle.outputFiles[0].text)(fixture, (id) => substitutes[id] ?? require(id));
const { startSteamDeckControls, defaultLobbySettings, GameState } = fixture.exports;
const settings = {
	serverURL: 'https://example.com',
	serverURLs: [],
	playerConfigMap: {},
	masterVolume: 143,
	myLobbySettings: { ...defaultLobbySettings, maxDistance: 7 },
};
const contents = Object.assign(new EventEmitter(), {
	ipc: new EventEmitter(),
	isDestroyed: () => false,
	audioMuted: false,
	send: mock.fn(),
});
const game = {
	gameState: GameState.LOBBY,
	lobbyCode: 'ABCDEF',
	hostId: 11,
	clientId: 22,
	players: [{ clientId: 11, name: 'ホスト役' }],
};
startSteamDeckControls(contents, () => ({ state: game }));
assert.equal(applyControl('speaker-mute true'), false, 'Audio is not ready');
assert.equal(readControls().lobby.received, false);
const voice = {
	ready: true,
	connected: true,
	muted: false,
	deafened: false,
	lobbyCode: game.lobbyCode,
	hostId: 11,
	hostSettings: { ...defaultLobbySettings, maxDistance: 3.5, extra: 'unrelated' },
};
contents.ipc.emit('STEAM_DECK_VOICE_STATE', {}, voice);
const lobby = () => readControls().lobby;
assert.equal(lobby().code, 'ABCDEF');
assert.equal(lobby().editSession, undefined);
const edit = (key, value, session = lobby().editSession) =>
	applyControl('lobby-set ' + JSON.stringify([session, key, value]));
assert.equal(edit('maxDistance', 3), false, 'Guests cannot write even when the game is in the lobby');
assert.equal(lobby().hostName, 'ホスト役');
assert.deepEqual(lobby().groups[0].rows[0], { label: 'ボイスの距離', host: '3.5', mine: '7' });
settings.hideCode = true;
assert.doesNotMatch(JSON.stringify(readControls()), /ABCDEF|unrelated/);
settings.hideCode = false;
game.lobbyCode = 'UVWXYZ';
assert.equal(lobby().groups[0].rows[0].host, null);
game.lobbyCode = 'ABCDEF';
game.hostId = 33;
assert.equal(lobby().received, false);
game.hostId = game.clientId;
game.isHost = true;
assert.equal(lobby().hostName, '自分');
assert.equal(lobby().groups[0].rows[0].host, '7');
const session = lobby().editSession;
assert.ok(session);
assert.equal(lobby().groups[0].rows[0].edit.value, 7);
settings.hideCode = true;
assert.doesNotMatch(JSON.stringify(lobby()), /ABCDEF/);
for (const [key, bad] of [
	['maxDistance', 0],
	['maxDistance', 10.1],
	['maxDistance', 5.62],
	['maxDistance', '7'],
	['serverURL', 'https://example.com'],
	['__proto__', true],
	['wallsBlockAudio', 1],
	['publicLobby_title', 'bad\nname'],
	['publicLobby_title', 'x'.repeat(129)],
	['publicLobby_language', 'xxx'],
	['snrPushReverb', true],
	['nosGluttonySwallowVoice', 'normal'],
	['tohGhostRoles', true],
])
	assert.equal(edit(key, bad), false, key);
assert.equal(applyControl('lobby-set invalid'), false);
assert.equal(edit('maxDistance', 4.7), true);
assert.equal(lobby().groups[0].rows[0].host, '4.7');
assert.equal(lobby().groups[0].rows[0].mine, '4.7');
assert.equal(edit('wallsBlockAudio', true), true);
assert.equal(edit('publicLobby_title', '日本語 の 部屋'), true);
assert.equal(edit('publicLobby_language', 'en'), true);
assert.equal(settings.myLobbySettings.publicLobby_title, '日本語 の 部屋');
assert.equal(edit('deadOnly', true), true);
assert.equal(edit('meetingGhostOnly', true), true);
assert.equal(settings.myLobbySettings.deadOnly, false);
assert.equal(settings.myLobbySettings.meetingGhostOnly, true);
assert.equal(edit('impostorRadioOnlyMode', true), true);
assert.equal(settings.myLobbySettings.impostorRadioEnabled, true);
assert.equal(settings.myLobbySettings.wallsBlockAudio, false);
assert.equal(lobby().groups[0].rows[0].edit.locked, true);
assert.equal(edit('maxDistance', 8), false);
assert.equal(edit('wallsBlockAudio', true), false);
assert.equal(edit('haunting', true), true);
assert.equal(edit('impostorRadioOnlyMode', false), true);
assert.equal(settings.myLobbySettings.wallsBlockAudio, true);
assert.equal(settings.myLobbySettings.haunting, true);
assert.equal(settings.deckRadioOnlyBackup, undefined);
assert.equal(edit('maxDistance', 7), true);
game.gameState = GameState.TASKS;
assert.equal(edit('maxDistance', 8, session), false);
assert.equal(lobby().editSession, undefined);
game.gameState = GameState.DISCUSSION;
assert.equal(edit('wallsBlockAudio', false, session), false);
game.gameState = GameState.LOBBY;
assert.notEqual(lobby().editSession, session);
const previousSession = lobby().editSession;
game.lobbyCode = 'OTHER';
assert.equal(edit('maxDistance', 8, previousSession), false, 'Reject pending commands from another lobby');
const formerHost = lobby().editSession;
game.hostId = 33;
assert.equal(edit('maxDistance', 8, formerHost), false, 'A stale isHost flag never authorizes a write');
game.isHost = false;
assert.equal(lobby().editSession, undefined);
game.hostId = game.clientId;
game.isHost = true;
assert.equal(edit('maxDistance', 8, formerHost), false);
settings.hideCode = false;
console.log('PASS Decky host-only editing, privacy, input validation, radio preset and host migration');
game.mod = 'NoS';
game.nosAddonIds = ['UchuAddon'];
assert.deepEqual(
	lobby()
		.groups.slice(-3)
		.map((group) => group.title),
	['NoS', 'UchuAddon', '公開ロビー']
);
assert.equal(edit('nosFixerJammingLowpass', true), true);
assert.equal(settings.myLobbySettings.nosFixerJammingVoiceBlock, false);
assert.equal(edit('nosGluttonySwallowVoice', 'quiet'), true);
assert.equal(edit('nosGluttonySwallowVoice', 'invalid'), false);
game.nosAddonIds = [];
assert.equal(edit('nosGluttonySwallowVoice', 'mute'), false);
game.mod = 'TOH4E';
game.tohRoleCatalog = [
	{ roleName: 'Jackal', displayName: 'ジャッカル', customRoleType: 'Neutral', isKiller: true },
	{ roleName: 'Crew', displayName: 'クルー', customRoleType: 'Crewmate', isKiller: false },
];
assert.equal(edit('role:Jackal', true), true);
assert.equal(edit('role:Crew', true), false);
assert.equal(lobby().roleGroups[0].roles[0].checked, true);
game.mod = 'SUPER_NEW_ROLES';
assert.equal(edit('role:Jackal', false), false);
assert.equal(edit('snrPushReverb', false), true);
assert.ok(lobby().groups.some((group) => group.title === 'SNR'));
game.gameState = GameState.MENU;
assert.equal(lobby().code, null);
assert.equal(lobby().received, false);
assert.equal(lobby().groups[0].rows[0].mine, '7');
for (const invalid of ['speaker-mute', 'speaker-mute 1', 'speaker-mute true extra']) {
	assert.equal(applyControl(invalid), false);
}
for (const muted of [true, false]) {
	assert.equal(applyControl('speaker-mute ' + muted), true);
	assert.equal(readControls().speakerMuted, muted);
	assert.equal(readControls().muted, false);
	assert.equal(readControls().masterVolume, 143);
}
assert.equal(contents.send.mock.callCount(), 0, 'Speaker muting cannot toggle the microphone or deafen');
assert.equal(applyControl('mute'), true);
assert.deepEqual(contents.send.mock.calls[0].arguments, ['TOGGLE_MUTE']);
childProcess.stdout.end();
console.log('PASS Decky lobby comparison, code privacy, MOD sections and independent speaker mute');
