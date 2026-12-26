import { ILobbySettings } from '../../common/ISettings';
import { IpcMessages, IpcSettingsMessages } from '../../common/ipc-messages';
import { ipcRenderer } from '../lib/electron-bridge';
import { voiceController } from '../voice/useVoiceController';
import { voiceStoneRecognition } from '../voice/voiceStoneRecognition';
import { gameStore } from './gameStore';

let started = false;
let windowsOpen = false;
let unsubscribeGameStore: (() => void) | undefined;
let unsubscribeVoice: (() => void) | undefined;
let unsubscribeStone: (() => void) | undefined;
let lastSentGameState: unknown;
let lastSentPlayerColors: unknown;
let lastSentActiveLobbySettings: ILobbySettings | null | undefined;
let lastSentHostId: number | undefined;
let lastSentTohLobby: boolean | undefined;
let lastSentTohRole: unknown;
let lastSentTohNames: unknown;
let lastSentTohCatalog: unknown;
let lastSentDebugVoice: Record<string, unknown> | undefined;

function sendGameState(): void {
	const { gameState } = gameStore.getSnapshot();
	lastSentGameState = gameState;
	const voice = voiceController.getSnapshot();
	lastSentTohLobby = voice.toh4eLobby;
	lastSentTohRole = voice.tohRole;
	lastSentTohNames = voice.tohGameStartNames;
	lastSentTohCatalog = voice.tohRoleCatalog;
	ipcRenderer.send(
		IpcMessages.SEND_TO_SETTINGS,
		IpcSettingsMessages.NOTIFY_GAME_STATE_CHANGED,
		voiceController.getEffectiveGameState(gameState)
	);
}

function sendPlayerColors(): void {
	const { playerColors } = gameStore.getSnapshot();
	lastSentPlayerColors = playerColors;
	ipcRenderer.send(IpcMessages.SEND_TO_SETTINGS, IpcSettingsMessages.NOTIFY_PLAYER_COLORS_CHANGED, playerColors);
}

function sendActiveLobbySettings(): void {
	const { activeLobbySettings } = voiceController.getSnapshot();
	lastSentActiveLobbySettings = activeLobbySettings;
	ipcRenderer.send(
		IpcMessages.SEND_TO_SETTINGS,
		IpcSettingsMessages.NOTIFY_ACTIVE_LOBBY_SETTINGS_CHANGED,
		activeLobbySettings
	);
}

function sendHostId(): void {
	const { hostId } = voiceController.getSnapshot();
	lastSentHostId = hostId;
	ipcRenderer.send(IpcMessages.SEND_TO_SETTINGS, IpcSettingsMessages.NOTIFY_HOST_ID_CHANGED, hostId);
}

function sendDebugVoice(force = false): void {
	const voice = voiceController.getSnapshot();
	const debugVoice = {
		connected: voice.connected,
		error: voice.error,
		muted: voice.muted,
		deafened: voice.deafened,
		talking: voice.talking,
		otherTalking: voice.otherTalking,
		playerSocketIds: voice.playerSocketIds,
		audioConnected: voice.audioConnected,
		impostorRadioClientId: voice.impostorRadioClientId,
		impostorRadioClientIds: voice.impostorRadioClientIds,
		nosRadiosByPlayer: voice.nosRadiosByPlayer,
		toh4eLobby: voice.toh4eLobby,
		tohRole: voice.tohRole,
	};
	const previous = lastSentDebugVoice;
	if (!force && previous && Object.entries(debugVoice).every(([key, value]) => value === previous[key])) return;
	lastSentDebugVoice = debugVoice;
	ipcRenderer.send(IpcMessages.SEND_TO_SETTINGS, IpcSettingsMessages.NOTIFY_DEBUG_VOICE_CHANGED, debugVoice);
}
function sendStoneRecognition(): void {
	ipcRenderer.send(IpcMessages.DEBUG_STONE_RECOGNITION, voiceStoneRecognition.getSnapshot());
}

function sendAll(): void {
	if (!started) return;
	if (unsubscribeStone) sendStoneRecognition();
	sendDebugVoice(true);
	sendGameState();
	sendPlayerColors();
	sendActiveLobbySettings();
	sendHostId();
}

function onGameStoreChanged(): void {
	const { gameState, playerColors } = gameStore.getSnapshot();
	if (gameState !== lastSentGameState) sendGameState();
	if (playerColors !== lastSentPlayerColors) sendPlayerColors();
}

function onVoiceChanged(): void {
	sendDebugVoice();
	const { activeLobbySettings, hostId } = voiceController.getSnapshot();
	const { toh4eLobby, tohRole, tohGameStartNames, tohRoleCatalog } = voiceController.getSnapshot();
	if (
		toh4eLobby !== lastSentTohLobby ||
		tohRole !== lastSentTohRole ||
		tohGameStartNames !== lastSentTohNames ||
		tohRoleCatalog !== lastSentTohCatalog
	)
		sendGameState();
	if (activeLobbySettings !== lastSentActiveLobbySettings) sendActiveLobbySettings();
	if (hostId !== lastSentHostId) sendHostId();
}

function onWindowPresence(_: unknown, present: unknown, debugPresent?: unknown): void {
	if (!started) return;
	if (debugPresent === true) {
		unsubscribeStone ??= voiceStoneRecognition.subscribe(sendStoneRecognition);
	} else {
		unsubscribeStone?.();
		unsubscribeStone = undefined;
	}
	if (windowsOpen === (present === true)) return;
	windowsOpen = present === true;
	if (windowsOpen) {
		unsubscribeGameStore = gameStore.subscribe(onGameStoreChanged);
		unsubscribeVoice = voiceController.subscribe(onVoiceChanged);
		sendAll();
	} else {
		lastSentDebugVoice = undefined;
		unsubscribeGameStore?.();
		unsubscribeGameStore = undefined;
		unsubscribeVoice?.();
		unsubscribeVoice = undefined;
	}
}

export function startSettingsWindowBridge(): void {
	if (started) return;
	started = true;

	ipcRenderer.on(IpcSettingsMessages.NOTIFY_WINDOW_PRESENCE, onWindowPresence);
	ipcRenderer.on(IpcSettingsMessages.REQUEST_INITVALUES, sendAll);
	// Replies and window changes use the same ordered event channel.
	ipcRenderer.send(IpcMessages.REQUEST_SETTINGS_WINDOW_PRESENCE);
}

export function stopSettingsWindowBridge(): void {
	if (!started) return;
	onWindowPresence(undefined, false);
	started = false;
	ipcRenderer.off(IpcSettingsMessages.NOTIFY_WINDOW_PRESENCE, onWindowPresence);
	ipcRenderer.off(IpcSettingsMessages.REQUEST_INITVALUES, sendAll);
}
