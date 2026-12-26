import assert from 'node:assert/strict';
import { once } from 'node:events';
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
