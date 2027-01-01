import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import vm from 'node:vm';
import ts from 'typescript';
import { build } from 'esbuild';

// Execute the production reader's addon integration with the actual TCP client
// and state decoder. Native game-memory reads remain outside this fixture.
const file = 'src/main/GameReader.ts';
const parsed = ts.createSourceFile(file, await readFile(file, 'utf8'), ts.ScriptTarget.Latest, true);
const reader = parsed.statements.find((n) => ts.isClassDeclaration(n) && n.name?.text === 'GameReader');
const loop = reader.members.find((n) => n.name?.getText(parsed) === 'loop');
const statements = loop.body.statements.find(ts.isTryStatement).tryBlock.statements;
const declares = (statement, name) =>
	ts.isVariableStatement(statement) &&
	statement.declarationList.declarations.some((n) => n.name.getText(parsed) === name);
const first = statements.findIndex((n) => declares(n, 'readNos'));
const last = statements.findIndex((n) => declares(n, 'addonState'));
assert(first >= 0 && last > first, 'Use the complete production snapshot-to-addon-state block');
const code = ts.transpileModule(
	`(async function(state, snrActive, lobbyCode, players, localPlayer) {
		${statements
			.slice(first, last + 1)
			.map((n) => n.getText(parsed))
			.join('\n')}
		return addonState;
	})`,
	{ compilerOptions: { target: ts.ScriptTarget.ES2022 } }
).outputText;
const bundle = await build({
	stdin: {
		contents: `export { nosAddonLink } from './src/main/nosAddonLink';
			export { readTanukiAddonState } from './src/main/tanukiAddonState';
			export { hasTanukiAddon } from './src/common/tanukiAddon';
			export { GameState } from './src/common/AmongUsState';`,
		resolveDir: process.cwd(),
		loader: 'ts',
	},
	bundle: true,
	platform: 'node',
	format: 'esm',
	write: false,
});
const { nosAddonLink, readTanukiAddonState, hasTanukiAddon, GameState } = await import(
	`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`
);
const execute = vm.runInNewContext(code, {
	nosAddonLink,
	readTanukiAddonState,
	hasTanukiAddon,
	GameState,
	readBuffer() {
		throw new Error('Native reads are outside this fixture');
	},
});
const pid = 424242;
const session = 'a'.repeat(32);
const sockets = new Set();
const commands = [];
let phase = 'tasks',
	connections = 0,
	sequence = 0;
const start = Date.now();
const clone = {
	mode: 'clone',
	ownerId: 1,
	birdId: 1000001,
	sourceId: 1,
	x: 0,
	y: 0,
	range: 4,
	seconds: 10,
	recordId: 1,
	started: start,
	clips: [],
	playId: 0,
	playClip: 0,
	playStarted: 0,
};
const channels = {
	parrots: [clone],
	kites: [0, 2],
	bits: [],
	ears: [],
	heroes: [],
	portable: [],
	megaphones: [],
	dying: [],
	interviews: [],
	jamming: [],
	echoes: [],
	muted: [],
	speech: [{ playerId: 1, kind: 'stone', request: 0, expires: start + 10000, words: [], maxCharacters: 8 }],
};
const server = createServer((socket) => {
	connections++;
	sockets.add(socket);
	socket.on('close', () => sockets.delete(socket));
	socket.on('error', () => {});
	let buffer = '';
	socket.on('data', (bytes) => {
		buffer += bytes.toString();
		let end;
		while ((end = buffer.indexOf('\n')) >= 0) {
			const message = JSON.parse(buffer.slice(0, end));
			buffer = buffer.slice(end + 1);
			if (message.kind === 'hello') {
				socket.write(JSON.stringify({ kind: 'hello', protocol: 1, pid, nonce: message.nonce, session }) + '\n');
			} else if (message.kind === 'poll') {
				socket.write(
					JSON.stringify({
						kind: 'state',
						protocol: 1,
						pid,
						session,
						sequence: ++sequence,
						unixMs: Date.now(),
						phase,
						localPlayer: 1,
						host: true,
						channels,
					}) + '\n'
				);
			} else commands.push(message);
		}
	});
});
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check, tick) {
	const deadline = Date.now() + 3000;
	while (!check()) {
		assert(Date.now() < deadline, 'Timed out waiting for the fixture addon');
		await tick();
		await delay(20);
	}
}
const oldLocal = process.env.LOCALAPPDATA;
try {
	// Missing-file fallback must not consult the user's actual running game.
	process.env.LOCALAPPDATA = resolve(tmpdir(), `tbcl-addon-no-files-${process.pid}`);
	await new Promise((r) => server.listen(0, '127.0.0.1', r));
	const marker = 0x54420000 | server.address().port;
	const player = { id: 1, isLocal: true, disconnected: false };
	const owner = {
		pid,
		amongUs: {},
		loadedMod: { id: 'NoS' },
		nosAddonIds: ['tanuki.bcl.roles'],
		is_linux: false,
		cosmeticsEnabled: false,
		snrRound: 1,
		nosSnapshot: { update: () => ({ addonData: marker, players: [{ playerId: 1 }] }), reset() {} },
		nosPalette: { reset() {} },
		nosRoles: { update: () => new Map(), reset() {} },
		applyNosAppearance() {},
		applyNosRoles() {},
	};
	const poll = (state = GameState.TASKS, lobby = 'fixture') =>
		execute.call(owner, state, state === GameState.TASKS || state === GameState.DISCUSSION, lobby, [player], player);
	// Establish a legitimate profile before asking the real reader block to consume it.
	await until(
		() => nosAddonLink.current(pid),
		() => nosAddonLink.update(pid, 'fixture:1:game', marker, phase, player.id)
	);
	assert.equal(
		(await poll()).nosParrots?.[0]?.recordId,
		1,
		'A normal game read must preserve the received clone recording state'
	);
	assert.deepEqual((await poll()).nosKites, [0, 2], 'Both kite speakers reach the live reader');
	delete process.env.LOCALAPPDATA;
	assert.deepEqual((await poll()).nosKites, [0, 2], 'A connected Proton profile needs no Windows path');
	process.env.LOCALAPPDATA = resolve(tmpdir(), `tbcl-addon-no-files-${process.pid}`);
	for (let i = 0; i < 50; i++) {
		assert.equal((await poll()).nosParrots?.[0]?.recordId, 1, 'Repeated reads retain the clone capture');
		await delay(20);
	}
	assert.equal(connections, 1, 'Repeated game reads reuse one addon connection');
	assert(
		nosAddonLink.sendCommand(pid, 'ready', { players: [1], neural: [1] }),
		'Neural readiness still uses the unified link after repeated game reads'
	);
	await until(
		() => commands.length,
		() => {}
	);
	assert.deepEqual(commands.at(-1).neural, [1]);
	phase = 'meeting';
	await until(
		() => nosAddonLink.current(pid)?.phase === 'meeting',
		() => poll(GameState.DISCUSSION)
	);
	assert.equal((await poll(GameState.DISCUSSION)).nosParrots?.[0]?.recordId, 1);
	assert.equal((await poll(GameState.DISCUSSION)).nosKites, undefined, 'Never use airborne audio during meetings');
	channels.kites = [];
	assert.equal(connections, 1, 'A meeting phase change reuses the same game connection');
	phase = 'tasks';
	await until(
		() => nosAddonLink.current(pid)?.phase === 'tasks',
		() => poll()
	);
	assert.deepEqual((await poll()).nosKites, [], 'No kite voices carry into the next task phase');
	await poll(GameState.TASKS, 'new-lobby');
	assert.equal(nosAddonLink.current(pid), undefined, 'A different lobby invalidates the old profile');
	await until(
		() => nosAddonLink.current(pid),
		() => poll(GameState.TASKS, 'new-lobby')
	);
	assert.equal(connections, 2, 'A different lobby establishes one replacement connection');
	owner.nosAddonIds = [];
	await poll(GameState.TASKS, 'new-lobby');
	assert.equal(nosAddonLink.current(pid), undefined, 'Removing the addon clears its profile');
	assert.equal(nosAddonLink.sendCommand(pid, 'ready', { players: [1], neural: [1] }), false);
	console.log(
		'PASS actual reader + TCP client: clone state survives 50 reads; neural readiness retained; meeting reuses link; lobby/addon removal clears it'
	);
} finally {
	nosAddonLink.close();
	for (const socket of sockets) socket.destroy();
	await new Promise((r) => server.close(r));
	if (oldLocal === undefined) delete process.env.LOCALAPPDATA;
	else process.env.LOCALAPPDATA = oldLocal;
}
