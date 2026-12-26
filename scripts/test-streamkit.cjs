// Pass an existing Electron build directory to reuse it. No Discord account or game is needed.
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { mkdirSync, mkdtempSync, rmSync, existsSync, realpathSync } = require('node:fs');
const { dirname, join, resolve } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

function launch() {
	const cache = resolve('.cache');
	mkdirSync(cache, { recursive: true });
	const temp = mkdtempSync(join(cache, 'bcl-streamkit-test-'));
	try {
		const output = process.argv[2] ? resolve(process.argv[2]) : join(temp, 'build');
		if (!process.argv[2]) {
			const cli = join(dirname(require.resolve('electron-vite/package.json')), 'bin/electron-vite.js');
			const build = spawnSync(process.execPath, [cli, 'build', '--outDir', output, '--logLevel', 'warn'], {
				stdio: 'inherit',
				windowsHide: true,
			});
			assert.equal(build.status, 0, 'Electron build failed');
		}
		assert.ok(existsSync(join(output, 'renderer/index.html')), 'Expected an Electron build directory');
		require('esbuild').buildSync({
			stdin: {
				contents: "export * from './src/main/streamKit'; export * from './src/common/StreamKit';",
				resolveDir: process.cwd(),
			},
			bundle: true,
			platform: 'node',
			external: ['electron'],
			outfile: join(temp, 'source.cjs'),
		});
		const result = spawnSync(require('electron'), [`--user-data-dir=${temp}`, __filename, output, temp], {
			stdio: 'inherit',
			windowsHide: true,
			timeout: 60000,
		});
		if (result.error) throw result.error;
		assert.equal(result.status, 0);
	} finally {
		assert.equal(dirname(realpathSync(temp)), realpathSync(cache));
		rmSync(temp, { recursive: true, force: true, maxRetries: 4 });
	}
}

async function until(check, label) {
	for (let i = 0; i < 100; i++) {
		if (await check()) return;
		await delay(75);
	}
	throw new Error('Timed out waiting for ' + label);
}

async function test() {
	const { app, BrowserWindow, ipcMain, session, webContents } = require('electron');
	const [output, temp] = process.argv.slice(-2);
	const { StreamKitSource, streamKitVoiceUrl, discordAvatarUrl, isDiscordId } = require(join(temp, 'source.cjs'));
	const localId = '123456789012345678';
	const otherId = '987654321098765432';
	const channel = 'https://streamkit.discord.com/overlay/voice/111111111111111111/222222222222222222';
	const emptyChannel = channel.replace('222222222222222222', '333333333333333333');
	const pasted = channel + '?limit_speaking=true&text_color=%23ffffff';
	const cdn = 'https://cdn.discordapp.com';
	const avatar = `${cdn}/avatars/${otherId}/${'a'.repeat(32)}.jpg`;
	assert.equal(streamKitVoiceUrl(pasted), channel);
	for (const invalid of [
		channel.replace('https:', 'http:'),
		channel.replace('voice', 'chat'),
		channel.replace('.com', '.com.example'),
		channel.replace('https://', 'https://foo@'),
		channel + '/extra',
		'file:///x',
	]) {
		assert.equal(streamKitVoiceUrl(invalid), '');
	}
	assert.ok(!isDiscordId(Number(otherId)) && !isDiscordId('18446744073709551616'));
	assert.equal(discordAvatarUrl(localId, avatar), '');
	assert.equal(
		discordAvatarUrl(
			otherId,
			avatar.replace(cdn + '/avatars/' + otherId, 'https://discord.com/api/v10/users/' + otherId + '/avatars')
		),
		discordAvatarUrl(otherId, avatar)
	);
	assert.equal(discordAvatarUrl(otherId, avatar.replace(cdn, 'https://example.org')), '');
	assert.equal(discordAvatarUrl(otherId, 'file:///test.png'), '');

	await app.whenReady();
	const image = () =>
		new Response(
			'<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#5865f2"/></svg>',
			{ headers: { 'Content-Type': 'image/svg+xml' } }
		);
	const partition = session.fromPartition('streamkit-voice');
	let loads = 0;
	partition.protocol.handle('https', (request) => {
		if (request.url.startsWith(cdn + '/')) return image();
		if (request.url.startsWith(emptyChannel + '?')) {
			return new Response('<ul class="voice_states"></ul>', { headers: { 'Content-Type': 'text/html' } });
		}
		assert.equal(request.url, channel + '?limit_speaking=false&hide_names=true');
		loads++;
		return new Response(
			`<ul class="voice_states">
			<li data-userid="${localId}" class="voice_state wrapper_speaking"><img class="voice_avatar" src="${cdn}/embed/avatars/2.png"></li>
			<li data-userid="${otherId}" class="voice_state self_mute"><img class="voice_avatar" src="${avatar}"></li>
		</ul>`,
			{ headers: { 'Content-Type': 'text/html' } }
		);
	});
	session.defaultSession.protocol.handle('https', (request) =>
		request.url.startsWith(cdn + '/') ? image() : new Response(null, { status: 404 })
	);
	const settings = {
		enableOverlay: true,
		overlayPosition: 'right',
		obsOverlay: true,
		obsSecret: 'TESTOBS01',
		obsDiscordEnabled: false,
		serverURL: 'https://example.org',
		language: 'ja',
		myLobbySettings: {},
		playerConfigMap: {},
		discordUserIds: {},
		streamKitEnabled: false,
		streamKitUrl: '',
	};
	const source = new StreamKitSource(() => settings);
	const player = {
		id: 1,
		clientId: 11,
		playerConfigId: 22,
		name: 'テスト',
		playerUid: 'uid',
		isLocal: false,
		currentOutfit: 0,
		shiftedColor: -1,
		colorId: 1,
		appearanceHatId: '',
		appearanceSkinId: '',
		appearanceVisorId: '',
	};
	const game = {
		gameState: 0,
		mod: 'NONE',
		players: [{ ...player, isLocal: true, id: 0, clientId: 10, name: '自分', playerConfigId: 10 }, player],
	};
	const voice = {
		localTalking: false,
		localIsAlive: true,
		otherTalking: { 11: true },
		otherDead: {},
		playerSocketIds: { 11: 'peer' },
		socketClients: { peer: { clientId: 11 } },
	};
	function makeWindow() {
		const win = new BrowserWindow({
			show: false,
			width: 750,
			height: 630,
			frame: false,
			webPreferences: {
				preload: join(output, 'preload/index.mjs'),
				sandbox: false,
				contextIsolation: true,
				backgroundThrottling: false,
			},
		});
		source.attach(win.webContents);
		return win;
	}
	const overlayWindow = makeWindow(),
		settingsWindow = makeWindow();
	const overlay = overlayWindow.webContents,
		panel = settingsWindow.webContents;
	const sendSettings = () => {
		panel.send('settings:changed', settings);
		overlay.send('NOTIFY_SETTINGS_CHANGED', settings);
	};
	ipcMain.handle('settings:get', () => settings);
	ipcMain.handle('OBS_CAPTIONS_STATUS', () => ({ state: 'unsupported' }));
	ipcMain.on('settings:set', (_, key, value) => {
		settings[key] = value;
		sendSettings();
	});
	ipcMain.on('SEND_TO_MAINWINDOW', (_, event) => {
		if (event === 'SETTINGS_REQUEST_INITVALUES') panel.send('SETTINGS_NOTIFY_GAME_STATE_CHANGED', game);
		if (event === 'REQUEST_INITVALUES') {
			overlay.send('NOTIFY_SETTINGS_CHANGED', settings);
			overlay.send('NOTIFY_GAME_STATE_CHANGED', game);
			overlay.send('NOTIFY_VOICE_STATE_CHANGED', voice);
		}
	});
	const file = join(output, 'renderer/index.html');
	await overlayWindow.loadFile(file, { query: { view: 'overlay', lite: '1' } });
	await settingsWindow.loadFile(file, { query: { view: 'settings', lite: '1' } });
	const count = (selector) => overlay.executeJavaScript(`document.querySelectorAll('${selector}').length`);
	const expectIcons = (n) =>
		until(async () => (await count('.overlay-discord-icon:not([hidden])')) === n, n + ' avatars');
	const expectLayout = async (...expected) => {
		const layouts = await overlay.executeJavaScript(`Array.from(document.querySelectorAll('.overlay-avatar'), row => {
			const slot = row.getBoundingClientRect();
			const crew = row.querySelector('.overlay-character').getBoundingClientRect();
			const discord = row.querySelector('.overlay-discord-icon:not([hidden])')?.getBoundingClientRect();
			const percent = rect => Math.round(rect.width * 100 / slot.width);
			if (!discord) return percent(crew) === 100 ? 'solo' : 'shrunk';
			const [main, badge] = discord.width > crew.width ? [discord, crew] : [crew, discord];
			if (percent(main) !== 100 || percent(badge) !== 52 || badge.left >= main.left || badge.bottom <= main.bottom)
				return 'misplaced';
			return main === discord ? 'discord' : 'crew';
		})`);
		assert.deepEqual(layouts, expected);
	};
	await until(async () => (await count('.player_wrapper')) === 2, 'game avatars');
	assert.equal(loads, 0);
	const click = (selector) =>
		until(
			() =>
				panel.executeJavaScript(
					`!!document.querySelector('${selector}') && (document.querySelector('${selector}').click(),true)`
				),
			selector
		);
	const fill = (selector, value) =>
		until(
			() =>
				panel.executeJavaScript(`(() => {
		const input = document.querySelector('${selector}');
		if (!input) return false;
		Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input, ${JSON.stringify(value)});
		input.dispatchEvent(new InputEvent('input',{bubbles:true, inputType:'insertFromPaste'}));
		return true;
	})()`),
			selector
		);
	await click('nav [role=button]:nth-child(8)');
	const primarySwitch = 'input[aria-label="Discordアイコンを大きく表示"]';
	assert.equal(await panel.executeJavaScript(`!!document.querySelector('${primarySwitch}')`), false);
	await click('input[aria-label="キャラクターにDiscordアイコンを表示"]');
	const field = 'input[aria-label="ボイスウィジェットのURL"]';
	await fill(field, 'https://example.org');
	assert.equal(settings.streamKitUrl, '');
	await fill(field, pasted);
	await until(() => settings.streamKitUrl === channel, 'normalized voice URL');
	await click('nav [role=button]:nth-child(4)');
	await fill('input[aria-label="自分 DiscordユーザーID"]', localId);
	await until(() => settings.discordUserIds.self === localId, 'self ID');
	const otherField = 'input[aria-label="テスト DiscordユーザーID"]';
	await fill(otherField, 'not-a-discord-id');
	assert.equal(settings.discordUserIds['uid-22'], undefined);
	await fill(otherField, otherId);
	await until(() => settings.discordUserIds['uid-22'] === otherId, 'other ID');
	await expectIcons(2);
	await until(() => panel.executeJavaScript('document.querySelectorAll("img").length >= 2'), 'player previews');
	await until(
		() =>
			overlay.executeJavaScript(
				'Array.from(document.querySelectorAll(".overlay-discord-icon")).filter(i => i.naturalWidth > 0).length === 2'
			),
		'decoded avatars'
	);
	assert.equal(loads, 1);
	const widget = () => webContents.getAllWebContents().find((wc) => wc.session === partition);
	assert.equal(await widget().executeJavaScript('typeof window.electron'), 'undefined');
	assert.equal(await count('.player_wrapper:first-child .overlay-discord-icon.talking'), 0);
	assert.equal(await count('.player_wrapper:last-child .overlay-discord-icon.talking'), 1);
	await expectLayout('crew', 'crew');
	await click('nav [role=button]:nth-child(8)');
	const togglePrimary = async (enabled) => {
		await click(primarySwitch);
		await until(
			async () => settings.streamKitDiscordPrimary === enabled && (await count('.discord-primary')) === Number(enabled),
			'main icon switch'
		);
		await expectIcons(2);
	};
	await togglePrimary(true);
	await expectLayout('discord', 'discord');
	await togglePrimary(false);
	await expectLayout('crew', 'crew');
	await togglePrimary(true);
	await click('nav [role=button]:nth-child(4)');
	assert.equal(loads, 1);
	voice.localTalking = true;
	voice.otherTalking[11] = false;
	overlay.send('NOTIFY_VOICE_STATE_CHANGED', voice);
	await until(
		async () => (await count('.player_wrapper:first-child .overlay-discord-icon.talking')) === 1,
		'local voice'
	);
	assert.equal(await count('.player_wrapper:last-child .overlay-discord-icon.talking'), 0);
	await expectLayout('discord', 'discord');
	await overlay.executeJavaScript(
		`document.querySelector('.player_wrapper:last-child .overlay-discord-icon').dispatchEvent(new Event('error'))`
	);
	await expectIcons(1);
	await expectLayout('discord', 'solo');
	settings.compactOverlay = true;
	sendSettings();
	await until(async () => (await count('.player_wrapper')) === 1, 'compact mode');
	await expectIcons(1);
	await expectLayout('discord');
	assert.equal(await count('.overlay-discord-icon.talking'), 1);
	settings.compactOverlay = false;
	sendSettings();
	await expectIcons(2);
	// Reload into the standard renderer while the settings preview keeps the same channel open.
	await overlayWindow.loadFile(file, { query: { view: 'overlay', lite: '0' } });
	await expectIcons(2);
	await expectLayout('discord', 'discord');
	assert.equal(loads, 1);
	assert.equal(await count('.player_wrapper:first-child .overlay-discord-icon.talking'), 1);
	for (const flag of ['camouflaged', 'mixupSabotaged']) {
		overlay.send('NOTIFY_GAME_STATE_CHANGED', { ...game, [flag]: true });
		await expectIcons(0);
		await expectLayout('solo', 'solo');
		overlay.send('NOTIFY_GAME_STATE_CHANGED', game);
		await expectIcons(2);
	}
	overlay.send('NOTIFY_GAME_STATE_CHANGED', { ...game, players: [game.players[0], { ...player, shiftedColor: 2 }] });
	await expectIcons(1);
	overlay.send('NOTIFY_GAME_STATE_CHANGED', game);
	await expectIcons(2);
	await widget().executeJavaScript('document.querySelector("li:last-child").remove()');
	await expectIcons(1);
	await expectLayout('discord', 'solo');
	assert.equal(await count('.player_wrapper'), 2);
	await fill(otherField, '');
	await until(() => !settings.discordUserIds['uid-22'], 'unlink');
	settings.streamKitUrl = emptyChannel;
	sendSettings();
	await expectIcons(0);
	await until(() => widget()?.getURL().startsWith(emptyChannel), 'channel switch');
	settings.streamKitUrl = channel;
	sendSettings();
	await expectIcons(1);
	assert.equal(loads, 2);
	await click('nav [role=button]:nth-child(11)');
	const obsToggle = 'input[aria-label="OBSにもDiscordアイコンを表示"]';
	const obsUrl = () =>
		panel.executeJavaScript(`document.querySelector('input[aria-label="OBSブラウザソースURL"]')?.value`);
	await until(async () => !!(await obsUrl()), 'legacy OBS URL');
	const originalUrl = await obsUrl();
	assert.equal(new URL(originalUrl).searchParams.get('secret'), settings.obsSecret);
	await click(obsToggle);
	await until(() => settings.obsDiscordEnabled, 'enable OBS icons');
	assert.equal(await obsUrl(), originalUrl, 'OBS URL is unchanged');
	await click(obsToggle);
	await until(() => !settings.obsDiscordEnabled, 'legacy OBS mode');
	assert.equal(await obsUrl(), originalUrl);
	await expectLayout('discord', 'solo');
	settings.streamKitEnabled = false;
	sendSettings();
	await expectIcons(0);
	await expectLayout('solo', 'solo');
	await until(() => !widget(), 'widget shutdown');
	assert.equal(settings.discordUserIds.self, localId);
	console.log(
		'PASS StreamKit URL, mappings, previews, isolated widget, both icon layouts, voice, fallback, disguises and VC exit'
	);
}

if (!process.versions.electron) launch();
else
	test().then(
		() => require('electron').app.exit(0),
		(error) => {
			console.error(error);
			require('electron').app.exit(1);
		}
	);
