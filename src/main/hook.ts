import { app, ipcMain } from 'electron';
import GameReader from './GameReader';
import { GameState, type AmongUsState } from '../common/AmongUsState';
import { isSnrJackalTeam } from '../common/SnrRole';
import keyboardWatcherModule from 'node-keyboard-watcher';
const { keyboardWatcher } = keyboardWatcherModule;
import Store from 'electron-store';
import { ISettings } from '../common/ISettings';
import { getVariantStoreName } from '../common/appVariant';
import { IpcHandlerMessages, IpcMessages, IpcRendererMessages, IpcSyncMessages } from '../common/ipc-messages';
import { getSteamDeckCommand } from './steamDeck';

const store = new Store<ISettings>({ name: getVariantStoreName() });
const steamDeckMode = getSteamDeckCommand() !== undefined;

let readingGame = false;
export let gameReader: GameReader;
const gameStateListeners = new Set<(state: AmongUsState | undefined) => void>();
export function onGameStateChanged(listener: (state: AmongUsState | undefined) => void): () => void {
	gameStateListeners.add(listener);
	return () => {
		gameStateListeners.delete(listener);
	};
}

let pushToTalkShortcut: K | undefined;
let deafenShortcut: K | undefined;
let muteShortcut: K | undefined;
let impostorRadioShortcut: K | undefined;
let jackalRadioShortcut: K | undefined;

function sendToRenderer(sender: Electron.WebContents, message: IpcRendererMessages, ...args: unknown[]): void {
	if (sender.isDestroyed()) {
		return;
	}

	try {
		sender.send(message, ...args);
	} catch (error) {
		console.error('Failed to send renderer IPC:', message, error);
	}
}

function resetKeyHooks(): void {
	pushToTalkShortcut = store.get('pushToTalkShortcut', 'V') as K;
	deafenShortcut = store.get('deafenShortcut', 'RControl') as K;
	muteShortcut = store.get('muteShortcut', 'RAlt') as K;
	impostorRadioShortcut = store.get('impostorRadioShortcut', 'F') as K;
	jackalRadioShortcut = store.get('jackalRadioShortcut', 'G') as K;
	keyboardWatcher.clearKeyHooks();
	addKeyHandler(pushToTalkShortcut);
	addKeyHandler(deafenShortcut);
	addKeyHandler(muteShortcut);
	addKeyHandler(impostorRadioShortcut);
	addKeyHandler(jackalRadioShortcut);
}

ipcMain.on(IpcHandlerMessages.RESET_KEYHOOKS, () => {
	try {
		resetKeyHooks();
	} catch (error) {
		console.error('Failed to reset keyboard hooks:', error);
	}
});

ipcMain.on(IpcHandlerMessages.JOIN_LOBBY, (event, lobbycode, server) => {
	const tryjoin = gameReader?.joinGame(lobbycode, server);
	console.log('JOIN LOBBY:', lobbycode, tryjoin);

	if (!tryjoin) {
		event.reply(IpcHandlerMessages.JOIN_LOBBY_ERROR, lobbycode, server);
	}
});

ipcMain.on(IpcSyncMessages.GET_INITIAL_STATE, (event) => {
	if (!readingGame) {
		console.error('Recieved GET_INITIAL_STATE message before the START_HOOK message was received');
		event.returnValue = null;
		return;
	}
	event.returnValue = gameReader.lastState;
});

ipcMain.handle(IpcSyncMessages.GET_INITIAL_STATE, () => (readingGame ? gameReader.lastState : null));

ipcMain.handle(IpcMessages.REQUEST_MOD, () => {
	return gameReader?.loadedMod.id ?? 'NONE';
});

ipcMain.handle(IpcMessages.REQUEST_GAME_INFO, () => {
	if (!readingGame) return null;
	return gameReader.getGameInfo();
});

ipcMain.handle(IpcHandlerMessages.START_HOOK, async (event) => {
	if (!readingGame) {
		readingGame = true;
		const held = new Set<number>();
		const radioKeys = new Map<number, IpcRendererMessages>();
		const pendingRadioKeys = new Map<number, number>();
		let radioPendingSent = false;
		const syncRadioPending = (): void => {
			const pending = pendingRadioKeys.size > 0 && radioKeys.size === 0;
			if (pending === radioPendingSent) return;
			radioPendingSent = pending;
			sendToRenderer(event.sender, IpcRendererMessages.RADIO_PENDING, pending);
		};
		const availableRadio = (kind: number): boolean => {
			const state = gameReader?.lastState;
			const player = state?.players?.find((value) => value.clientId === state.clientId);
			if (!player || player.isDead || (state.gameState !== GameState.TASKS && state.gameState !== GameState.DISCUSSION))
				return false;
			return state.mod === 'NoS'
				? (state.nosRadios?.some((radio) => radio.kind === kind) ?? false)
				: kind === 0 && (player.isImpostor || (state.mod === 'SUPER_NEW_ROLES' && isSnrJackalTeam(player.snrRole)));
		};
		const queuePendingRadio = (kind: number, keyId: number): void => {
			const state = gameReader.lastState;
			const player = state.players?.find((value) => value.clientId === state.clientId);
			if (
				state.mod === 'NoS' &&
				(state.gameState === GameState.TASKS || state.gameState === GameState.DISCUSSION) &&
				player &&
				!player.isDead
			) {
				pendingRadioKeys.set(keyId, kind);
				held.delete(keyId);
				syncRadioPending();
			}
		};
		gameReader = new GameReader((message: IpcRendererMessages, ...args: unknown[]) =>
			sendToRenderer(event.sender, message, ...args)
		);

		try {
			resetKeyHooks();

			keyboardWatcher.on('keydown', (keyId: number) => {
				try {
					if (held.has(keyId) || pendingRadioKeys.has(keyId)) return;
					if (keyCodeMatches(pushToTalkShortcut!, keyId)) held.add(keyId);
					const kind =
						keyCodeMatches(jackalRadioShortcut!, keyId) && gameReader.lastState.mod === 'NoS'
							? 1
							: keyCodeMatches(impostorRadioShortcut!, keyId)
								? 0
								: undefined;
					if (kind !== undefined && availableRadio(kind)) {
						const message = kind === 0 ? IpcRendererMessages.IMPOSTOR_RADIO : IpcRendererMessages.JACKAL_RADIO;
						held.add(keyId);
						radioKeys.set(keyId, message);
						sendToRenderer(event.sender, message, true);
					} else if (kind !== undefined) {
						queuePendingRadio(kind, keyId);
					}
					if (held.size) sendToRenderer(event.sender, IpcRendererMessages.PUSH_TO_TALK, true);
				} catch (error) {
					console.error('Keyboard keydown handler failed:', error);
				}
			});
			keyboardWatcher.on('keyup', (keyId: number) => {
				try {
					held.delete(keyId);
					pendingRadioKeys.delete(keyId);
					if (keyCodeMatches(deafenShortcut!, keyId)) sendToRenderer(event.sender, IpcRendererMessages.TOGGLE_DEAFEN);
					if (keyCodeMatches(muteShortcut!, keyId)) sendToRenderer(event.sender, IpcRendererMessages.TOGGLE_MUTE);
					const message = radioKeys.get(keyId);
					if (message) {
						radioKeys.delete(keyId);
						syncRadioPending();
						sendToRenderer(event.sender, message, false);
					}
					syncRadioPending();
					if (!held.size) sendToRenderer(event.sender, IpcRendererMessages.PUSH_TO_TALK, false);
				} catch (error) {
					console.error('Keyboard keyup handler failed:', error);
				}
			});

			if (!steamDeckMode) keyboardWatcher.start();
		} catch (error) {
			console.error('Keyboard watcher failed to start:', error);
		}

		const reconcileActiveRadios = (): void => {
			for (const [keyId, message] of radioKeys) {
				const state = gameReader.lastState;
				if (state.mod !== 'NoS') continue;
				const kind = message === IpcRendererMessages.JACKAL_RADIO ? 1 : 0;
				if (availableRadio(kind)) continue;
				radioKeys.delete(keyId);
				held.delete(keyId);
				const player = state.players?.find((value) => value.clientId === state.clientId);
				if (
					player &&
					!player.isDead &&
					(state.gameState === GameState.TASKS || state.gameState === GameState.DISCUSSION)
				)
					pendingRadioKeys.set(keyId, kind);
				syncRadioPending();
				sendToRenderer(event.sender, message, false);
				if (!held.size) sendToRenderer(event.sender, IpcRendererMessages.PUSH_TO_TALK, false);
			}
		};

		// Read game memory
		let previousError = '';
		const frame = async () => {
			let err: string | null = null;
			try {
				err = await gameReader.loop();
				for (const listener of gameStateListeners) listener(gameReader.amongUs ? gameReader.lastState : undefined);
				if (!err) reconcileActiveRadios();
				for (const [keyId, kind] of pendingRadioKeys) {
					const state = gameReader.lastState;
					const player = state.players?.find((value) => value.clientId === state.clientId);
					if (
						state.mod !== 'NoS' ||
						(state.gameState !== GameState.TASKS && state.gameState !== GameState.DISCUSSION) ||
						!player ||
						player.isDead
					) {
						pendingRadioKeys.delete(keyId);
						syncRadioPending();
						continue;
					}
					if (err) continue;
					if (!availableRadio(kind)) continue;
					pendingRadioKeys.delete(keyId);
					held.add(keyId);
					const message = kind === 0 ? IpcRendererMessages.IMPOSTOR_RADIO : IpcRendererMessages.JACKAL_RADIO;
					radioKeys.set(keyId, message);
					sendToRenderer(event.sender, message, true);
					syncRadioPending();
					sendToRenderer(event.sender, IpcRendererMessages.PUSH_TO_TALK, true);
				}
			} catch (error) {
				err = error instanceof Error ? error.message : String(error);
			}
			if (err) {
				// readingGame = false;
				if (steamDeckMode && err !== previousError) console.warn('Steam Deck game reader:', err);
				previousError = err;
				sendToRenderer(event.sender, IpcRendererMessages.ERROR, err);
				setTimeout(frame, 7500);
			} else {
				if (previousError) {
					sendToRenderer(event.sender, IpcRendererMessages.ERROR, '');
					previousError = '';
				}

				setTimeout(frame, 1000 / 5);
			}
		};
		await frame();
	} else if (gameReader) {
		gameReader.requestReconnect();
	}
});

type WindowTarget = 'main' | 'lobbies' | 'settings' | 'debug';

function targetWindow(target: WindowTarget = 'main') {
	switch (target) {
		case 'lobbies':
			return global.lobbyBrowser;
		case 'debug':
			return global.debugWindow;
		case 'settings':
			return global.settingsWindow;
		default:
			return global.mainWindow;
	}
}

ipcMain.on('reload', async (_, target: WindowTarget) => {
	const window = targetWindow(target);
	if (!window || window.isDestroyed()) return;
	// Explicit navigation also reloads views served by the packaged app:// protocol.
	try {
		await window.loadURL(window.webContents.getURL());
	} catch (error) {
		console.error('Failed to reload window:', error);
	}
});

ipcMain.on('minimize', async (_, target: WindowTarget) => {
	targetWindow(target)?.minimize();
});

ipcMain.handle('getlocale', () => {
	return app.getLocale();
});

ipcMain.on('relaunch', async () => {
	app.relaunch();
	app.exit();
});

const keycodeMap = {
	Space: 0x20,
	Backspace: 0x08,
	Delete: 0x2e,
	Enter: 0x0d,
	Up: 0x26,
	Down: 0x28,
	Left: 0x24,
	Right: 0x27,
	Home: 0x24,
	End: 0x23,
	PageUp: 0x21,
	PageDown: 0x22,
	Escape: 0x1b,
	Control: 0x11,
	LShift: 0xa0,
	RShift: 0xa1,
	RAlt: 0xa5,
	LAlt: 0xa4,
	RControl: 0xa3,
	LControl: 0xa2,
	Shift: 0x10,
	Alt: 0x12,
	F1: 0x70,
	F2: 0x71,
	F3: 0x72,
	F4: 0x73,
	F5: 0x74,
	F6: 0x75,
	F7: 0x76,
	F8: 0x77,
	F9: 0x78,
	F10: 0x79,
	F11: 0x7a,
	F12: 0x7b,
	MouseButton4: 0x05,
	MouseButton5: 0x06,
	Numpad0: 0x60,
	Numpad1: 0x61,
	Numpad2: 0x62,
	Numpad3: 0x63,
	Numpad4: 0x64,
	Numpad5: 0x65,
	Numpad6: 0x66,
	Numpad7: 0x67,
	Numpad8: 0x68,
	Numpad9: 0x69,
	Disabled: -1,
};
type K = keyof typeof keycodeMap;

function keyCodeMatches(key: K, keyId: number): boolean {
	if (keycodeMap[key]) return keycodeMap[key] === keyId;
	else if (key && key.length === 1) return key.charCodeAt(0) === keyId;
	else {
		console.error('Invalid key', key);
		return false;
	}
}

function addKeyHandler(key: K) {
	if (keycodeMap[key] && keycodeMap[key] !== -1) {
		keyboardWatcher.addKeyHook(keycodeMap[key]);
	} else if (key && key.length === 1) {
		keyboardWatcher.addKeyHook(key.charCodeAt(0));
	}
}
