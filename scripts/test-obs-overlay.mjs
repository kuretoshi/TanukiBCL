import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { build } from 'esbuild';
import ts from 'typescript';

async function bundle(entry) {
	const result = await build({ entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', loader: { '.png': 'dataurl' }, write: false });
	return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].contents).toString('base64')}`);
}

const lite = process.argv.includes('--lite');
if (lite) process.env.BETTERCREWLINK_LITE = '1';
const { isLiteRuntime } = await bundle('src/common/appVariant.ts');
if (lite) assert.equal(isLiteRuntime(), true, 'Lite verification must select the Lite runtime');

const { GameState } = await bundle('src/common/AmongUsState.ts');
const { nosDisplayColor } = await bundle('src/common/NosSnapshot.ts');
const { DEFAULT_PLAYERCOLORS } = await bundle('src/common/playerColors.ts');
const { obsAppearance } = await bundle('src/renderer/voice/ObsSkinAssets.ts');
const { ObsDiscordAvatars } = await bundle('src/renderer/voice/ObsDiscordAvatars.ts');
const { ObsOutfits } = await bundle('src/renderer/voice/ObsOutfits.ts');
globalThis.fetch = async () => Response.json({ hats: [], Visors: [] });
globalThis.Image = class {};
const source = ts.createSourceFile(
	'VoiceController.ts',
	await readFile('src/renderer/voice/VoiceController.ts', 'utf8'),
	ts.ScriptTarget.Latest,
	true
);
const controller = source.statements.find(
	(node) => ts.isClassDeclaration(node) && node.name.text === 'VoiceController'
);
const publisher = controller.members.find((node) => node.name?.getText(source) === 'publishMobileAndObs');
const settings = { obsOverlay: true, obsSecret: 'OBSSECRET' };
let playerColors = DEFAULT_PLAYERCOLORS;
const publishMobileAndObs = vm.runInNewContext(
	ts.transpileModule(`({ ${publisher.getText(source)} })`, {
		compilerOptions: { target: ts.ScriptTarget.ES2022 },
	}).outputText,
	{
		GameState,
		nosDisplayColor,
		DEFAULT_PLAYERCOLORS,
		obsAppearance,
		SettingsStore: {
			get store() {
				return settings;
			},
		},
		gameStore: { getSnapshot: () => ({ playerColors }) },
	}
).publishMobileAndObs;

const signals = [];
const encoded = [];
const image = 'data:image/webp;base64,AAAA';
const loaded = [];
const subject = {
	obsOutfits: new ObsOutfits(async (src) => {
		loaded.push(src);
		if (src.includes('missing')) throw new Error('missing sprite');
		return 'data:image/png;base64,' + 'A'.repeat(35000);
	}),
	obsDiscord: new ObsDiscordAvatars(async (src) => {
		encoded.push(src);
		return image;
	}),

	prev: { obsPayload: '' },
	obsSkinAssets: { setActive() {} },
	snapshot: { socketClients: {}, playerSocketIds: {}, otherTalking: {}, otherDead: {}, talking: false },
	connection: { isMobileRunning: false, signalTo: (target, data) => signals.push({ target, data }) },
	getEffectiveGameState: (state) => state,
	getVisibleRadioClientIds: () => [],
};
const player = {
	id: 0,
	clientId: 100,
	name: 'Local',
	isLocal: true,
	colorId: 1,
	hatId: '',
	skinId: '',
	visorId: '',
	appearanceHatId: '',
	appearanceSkinId: '',
	appearanceVisorId: '',
	currentOutfit: 0,
	petId: 0,
	inVent: false,
	isDead: false,
	disconnected: false,
	bugged: false,
	shiftedColor: -1,
};
function publish(players, gameState = GameState.LOBBY, mod = 'NoS', oldGameState = GameState.TASKS) {
	const state = { players, gameState, oldGameState, mod, oldMeetingHud: false, lobbyCode: 'ABCDEF' };
	publishMobileAndObs.call(
		subject,
		subject.getEffectiveGameState?.(state) ?? state,
		players?.find((value) => value.isLocal)
	);
	return signals.at(-1)?.data;
}
function assertPalette(frame, expected) {
	// Check the serialized payload: OBS indexes both colors while rendering each avatar.
	const received = JSON.parse(JSON.stringify(frame));
	for (const value of received.overlayState.players) {
		assert.equal(value.realColor?.length, 2, 'OBS needs a body and shadow color even while NoS data resets');
		assert.ok(value.realColor.every((color) => /^#[a-f\d]{6}$/i.test(color)));
	}
	if (expected) assert.deepEqual(received.overlayState.players[0].realColor, expected);
	return received;
}

assertPalette(publish([player]), DEFAULT_PLAYERCOLORS[1]);
assert.equal(signals.at(-1).target, settings.obsSecret);

// A live NoS round loses its published snapshot before the lobby palette is available.
const livePlayer = { ...player, nosPlayer: { colorR: 0.2, colorG: 0.8, colorB: 0.4 } };
let frame = assertPalette(publish([livePlayer], GameState.TASKS), DEFAULT_PLAYERCOLORS[1]);
assert.equal(frame.overlayState.players[0].nosColor, '#33cc66');
frame = assertPalette(publish([player], GameState.LOBBY), DEFAULT_PLAYERCOLORS[1]);
assert.equal(frame.overlayState.gameState, GameState.LOBBY);
frame = assertPalette(publish([{ ...player, nosLobbyColor: '#50ef39' }]), DEFAULT_PLAYERCOLORS[1]);
assert.equal(frame.overlayState.players[0].nosColor, '#50ef39');
frame = assertPalette(publish([livePlayer], GameState.TASKS), DEFAULT_PLAYERCOLORS[1]);
assert.equal(frame.overlayState.players[0].nosColor, '#33cc66', 'the next match receives the new NoS color');

for (const mod of ['NoS', 'NONE', 'SUPER_NEW_ROLES', 'TOH4E']) {
	frame = assertPalette(publish([{ ...player, colorId: -1 }], GameState.LOBBY, mod), DEFAULT_PLAYERCOLORS[0]);
	assertPalette(publish([{ ...player, colorId: 999 }], GameState.TASKS, mod), DEFAULT_PLAYERCOLORS[0]);
	assertPalette(publish([{ ...player, colorId: undefined }], GameState.DISCUSSION, mod), DEFAULT_PLAYERCOLORS[0]);
	if (mod !== 'NoS') assert.equal(frame.overlayState.players[0].nosColor, undefined);
}

playerColors = [['#123456', '#102030']];
assertPalette(publish([{ ...player, colorId: 0 }], GameState.LOBBY, 'NONE'), playerColors[0]);
playerColors = [];
assertPalette(publish([player], GameState.LOBBY, 'NONE'), DEFAULT_PLAYERCOLORS[0]);

const count = signals.length;
publish([player], GameState.LOBBY, 'NONE');
assert.equal(signals.length, count, 'unchanged frames remain deduplicated');
settings.obsOverlay = false;
publish([livePlayer], GameState.TASKS);
assert.equal(signals.length, count, 'disabled OBS does not send frames');
settings.obsOverlay = true;
settings.obsSecret = 'short';
publish([livePlayer], GameState.TASKS);
assert.equal(signals.length, count, 'invalid OBS secrets do not send frames');
settings.obsSecret = 'OBSSECRET';
publish(undefined);
assert.equal(signals.length, count, 'unavailable player lists do not send frames');
frame = publish([], GameState.MENU, 'NONE', GameState.TASKS);
assert.equal(frame.overlayState.gameState, GameState.MENU, 'leaving the game still clears OBS');

// No in-game overlay is needed. Only the thumbnail and its random key may cross the OBS connection.
const url = 'https://streamkit.discord.com/overlay/voice/111111111111111111/222222222222222222';
const discordId = '123456789012345678';
const src = 'https://cdn.discordapp.com/avatars/' + discordId + '/' + 'a'.repeat(32) + '.png?size=128';
Object.assign(settings, {
	enableOverlay: false,
	overlayPosition: 'right',
	streamKitEnabled: true,
	streamKitUrl: url,
	discordUserIds: { self: discordId, 'uid-22': discordId },
});
const snapshot = { status: 'ready', url, avatars: { [discordId]: src } };
subject.obsDiscord.setSnapshot(snapshot);
const peer = { ...player, isLocal: false, id: 1, clientId: 101, playerConfigId: 22, playerUid: 'peer' };
const players = [player, peer];
subject.snapshot.playerSocketIds[101] = 'remote';
subject.snapshot.socketClients.remote = { clientId: 101 };
const legacyFrame = JSON.parse(JSON.stringify(publish(players)));
assert.equal(encoded.length, 0, 'the legacy OBS mode never converts or sends icons');
settings.obsDiscordEnabled = true;
frame = publish(players);
assert.equal(frame.overlayState.players[0].discordAvatarKey, undefined, 'wait for successful conversion');
await new Promise((resolve) => setImmediate(resolve));
frame = publish(players);
const key = frame.overlayState.players[0].discordAvatarKey;
assert.match(key, /^[a-f0-9-]{36}$/);
assert.equal(frame.overlayState.players[1].discordAvatarKey, key);
assert.equal(frame.discordImages[key], image);
assert.equal(frame.discordPrimary, false);
assert.deepEqual(encoded, [src], 'one conversion for a shared image');
assert.doesNotMatch(JSON.stringify(signals), /123456789012345678|discordapp\.com|streamkit\.discord\.com/);
settings.obsDiscordEnabled = false;
assert.deepEqual(
	JSON.parse(JSON.stringify(publish(players))),
	legacyFrame,
	'switching off restores the original wire format'
);
settings.obsDiscordEnabled = true;
assert.equal(publish(players).discordImages[key], image);
settings.streamKitDiscordPrimary = true;
subject.snapshot.talking = true;
frame = publish(players);
assert.equal(frame.discordPrimary, true);
assert.equal(frame.localTalking, true);
assert.equal(frame.discordImages, undefined, 'voice and layout changes reuse cached thumbnails');
const sent = signals.length;
publish(players);
assert.equal(signals.length, sent);
const now = Date.now;
try {
	Date.now = () => now() + 6000;
	assert.equal(publish(players).discordImages[key], image, 'late OBS sources receive the current images');
} finally {
	Date.now = now;
}
frame = publish([player, { ...peer, shiftedColor: 2 }], GameState.TASKS);
assert.equal(frame.overlayState.players[1].discordAvatarKey, undefined);
assert.equal(frame.overlayState.players[1].hideVoice, true);
for (const flag of ['camouflaged', 'mixupSabotaged']) {
	subject.getEffectiveGameState = (state) => ({ ...state, [flag]: true });
	frame = publish(players);
	assert.ok(frame.overlayState.players.every((value) => !value.discordAvatarKey));
	assert.equal(frame.overlayState.hideNames, true);
	assert.equal(frame.discordImages, undefined);
	subject.getEffectiveGameState = (state) => state;
	assert.equal(publish(players).discordImages[key], image);
}
settings.streamKitEnabled = false;
assert.equal(publish(players).overlayState.players[0].discordAvatarKey, undefined);
settings.streamKitEnabled = true;
settings.streamKitUrl = url.replace('222222222222222222', '333333333333333333');
assert.equal(publish(players).overlayState.players[0].discordAvatarKey, undefined, 'old channel is ignored');
settings.streamKitUrl = url;
assert.equal(publish(players).discordImages[key], image);
subject.obsDiscord.setSnapshot({ ...snapshot, avatars: {} });
assert.equal(publish(players).overlayState.players[0].discordAvatarKey, undefined, 'VC exit');

const nos = {
	...livePlayer,
	nosCosmetics: Object.fromEntries(
		['hat', 'hatBack', 'skin', 'bodyMask', 'visor'].map((part) => [part, 'nos-cosmetic://image/' + part])
	),
};
const snr = {
	...player,
	hatId: 'hat_old',
	appearanceHatId: 'Modded_first',
	appearanceSkinId: 'Modded_skin',
	appearanceVisorId: 'Modded_visor',
	snrHat2Id: 'Modded_second',
	snrVisor2Id: 'Modded_second_visor',
};
const collect = async (p, mod) => {
	const assets = {};
	const first = signals.length;
	for (let i = 0; i < 9; i++) {
		Date.now = () => now() + i * 150;
		publish([p], GameState.TASKS, mod);
		await new Promise((resolve) => setImmediate(resolve));
	}
	for (const { data } of signals.slice(first)) {
		assert.ok(Object.values(data.outfitImages ?? {}).join('').length <= 128000);
		// Existing sources request skins via the legacy skinSource and bodyMaskSource fields.
		assert.doesNotMatch(JSON.stringify([data.overlayState.players[0].outfit, data.outfitImages]), /nos-cosmetic:|snr-cosmetic:|static:|Modded_second/);
		Object.assign(assets, data.outfitImages);
	}
	const row = signals.at(-1).data.overlayState.players[0];
	for (const { key } of Object.values(row.outfit ?? {})) assert.ok(assets[key]);
	return row;
};
try {
	const first = await collect(nos, 'NoS');
	assert.equal(first.nosColor, '#33cc66');
	if (!lite) {
		assert.deepEqual(Object.keys(first.outfit).sort(), ['base', 'bodyMask', 'hat', 'hatBack', 'skin', 'visor']);
		assert.equal(first.outfit.hatBack.top, '-52%');
		assert.ok(loaded.includes('nos-body:#33cc66'));
		const unchanged = signals.length;
		publish([nos], GameState.TASKS);
		assert.equal(signals.length, unchanged);
		Date.now = () => now() + 12000;
		assert.ok(publish([nos], GameState.TASKS).outfitImages, 'replay for late OBS sources');
	}
	const second = await collect(snr, 'SUPER_NEW_ROLES');
	assert.equal(second.hatId, 'Modded_first', 'legacy display ID retained');
	assert.equal(first.skinSource, 'nos-cosmetic://image/skin');
	assert.equal(first.bodyMaskSource, 'nos-cosmetic://image/bodyMask');
	if (lite) {
		assert.equal(loaded.length, 0);
		assert.equal(second.outfit, undefined);
	} else {
		assert.deepEqual(Object.keys(second.outfit).sort(), [
			'base',
			'hat',
			'hat2',
			'hat2Back',
			'hatBack',
			'skin',
			'visor',
			'visor2',
		]);
		assert.ok(loaded.includes('snr-cosmetic://hat-back/Modded_second?color=1'));
		assert.ok(loaded.includes('snr-cosmetic://visor/Modded_second_visor?color=1'));
		assert.ok(loaded.includes('snr-cosmetic://hat-front/Modded_first?color=1'));
		assert.equal(second.outfit.visor2.width, '140%');
		frame = publish([{ ...snr, snrVisor2Id: 'Modded_missing' }], GameState.TASKS, 'SUPER_NEW_ROLES');
		assert.equal(frame.overlayState.players[0].outfit.visor2, undefined);
		assert.ok(frame.overlayState.players[0].outfit.hat2);
		assert.equal(publish([player], GameState.TASKS, 'SUPER_NEW_ROLES').overlayState.players[0].outfit, undefined);
		assert.equal(publish([snr], GameState.TASKS, 'NONE').overlayState.players[0].outfit, undefined);
	}
} finally {
	Date.now = now;
}
console.log(
	`PASS OBS${lite ? ' Lite' : ''}: palettes, Discord layouts, NoS/SNR layers, legacy IDs, batching, replay and fallback`
);
