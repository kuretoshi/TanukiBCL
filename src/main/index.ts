import { createSpeechDictionaryWindow } from './speechDictionaryWindow';
import { registerLocalSpeechIpc } from './localSpeechSettings';
import electronUpdater from 'electron-updater';
import { verifyDebugPassword } from './debugAuth';
import { verifyRemoteDebugPassword } from './remoteDebugAuth';
import { checkPlayerBan, managePlayerBans } from './playerBans';
import { setVoiceDebugEnabled } from './GameReader';
import { app, BrowserWindow, ipcMain, session, net, protocol, dialog, screen } from 'electron';
import { copyFile } from 'node:fs/promises';
import windowStateKeeper from 'electron-window-state';
import { platform } from 'os';
import { join as joinPath } from 'path';
import { pathToFileURL } from 'url';
import './hook';
import overlayWindowModule from 'electron-overlay-window';
const { overlayWindow } = overlayWindowModule;
import { initializeIpcHandlers, initializeIpcListeners, notifySettingsWindowPresence } from './ipc-handlers';
import { AutoUpdaterState, IpcRendererMessages, IpcHandlerMessages } from '../common/ipc-messages';
import { ProgressInfo, UpdateInfo } from 'builder-util-runtime';
import { currentSettings, initSettingsIpc } from './settingsStore';
const { autoUpdater } = electronUpdater;
import Store from 'electron-store';
import { ISettings } from '../common/ISettings';
import { getVariantStoreName } from '../common/appVariant';
import { gameReader, onGameStateChanged } from './hook';
import { registerNosVoiceRoleBridge } from './nosVoiceRoleBridge';
import { registerObsCaptions } from './obsCaptions';
import { nosAddonLink } from './nosAddonLink';
import { StreamKitSource } from './streamKit';
import { GenerateHat } from './avatarGenerator';
import { getAppArgs } from './args';
import { getSteamDeckCommand, launchSteamDeckGame } from './steamDeck';
import { watchGamescopeOverlay } from './gamescopeOverlay';
import { startSteamDeckControls } from './steamDeckControls';
import { findSnrCosmeticFile, SnrCosmeticPart } from './snrCosmetics';
import { findSnrBundledCosmetic } from './snrBundleCosmeticsClient';
import {
	initializeDebugLogging,
	registerWindowLogging,
	isDebugLoggingEnabled,
	setDebugLoggingEnabled,
	readDebugLog,
	getLogFilePaths,
} from './logger';
const args = getAppArgs();
const streamKit = new StreamKitSource(currentSettings);
const steamDeckCommand = getSteamDeckCommand();
const steamDeckMode = steamDeckCommand !== undefined;
const gamescopeOverlay = steamDeckMode && process.env.BETTERCREWLINK_GAMESCOPE_OVERLAY === '1';
const debugLoggingAtStartup = !!isDebugLoggingEnabled();

const isDevelopment = !app.isPackaged;
const rawAppVersion: string = isDevelopment ? 'DEV' : autoUpdater.currentVersion.version;
const appVersion: string = rawAppVersion;
const displayAppVersion: string = rawAppVersion === '3.1.6-20' ? '3.1.6-2' : rawAppVersion;
const isLiteApp =
	process.env.BETTERCREWLINK_LITE === '1' || /lite/i.test(process.execPath) || /lite/i.test(app.getName());
const devTools = !steamDeckMode && !isLiteApp && args.devtools !== false && (isDevelopment || args.dev === 1);
const appDisplayName = isLiteApp ? 'タヌキのベタクルLite' : 'タヌキのベタクル';
const internalAppName = isLiteApp ? 'TanukiBCLLite' : 'TanukiBCL';
app.setName(appDisplayName);
app.setAppUserModelId(isLiteApp ? 'net.ottomated.crewlinkkai.lite' : 'net.ottomated.crewlinkkai.beta.local');
initializeDebugLogging();
if (isLiteApp) {
	autoUpdater.setFeedURL({
		provider: 'generic',
		url: 'https://github.com/kuretoshi/BetterCrewLink/releases/latest/download',
		channel: 'lite',
	});
}
const overlayTargetName = String(
	process.env.BETTERCREWLINK_TARGET_NAME ||
		args['target-name'] ||
		args.targetName ||
		args['target-window'] ||
		args.targetWindow ||
		'Among Us'
);
let overlayRequested = false;
let overlayTimer: ReturnType<typeof setTimeout> | undefined;
const allowMultiInstance =
	args['multi-instance'] === true ||
	args.multiInstance === true ||
	process.env.BETTERCREWLINK_ALLOW_MULTI_INSTANCE === '1' ||
	/multi[-_ ]?instance/i.test(process.execPath);
const voiceDebugEnabled =
	process.env.BETTERCREWLINK_DEBUG_OVERLAY === '1' ||
	args['debug-voice'] ||
	args.debugVoice ||
	/debug/i.test(process.execPath);
let latestAutoUpdaterState: AutoUpdaterState = { state: 'idle' };
let checkingForUpdates = false;
let acceptedUpdateInfo: UpdateInfo | null = null;
let updateInstallRequested = false;

declare global {
	var mainWindow: BrowserWindow | null;
	var overlay: BrowserWindow | null;
	var lobbyBrowser: BrowserWindow | null;
	var settingsWindow: BrowserWindow | null;
	var speechDictionaryWindow: BrowserWindow | null;
	var debugWindow: BrowserWindow | null;
	var playerHistoryWindow: BrowserWindow | null;
}

protocol.registerSchemesAsPrivileged([
	{ scheme: 'nos-cosmetic', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
	{
		scheme: 'snr-cosmetic',
		privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
	},
	{
		scheme: 'static',
		privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
	},
	{
		scheme: 'generate',
		privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
	},
	{
		scheme: 'app',
		privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
	},
]);

// global reference to mainWindow (necessary to prevent window from being garbage collected)
global.mainWindow = null;
global.overlay = null;
global.settingsWindow = null;
global.speechDictionaryWindow = null;
global.lobbyBrowser = null;
global.debugWindow = null;
global.playerHistoryWindow = null;
const store = new Store<ISettings>({ name: getVariantStoreName() });
let isQuitting = false;
app.commandLine.appendSwitch('disable-pinch');

if (isLiteApp || platform() === 'linux' || !store.get('hardware_acceleration', true)) {
	app.disableHardwareAcceleration();
}

if (platform() === 'linux') {
	app.commandLine.appendSwitch('disable-gpu-sandbox');
}

function closeAppWindows() {
	overlayRequested = false;
	clearTimeout(overlayTimer);
	try {
		overlayWindow.stop();
	} catch {
		/* empty */
	}

	const windows = [
		global.speechDictionaryWindow,
		global.playerHistoryWindow,
		global.debugWindow,
		global.settingsWindow,
		global.lobbyBrowser,
		global.overlay,
		global.mainWindow,
	];
	global.speechDictionaryWindow = null;
	global.playerHistoryWindow = null;
	global.debugWindow = null;
	global.settingsWindow = null;
	global.lobbyBrowser = null;
	global.overlay = null;
	global.mainWindow = null;

	for (const window of windows) {
		try {
			if (window && !window.isDestroyed()) {
				window.removeAllListeners('closed');
				window.destroy();
			}
		} catch {
			/* empty */
		}
	}
}

function sendAutoUpdaterState(state: AutoUpdaterState) {
	latestAutoUpdaterState = {
		...state,
		info:
			state.info ??
			(['downloading', 'downloaded'].includes(state.state) ? (acceptedUpdateInfo ?? undefined) : undefined),
	};
	for (const window of [global.mainWindow, global.settingsWindow]) {
		if (window && !window.isDestroyed())
			window.webContents.send(IpcRendererMessages.AUTO_UPDATER_STATE, latestAutoUpdaterState);
	}
}

function sendAutoUpdaterError(err: Error | unknown) {
	acceptedUpdateInfo = null;
	updateInstallRequested = false;
	sendAutoUpdaterState({ state: 'error', error: err instanceof Error ? err.message : String(err) });
}

function parseVersion(version: string): number[] {
	const normalized = version.replace(/^v/i, '').trim();
	const [main, prerelease = ''] = normalized.split('-', 2);
	const parts = main.split('.').map((part) => Number(part.replace(/\D/g, '')) || 0);
	while (parts.length < 3) {
		parts.push(0);
	}
	const numericPrerelease = prerelease.match(/\d+/);
	parts.push(numericPrerelease ? Number(numericPrerelease[0]) : 0);
	return parts;
}

function compareVersions(a: string, b: string): number {
	const aParts = parseVersion(a);
	const bParts = parseVersion(b);
	const length = Math.max(aParts.length, bParts.length);
	for (let i = 0; i < length; i++) {
		const diff = (aParts[i] || 0) - (bParts[i] || 0);
		if (diff !== 0) {
			return diff;
		}
	}
	return 0;
}

function isRemoteVersionNewer(info: UpdateInfo): boolean {
	return compareVersions(info.version, rawAppVersion) > 0;
}

async function checkForUpdates() {
	if (checkingForUpdates || updateInstallRequested) return;
	if (isDevelopment) {
		sendAutoUpdaterError(new Error('開発モードではアップデートを確認できません。配布版で確認してください。'));
		return;
	}
	if (process.platform === 'linux' && !process.env.APPIMAGE) {
		sendAutoUpdaterError(new Error('この配布形式では、新しいアーカイブを展開して更新してください。'));
		return;
	}
	checkingForUpdates = true;
	acceptedUpdateInfo = null;
	sendAutoUpdaterState({ state: 'checking' });
	try {
		const result = await autoUpdater.checkForUpdates();
		if (!result) sendAutoUpdaterError(new Error('アップデートを確認できませんでした。'));
	} catch (error) {
		sendAutoUpdaterError(error);
	} finally {
		checkingForUpdates = false;
	}
}

const preload = () => joinPath(import.meta.dirname, '../preload/index.mjs');
function loadView(window: BrowserWindow, view: string) {
	const query = new URLSearchParams({
		view,
		version: displayAppVersion,
		lite: isLiteApp ? '1' : '0',
		debugVoice: voiceDebugEnabled ? '1' : '0',
	});
	if (gamescopeOverlay && view === 'app') query.set('deckControls', '1');
	const base =
		isDevelopment && process.env.ELECTRON_RENDERER_URL ? process.env.ELECTRON_RENDERER_URL : 'app://bundle/index.html';
	void window.loadURL(base + '?' + query.toString());
}
function createMainWindow() {
	const mainWindowState = windowStateKeeper({});

	const window = new BrowserWindow({
		title: appDisplayName,
		width: 280,
		height: 390,
		minWidth: 280,
		minHeight: 390,
		x: mainWindowState.x,
		y: mainWindowState.y,
		resizable: true,
		frame: false,
		fullscreenable: false,
		maximizable: true,
		show: false,
		webPreferences: {
			// Voice-role heartbeats must stay at 50ms while the game has focus.
			backgroundThrottling: false,
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: false,
			preload: preload(),
		},
	});
	if (gamescopeOverlay) {
		startSteamDeckControls(window.webContents, () => ({
			pid: gameReader?.pid ?? 0,
			state: gameReader?.amongUs ? gameReader.lastState : undefined,
		}));
	}
	mainWindowState.manage(window);
	streamKit.attach(window.webContents);
	registerWindowLogging(window, 'main');
	window.once('ready-to-show', () => {
		if (steamDeckMode) return;
		if (args['center-window'] === true) {
			const area = screen.getPrimaryDisplay().workArea;
			const [width, height] = window.getSize();
			window.setPosition(
				area.x + Math.round((area.width - width) / 2),
				area.y + Math.round((area.height - height) / 2)
			);
		}
		window.show();
		window.focus();
	});

	if (devTools) {
		//Force devtools into detached mode otherwise they are unusable
		window.on('ready-to-show', () => {
			window.webContents.openDevTools({
				mode: 'detach',
			});
		});
	}

	loadView(window, 'app');
	//window.webContents.userAgent = `CrewLink/${crewlinkVersion} (${process.platform})`;
	window.webContents.userAgent = `${internalAppName}/${appVersion} (${process.platform})`;
	window.webContents.once('did-finish-load', () => {
		if (latestAutoUpdaterState.state !== 'unavailable') {
			sendAutoUpdaterState(latestAutoUpdaterState);
		}
	});

	window.on('close', () => {
		if (!isQuitting) {
			isQuitting = true;
			setImmediate(() => app.quit());
		}
	});

	window.on('closed', () => {
		closeAppWindows();
	});

	window.webContents.on('devtools-opened', () => {
		window.focus();
		setImmediate(() => {
			window.focus();
		});
	});
	console.log('Opened app version: ', appVersion);
	return window;
}

function createLobbyBrowser() {
	const window = new BrowserWindow({
		title: `${appDisplayName} Browser`,
		width: 900,
		height: 500,
		minWidth: 250,
		minHeight: 350,
		resizable: true,
		frame: false,
		fullscreenable: false,
		closable: true,
		maximizable: false,
		webPreferences: {
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: false,
			preload: preload(),
		},
	});

	window.on('closed', () => {
		global.lobbyBrowser = null;
	});
	registerWindowLogging(window, 'lobbies');
	// if (devTools) {
	// 	// Force devtools into detached mode otherwise they are unusable
	// 	window.webContents.openDevTools({
	// 		mode: 'detach',
	// 	});
	// }
	loadView(window, 'lobbies');
	window.webContents.userAgent = `${internalAppName}/${appVersion} (${process.platform})`;
	console.log('Opened app version: ', appVersion);
	return window;
}

function createSettingsWindow() {
	const settingsWindowState = windowStateKeeper({
		file: 'settings-window-state.json',
		defaultWidth: 750,
		defaultHeight: 630,
	});

	const window = new BrowserWindow({
		title: isLiteApp ? 'TanukiBCL Lite Settings' : 'TanukiBCL Settings',
		width: settingsWindowState.width,
		height: settingsWindowState.height,
		x: settingsWindowState.x,
		y: settingsWindowState.y,
		minWidth: 620,
		minHeight: 440,
		backgroundColor: '#25232a',
		resizable: true,
		frame: false,
		fullscreenable: false,
		closable: true,
		maximizable: true,
		show: false,
		webPreferences: {
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: false,
			preload: preload(),
		},
	});
	settingsWindowState.manage(window);
	streamKit.attach(window.webContents);

	if (devTools) {
		window.webContents.openDevTools({ mode: 'detach' });
	}

	window.once('ready-to-show', () => window.show());
	window.on('closed', () => {
		global.settingsWindow = null;
		notifySettingsWindowPresence();
	});

	loadView(window, 'settings');
	return window;
}

function createDebugWindow() {
	setVoiceDebugEnabled(true);
	setDebugLoggingEnabled(true);
	const debugWindowState = windowStateKeeper({
		file: 'debug-window-state.json',
		defaultWidth: 900,
		defaultHeight: 680,
	});

	const window = new BrowserWindow({
		title: isLiteApp ? 'TanukiBCL Lite Debug' : 'TanukiBCL Debug',
		width: debugWindowState.width,
		height: debugWindowState.height,
		x: debugWindowState.x,
		y: debugWindowState.y,
		minWidth: 620,
		minHeight: 440,
		backgroundColor: '#25232a',
		resizable: true,
		frame: false,
		fullscreenable: false,
		closable: true,
		maximizable: true,
		show: false,
		webPreferences: {
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: false,
			preload: preload(),
		},
	});
	debugWindowState.manage(window);
	registerWindowLogging(window, 'debug');

	window.once('ready-to-show', () => window.show());
	window.on('closed', () => {
		global.debugWindow = null;
		notifySettingsWindowPresence();
		setVoiceDebugEnabled(!!voiceDebugEnabled);
		setDebugLoggingEnabled(debugLoggingAtStartup || !!voiceDebugEnabled);
	});

	loadView(window, 'debug');
	return window;
}

function createPlayerHistoryWindow(): BrowserWindow {
	const window = new BrowserWindow({
		title: 'プレイヤー履歴・BAN管理',
		width: 900,
		height: 700,
		minWidth: 640,
		minHeight: 440,
		parent: global.debugWindow ?? undefined,
		backgroundColor: '#25232a',
		show: false,
		webPreferences: {
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: false,
			preload: preload(),
		},
	});
	registerWindowLogging(window, 'player-history');
	window.once('ready-to-show', () => window.show());
	window.on('closed', () => {
		global.playerHistoryWindow = null;
	});
	loadView(window, 'player-history');
	return window;
}

function createOverlay(gamescope = false) {
	const bounds = gamescope ? screen.getPrimaryDisplay().bounds : { width: 400, height: 300 };
	const overlay = new BrowserWindow({
		title: `${appDisplayName} Overlay`,
		...bounds,
		webPreferences: {
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: false,
			preload: preload(),
		},
		fullscreenable: true,
		skipTaskbar: true,
		frame: false,
		show: false,
		transparent: true,
		resizable: true,
		focusable: false,

		//	...overlayWindow.WINDOW_OPTS,
	});
	registerWindowLogging(overlay, 'overlay');
	streamKit.attach(overlay.webContents);

	if (devTools) {
		overlay.webContents.openDevTools({
			mode: 'detach',
		});
	}

	loadView(overlay, 'overlay');
	overlay.setIgnoreMouseEvents(true);
	if (gamescope) overlay.once('ready-to-show', () => watchGamescopeOverlay(overlay));
	else overlayWindow.attachTo(overlay, overlayTargetName);
	overlay.setBackgroundColor('#00000000');
	return overlay;
}

function showOverlayWithRetry(attempt = 0) {
	if (!overlayRequested || isQuitting) return;
	try {
		if (!global.overlay || global.overlay.isDestroyed()) {
			global.overlay = createOverlay();
		}
		overlayWindow.show();
	} catch (exception) {
		console.log('Overlay show failed:', exception);
		if (attempt < 8) {
			overlayTimer = setTimeout(() => showOverlayWithRetry(attempt + 1), 750);
			return;
		}
		hideOverlay();
	}
}

function hideOverlay() {
	clearTimeout(overlayTimer);
	overlayTimer = undefined;
	try {
		overlayWindow.hide();
	} catch (exception) {
		console.log('Overlay hide failed:', exception);
	}
	try {
		overlayWindow.stop();
	} catch (exception) {
		console.log('Overlay stop failed:', exception);
	}
	try {
		if (global.overlay && !global.overlay.isDestroyed()) global.overlay.destroy();
	} finally {
		global.overlay = null;
	}
}

function setOverlayEnabled(enable: boolean) {
	overlayRequested = enable;
	clearTimeout(overlayTimer);
	if (enable) {
		overlayTimer = setTimeout(() => showOverlayWithRetry(), 1000);
	} else {
		hideOverlay();
	}
}

const gotTheLock = allowMultiInstance || app.requestSingleInstanceLock();
if (!gotTheLock) {
	app.quit();
} else {
	if (isLiteApp) {
		autoUpdater.channel = 'lite';
	}
	autoUpdater.autoDownload = false;
	autoUpdater.autoInstallOnAppQuit = false;
	autoUpdater.allowDowngrade = false;
	autoUpdater.allowPrerelease = true;
	autoUpdater.on('update-available', (info: UpdateInfo) => {
		if (!isRemoteVersionNewer(info)) {
			acceptedUpdateInfo = null;
			sendAutoUpdaterState({
				state: 'unavailable',
			});
			return;
		}
		acceptedUpdateInfo = info;
		updateInstallRequested = false;
		sendAutoUpdaterState({
			state: 'available',
			info: info,
		});
	});
	autoUpdater.on('update-not-available', () => {
		acceptedUpdateInfo = null;
		updateInstallRequested = false;
		sendAutoUpdaterState({
			state: 'unavailable',
		});
	});
	autoUpdater.on('error', (err: Error) => {
		sendAutoUpdaterError(err);
	});
	autoUpdater.on('download-progress', (progress: ProgressInfo) => {
		sendAutoUpdaterState({
			state: 'downloading',
			progress,
		});
	});
	autoUpdater.on('update-downloaded', () => {
		if (!acceptedUpdateInfo || !isRemoteVersionNewer(acceptedUpdateInfo)) {
			sendAutoUpdaterState({
				state: 'unavailable',
			});
			return;
		}
		sendAutoUpdaterState({
			state: 'downloaded',
		});
		if (updateInstallRequested) {
			autoUpdater.quitAndInstall();
		}
	});

	app.on('before-quit', () => {
		isQuitting = true;
		closeAppWindows();
	});

	// quit application when all windows are closed
	app.on('window-all-closed', () => {
		// on macOS it is common for applications to stay open until the user explicitly quits
		closeAppWindows();
		app.quit();
	});

	app.on('activate', () => {
		console.log('ACTIVATE???');
		// on macOS it is common to re-create a window even after all windows have been closed
		if (global.mainWindow === null) {
			global.mainWindow = createMainWindow();
			if (isDevelopment && !global.debugWindow && (voiceDebugEnabled || isDebugLoggingEnabled()))
				global.debugWindow = createDebugWindow();
			notifySettingsWindowPresence();
		}

		session.fromPartition('default').setPermissionRequestHandler((webContents, permission, callback) => {
			const allowedPermissions = ['audioCapture']; // Full list here: https://developer.chrome.com/extensions/declare_permissions#manifest
			console.log('permission requested ', permission);
			if (allowedPermissions.includes(permission)) {
				callback(true); // Approve permission request
			} else {
				console.error(
					`The application tried to request permission for '${permission}'. This permission was not whitelisted and has been blocked.`
				);

				callback(false); // Deny
			}
		});
	});

	// create main BrowserWindow when electron is ready
	app.whenReady().then(async () => {
		if (steamDeckCommand && (!steamDeckCommand[0] || steamDeckCommand[0] === '%command%')) {
			dialog.showErrorBox(appDisplayName, 'Steam の起動オプションを「--steam-deck -- %command%」で終えてください。');
			app.quit();
			return;
		}
		protocol.handle('nos-cosmetic', async (request) => {
			if (isLiteApp) return new Response(null, { status: 404 });
			const url = new URL(request.url);
			if (gameReader.loadedMod.id !== 'NoS' || url.host !== 'image') return new Response(null, { status: 404 });
			gameReader.nosContents.update(joinPath(gameReader.gamePath, '..'));
			const image = await gameReader.nosContents.image(url.pathname.slice(1), url.searchParams.get('color') ?? '');
			return image
				? new Response(new Uint8Array(image), { headers: { 'Content-Type': 'image/png' } })
				: new Response(null, { status: 404 });
		});
		protocol.handle('snr-cosmetic', async (request) => {
			if (isLiteApp || gameReader.loadedMod.id !== 'SUPER_NEW_ROLES') return new Response(null, { status: 404 });
			const url = new URL(request.url);
			const part = url.host as SnrCosmeticPart;
			if (!['hat-front', 'hat-back', 'visor', 'skin'].includes(part)) return new Response(null, { status: 404 });
			const productId = decodeURIComponent(url.pathname.slice(1));
			let filePath = findSnrCosmeticFile(gameReader.gamePath, productId, part);
			let adaptive = url.searchParams.get('adaptive') === '1';
			let scale: boolean | undefined;
			if (!filePath) {
				const asset = await findSnrBundledCosmetic(
					gameReader.gamePath,
					productId,
					part,
					joinPath(app.getPath('userData'), 'snr-cosmetics-cache')
				);
				filePath = asset?.file;
				adaptive = asset?.adaptive ?? adaptive;
				scale = asset?.scale;
			}
			if (!filePath) return new Response(null, { status: 404 });
			if (adaptive) {
				const generatedPath = await GenerateHat(
					new URL(pathToFileURL(filePath).toString()),
					gameReader.playercolors,
					Number(url.searchParams.get('color'))
				);
				if (!generatedPath) return new Response(null, { status: 500 });
				filePath = generatedPath;
			}
			const response = await net.fetch(pathToFileURL(filePath).toString());
			const headers = new Headers(response.headers);
			if (scale !== undefined) headers.set('X-Tanuki-Snr-Scale', scale ? '1' : '0');
			return new Response(response.body, { status: response.status, headers });
		});

		protocol.handle('static', (request) => {
			const url = new URL(request.url);
			const filePath = app.getPath('userData') + '/static/' + decodeURIComponent(url.host + url.pathname);
			return net.fetch(pathToFileURL(filePath).toString());
		});

		protocol.handle('generate', async (request) => {
			const requestUrl = new URL(request.url);
			const imagePath = new URL(requestUrl.searchParams.get('url')!);
			const filePath = await GenerateHat(
				imagePath,
				gameReader.playercolors,
				Number(requestUrl.searchParams.get('color'))
			);
			return net.fetch(pathToFileURL(filePath).toString());
		});

		protocol.handle('app', (request) => {
			const { pathname } = new URL(request.url);
			const filePath = joinPath(import.meta.dirname, '../renderer', decodeURIComponent(pathname));
			return net.fetch(pathToFileURL(filePath).toString());
		});

		initializeIpcListeners();
		initializeIpcHandlers();
		const nosVoiceRoleSender = registerNosVoiceRoleBridge(
			ipcMain,
			() => ({ pid: gameReader?.pid ?? 0, state: gameReader?.amongUs ? gameReader.lastState : undefined }),
			(senderId) => global.mainWindow?.webContents.id === senderId,
			onGameStateChanged
		);
		app.once('will-quit', () => {
			nosVoiceRoleSender?.close();
			nosAddonLink.close();
		});
		registerLocalSpeechIpc(
			(id) =>
				global.mainWindow?.webContents.id === id ||
				global.settingsWindow?.webContents.id === id ||
				global.speechDictionaryWindow?.webContents.id === id,
			() => ({ pid: gameReader?.pid ?? 0, state: gameReader?.amongUs ? gameReader.lastState : undefined })
		);
		initSettingsIpc();
		const obsCaptions = registerObsCaptions(ipcMain, (id) => global.mainWindow?.webContents.id === id);
		global.mainWindow = createMainWindow();
		global.mainWindow.webContents.on('did-start-loading', obsCaptions.stop);
		global.mainWindow.webContents.on('render-process-gone', obsCaptions.stop);
		app.once('will-quit', obsCaptions.close);

		if (steamDeckCommand) {
			let game: ReturnType<typeof launchSteamDeckGame>;
			try {
				game = launchSteamDeckGame(steamDeckCommand);
			} catch (error) {
				console.error('Steam command failed:', error);
				dialog.showErrorBox(appDisplayName, String(error));
				app.quit();
				return;
			}
			game.once('error', (error) => {
				console.error('Steam command failed:', error);
				dialog.showErrorBox(appDisplayName, error.message);
				app.quit();
			});
			game.once('exit', (code, signal) => {
				if (code !== 0) console.warn('Steam command exited:', code, signal);
				app.quit();
			});
			app.once('will-quit', () => {
				if (game.pid && game.exitCode === null && game.signalCode === null) game.kill();
			});
			return;
		}
		if (isDevelopment && (voiceDebugEnabled || isDebugLoggingEnabled())) global.debugWindow = createDebugWindow();
		notifySettingsWindowPresence();

		if (isDevelopment && !isLiteApp) {
			const { installExtension, REACT_DEVELOPER_TOOLS } = await import('electron-devtools-installer');
			installExtension(REACT_DEVELOPER_TOOLS)
				.then((name) => console.log(`Added Extension:  ${name}`))
				.catch((err: string) => console.log('An error occurred: ', err));
		}
	});

	app.on('second-instance', () => {
		if (steamDeckMode) return;
		// Someone tried to run a second instance, we should focus our window.
		if (global.mainWindow) {
			if (global.mainWindow.isMinimized()) global.mainWindow.restore();
			global.mainWindow.focus();
		}
	});

	ipcMain.handle('updater:get-state', () => latestAutoUpdaterState);
	ipcMain.on('updater:check', () => {
		void checkForUpdates();
	});
	ipcMain.on('update-app', () => {
		if (
			checkingForUpdates ||
			updateInstallRequested ||
			!['available', 'downloaded'].includes(latestAutoUpdaterState.state)
		)
			return;
		if (!acceptedUpdateInfo || !isRemoteVersionNewer(acceptedUpdateInfo)) {
			sendAutoUpdaterState({
				state: 'unavailable',
			});
			return;
		}
		updateInstallRequested = true;
		if (latestAutoUpdaterState.state === 'downloaded') {
			autoUpdater.quitAndInstall();
			return;
		}
		sendAutoUpdaterState({ state: 'downloading' });
		autoUpdater.downloadUpdate().catch(sendAutoUpdaterError);
	});

	ipcMain.handle('debug:get-logs', (event) => {
		if (event.sender !== global.debugWindow?.webContents) return '';
		return readDebugLog();
	});
	let savingDebugLog = false;
	ipcMain.handle('debug:save-log', async (event) => {
		const window = global.debugWindow;
		if (!window || event.sender !== window.webContents || savingDebugLog) return { status: 'cancelled' };
		savingDebugLog = true;
		try {
			const { canceled, filePath } = await dialog.showSaveDialog(window, {
				title: 'デバッグログを保存',
				defaultPath: joinPath(
					app.getPath('documents'),
					`TanukiBCL-debug-${new Date().toISOString().replace(/[:.]/g, '-')}.log`
				),
				filters: [{ name: 'ログファイル', extensions: ['log'] }],
			});
			if (canceled || !filePath) return { status: 'cancelled' };
			await copyFile(getLogFilePaths()[0], filePath);
			return { status: 'saved' };
		} catch {
			return { status: 'error' };
		} finally {
			savingDebugLog = false;
		}
	});
	let nextDebugAttempt = 0;
	ipcMain.handle(
		'player-bans:check',
		async (event, playerUid: unknown, playerName: unknown, friendCode: unknown, observedPlayers: unknown) => {
			if (event.sender !== global.mainWindow?.webContents) return 'unavailable';
			return checkPlayerBan(playerUid, playerName, friendCode, observedPlayers, net.fetch);
		}
	);
	ipcMain.handle('debug:player-bans', async (event, payload: unknown) => {
		if (event.sender !== global.debugWindow?.webContents && event.sender !== global.playerHistoryWindow?.webContents)
			return { error: 'デバッグ画面から操作してください。' };
		return managePlayerBans(payload, net.fetch);
	});
	ipcMain.handle('OPEN_PLAYER_HISTORY', (event) => {
		if (event.sender !== global.debugWindow?.webContents) return;
		if (!global.playerHistoryWindow) global.playerHistoryWindow = createPlayerHistoryWindow();
		else {
			if (global.playerHistoryWindow.isMinimized()) global.playerHistoryWindow.restore();
			global.playerHistoryWindow.show();
			global.playerHistoryWindow.focus();
		}
	});
	let debugAttemptPending = false;
	ipcMain.handle('OPEN_DEBUG', async (event, password: unknown) => {
		if (event.sender !== global.settingsWindow?.webContents || Date.now() < nextDebugAttempt || debugAttemptPending)
			return 'denied';
		nextDebugAttempt = Date.now() + 1000;
		debugAttemptPending = true;
		let result: 'authorized' | 'denied' | 'unavailable';
		try {
			const endpoint = process.env.TANUKI_DEBUG_AUTH_URL;
			result = endpoint
				? await verifyRemoteDebugPassword(password, endpoint, net.fetch)
				: verifyDebugPassword(password)
					? 'authorized'
					: 'denied';
		} finally {
			debugAttemptPending = false;
		}
		if (result !== 'authorized') return result;
		if (event.sender.isDestroyed() || event.sender !== global.settingsWindow?.webContents) return 'denied';
		if (!global.debugWindow) {
			global.debugWindow = createDebugWindow();
			notifySettingsWindowPresence();
		} else {
			if (global.debugWindow.isMinimized()) global.debugWindow.restore();
			global.debugWindow.show();
			global.debugWindow.focus();
		}
		return 'authorized';
	});
	ipcMain.handle('OPEN_SPEECH_DICTIONARY', (event) => {
		if (![global.mainWindow, global.settingsWindow].some((window) => window?.webContents === event.sender))
			return false;
		if (!global.speechDictionaryWindow || global.speechDictionaryWindow.isDestroyed()) {
			global.speechDictionaryWindow = createSpeechDictionaryWindow(preload(), loadView, () => {
				global.speechDictionaryWindow = null;
				notifySettingsWindowPresence();
			});
			notifySettingsWindowPresence();
		} else {
			if (global.speechDictionaryWindow.isMinimized()) global.speechDictionaryWindow.restore();
			global.speechDictionaryWindow.show();
			global.speechDictionaryWindow.focus();
		}
		return true;
	});
	ipcMain.on(IpcHandlerMessages.OPEN_SETTINGS, () => {
		if (!global.settingsWindow) {
			global.settingsWindow = createSettingsWindow();
			notifySettingsWindowPresence();
		} else {
			if (global.settingsWindow.isMinimized()) global.settingsWindow.restore();
			global.settingsWindow.show();
			global.settingsWindow.focus();
		}
	});

	ipcMain.on(IpcHandlerMessages.OPEN_LOBBYBROWSER, () => {
		if (isLiteApp) {
			return;
		}
		if (!global.lobbyBrowser) {
			global.lobbyBrowser = createLobbyBrowser();
		} else {
			global.lobbyBrowser.show();
			global.lobbyBrowser.moveTop();
		}
	});

	ipcMain.on('enableOverlay', (_event, enable: boolean) => {
		if (gamescopeOverlay) {
			if (enable) global.overlay ??= createOverlay(true);
			else hideOverlay();
		} else if (!steamDeckMode) setOverlayEnabled(enable);
	});

	ipcMain.on('setAlwaysOnTop', (_event, enable: boolean) => {
		if (steamDeckMode) return;
		// Windows' default floating level moves the window behind the taskbar and other topmost game windows.
		global.mainWindow?.setAlwaysOnTop(enable, process.platform === 'win32' ? 'screen-saver' : 'floating');
	});
}
