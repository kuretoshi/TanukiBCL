import { AmongUsState, GameState } from '../../common/AmongUsState';
import { CameraLocation, MapType } from '../../common/AmongusMap';
import {
	IpcHandlerMessages,
	IpcOverlayMessages,
	IpcRendererMessages,
	IpcSyncMessages,
} from '../../common/ipc-messages';
import { DEFAULT_PLAYERCOLORS } from '../../common/playerColors';
import { ipcRenderer } from '../lib/electron-bridge';

export interface GameStoreSnapshot {
	gameState: AmongUsState;
	gameOpen: boolean;
	playerColors: string[][];
	error: string;
}

const listeners = new Set<() => void>();

let snapshot: GameStoreSnapshot = {
	gameState: {
		gameState: GameState.MENU,
		oldGameState: GameState.UNKNOWN,
		lobbyCodeInt: -1,
		lobbyCode: 'MENU',
		players: [],
		isHost: false,
		clientId: 0,
		hostId: 0,
		comsSabotaged: false,
		mixupSabotaged: false,
		camouflaged: false,
		currentCamera: CameraLocation.NONE,
		map: MapType.UNKNOWN,
		lightRadius: 0,
		lightRadiusChanged: false,
		closedDoors: [],
		maxPlayers: 0,
		mod: 'NONE',
		oldMeetingHud: false,
		airshipMeetingByOutfit: false,
	},
	gameOpen: false,
	playerColors: DEFAULT_PLAYERCOLORS,
	error: '',
};

let started = false;
let hookFailed = false;
let stateRevision = 0;
let generation = 0;

function update(partial: Partial<GameStoreSnapshot>): void {
	let changed = false;
	for (const key of Object.keys(partial) as (keyof GameStoreSnapshot)[]) {
		if (snapshot[key] !== partial[key]) {
			changed = true;
			break;
		}
	}
	if (!changed) return;
	snapshot = { ...snapshot, ...partial };
	for (const listener of Array.from(listeners)) listener();
}

function onGameOpened(_: unknown, isOpen: boolean): void {
	if (isOpen) {
		update({ gameOpen: true });
		return;
	}

	stateRevision++;
	update({
		gameOpen: false,
		gameState: {
			...snapshot.gameState,
			gameState: GameState.MENU,
			oldGameState: GameState.UNKNOWN,
			lobbyCode: 'MENU',
			lobbyCodeInt: -1,
			players: [],
			isHost: false,
			clientId: 0,
			hostId: 0,
			mod: 'NONE',
		},
	});
}

function onGameStateChanged(_: unknown, newState: AmongUsState): void {
	stateRevision++;
	update({ gameState: newState });
}

function onError(_: unknown, error: string): void {
	hookFailed = true;
	update({ error });
}

function onPlayerColorsChanged(_: unknown, colors: string[][]): void {
	update({ playerColors: colors });
}

export function startGameStore(): void {
	if (started) return;
	started = true;
	hookFailed = false;
	const currentGeneration = ++generation;

	ipcRenderer.on(IpcRendererMessages.NOTIFY_GAME_OPENED, onGameOpened);
	ipcRenderer.on(IpcRendererMessages.NOTIFY_GAME_STATE_CHANGED, onGameStateChanged);
	ipcRenderer.on(IpcRendererMessages.ERROR, onError);
	ipcRenderer.on(IpcOverlayMessages.NOTIFY_PLAYERCOLORS_CHANGED, onPlayerColorsChanged);

	ipcRenderer
		.invoke(IpcHandlerMessages.START_HOOK)
		.then(async () => {
			if (hookFailed || !started || generation !== currentGeneration) return;
			const revision = stateRevision;
			const state = (await ipcRenderer.invoke(IpcSyncMessages.GET_INITIAL_STATE)) as AmongUsState | null;
			if (
				Array.isArray(state?.players) &&
				!hookFailed &&
				started &&
				generation === currentGeneration &&
				stateRevision === revision
			) {
				update({ gameState: state });
			}
		})
		.catch((error: Error) => {
			if (hookFailed || !started || generation !== currentGeneration) return;
			hookFailed = true;
			update({ error: error.message });
		});
}

export function stopGameStore(): void {
	if (!started) return;
	started = false;
	generation++;
	ipcRenderer.off(IpcRendererMessages.NOTIFY_GAME_OPENED, onGameOpened);
	ipcRenderer.off(IpcRendererMessages.NOTIFY_GAME_STATE_CHANGED, onGameStateChanged);
	ipcRenderer.off(IpcRendererMessages.ERROR, onError);
	ipcRenderer.off(IpcOverlayMessages.NOTIFY_PLAYERCOLORS_CHANGED, onPlayerColorsChanged);
}

export const gameStore = {
	subscribe(listener: () => void): () => void {
		listeners.add(listener);
		return () => listeners.delete(listener);
	},
	getSnapshot(): GameStoreSnapshot {
		return snapshot;
	},
};
