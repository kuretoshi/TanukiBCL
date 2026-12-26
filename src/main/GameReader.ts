import { nosAddonLink } from './nosAddonLink';
import { app } from 'electron';
import { normalizeMeetingState } from '../common/meetingState';
import { readTanukiAddonState } from './tanukiAddonState';
import { hasTanukiAddon } from '../common/tanukiAddon';
import { GameInfo } from '../common/GameInfo';
import memoryjs from 'memoryjs';
import type { DataType, ModuleObject, ProcessObject } from 'memoryjs';
import Struct from 'structron';

const {
	findModule,
	getProcesses,
	openProcess,
	readBuffer,
	readMemory: readMemoryRaw,
	findPattern: findPatternRaw,
	virtualAllocEx,
	writeBuffer,
	writeMemory,
	getProcessPath,
} = memoryjs;
import { IpcOverlayMessages, IpcRendererMessages } from '../common/ipc-messages';
import { GameState, AmongUsState, Player } from '../common/AmongUsState';
import { fetchOffsetLookup, fetchOffsets, IOffsets, IOffsetsLookup } from './offsetStore';
import Errors from '../common/Errors';
import { CameraLocation, MapType } from '../common/AmongusMap';
import { GenerateAvatars, numberToColorHex } from './avatarGenerator';
import { RainbowColorId } from '../common/playerColors';
import { platform } from 'os';
import fs from 'fs';
import path from 'path';
import { AmongusMod, modList, isToh4eDll } from '../common/Mods';
import Store from 'electron-store';
import { ISettings } from '../common/ISettings';
import { getVariantStoreName, isLiteRuntime } from '../common/appVariant';
import { getAppArgs } from './args';
import { getSteamDeckCommand, getSteamDeckModLaunch } from './steamDeck';
import { findLinuxGameAssembly, findLinuxGamePattern, isLinuxProcessDescendant, readLinuxGameCode } from './linuxGame';
import { readProtonSnrCosmetics, readSnrRoles } from './snrRoleReader';
import { SnrLiveTracker } from './snrLiveTracker';
import { SnrPushTracker } from './snrPushTracker';
import { formatSnrRole } from '../common/SnrRole';
import { formatNosTeam, nosColorHex } from '../common/NosSnapshot';
import { formatNosRole, type NosRole } from '../common/NosRole';
import { NosRoleTracker } from './nosRoleTracker';
import { readNosAddonIds } from './nosAddonImages';
import { NosContentsTracker } from './nosContents';
import { NosSnapshotTracker } from './nosSnapshotTracker';
import { resolveNosSnapshot, resolveProtonNosSnapshot } from './nosSnapshotReader';
import { NosPaletteTracker } from './nosPalette';
import { TohLiveTracker } from './tohLiveTracker';
import { readTohLayout } from './tohRoleReader';
import { withImpostorClassification } from '../common/Impostor';

const settingsStore = new Store<ISettings>({ name: getVariantStoreName() });
void settingsStore;
const KNOWN_X86_MEETING_HUD_TYPEINFO_OFFSETS = [
	44757884, // Among Us 17.4 / Super New Roles
];
const args = getAppArgs();
const VANILLA_RED_COLOR = 4279308742;
const VANILLA_COLOR_COUNT = 18;
const MAX_PLAYER_COLORS = 300;
const MAX_NOS_PLAYER_COLORS = 512;
let voiceDebugEnabled =
	process.env.BETTERCREWLINK_DEBUG_OVERLAY === '1' ||
	args['debug-voice'] ||
	args.debugVoice ||
	/debug/i.test(process.execPath);
export function setVoiceDebugEnabled(enabled: boolean): void {
	voiceDebugEnabled = enabled;
}
const targetProcessName = String(
	process.env.BETTERCREWLINK_TARGET_PROCESS ||
		args['target-exe'] ||
		args.targetExe ||
		args['target-process'] ||
		args.targetProcess ||
		'Among Us.exe'
);
const targetProcessId = Number(process.env.BETTERCREWLINK_TARGET_PID || args['target-pid'] || args.targetPid || 0);
const targetProcessIndex = Math.max(
	0,
	Number(process.env.BETTERCREWLINK_TARGET_INDEX || args['target-index'] || args.targetIndex || 0)
);
const steamDeckCommand = getSteamDeckCommand();
const steamDeckMode = steamDeckCommand !== undefined;

interface ValueType<T> {
	read(buffer: BufferSource, offset: number): T;
	SIZE: number;
}

interface PlayerReport {
	objectPtr: number;
	outfitsPtr: number;
	id: number;
	clientId: number;
	friendCode: number;
	puid: number;
	name: number;
	color: number;
	hat: string;
	skin: string;
	visor: string;
	pet: number;
	rolePtr: number;
	disconnected: number;
	impostor: number;
	dead: number;
	taskPtr: number;
}

export default class GameReader {
	sendIPC: Electron.WebContents['send'];
	offsets: IOffsets | undefined;
	PlayerStruct: Struct | undefined;
	initializedWrite = false;
	writtenPingMessage = true;
	menuUpdateTimer = 20;
	lastPlayerPtr = 0;
	shouldReadLobby = false;
	is_64bit = false;
	is_linux = false;
	oldGameState = GameState.UNKNOWN;
	lastState: AmongUsState = {} as AmongUsState;
	amongUs: ProcessObject | null = null;
	gameAssembly: ModuleObject | null = null;
	colorsInitialized = false;
	rainbowColor = -9999;
	gameCode = 'MENU';
	shellcodeAddr = -1;
	disableWriting = false;
	pid = -1;
	loadedMod = modList[0];
	loadedMods: string[] = [];
	nosAddonIds: string[] = [];
	private nextModCheck = 0;
	private deckMod?: ReturnType<typeof getSteamDeckModLaunch>;
	private linuxGameCode: ReturnType<typeof readLinuxGameCode> = [];
	broadcastVersion = -1;
	offsetsVersion = -1;
	gamePath = '';
	oldMeetingHud = false;
	playercolors: string[][] = [];
	stablePlayerColors: Record<string, number> = {};
	initPatternDebug = '';
	debugBaselines: Record<string, Record<number, number>> = {};
	nativeReadFailureCount = 0;
	private snrRoles = new SnrLiveTracker((pid) =>
		this.is_linux ? readProtonSnrCosmetics(pid) : readSnrRoles(pid, this.is_64bit)
	);
	private snrPush = new SnrPushTracker();
	private snrVoiceOrigins = new Map<number, { x: number; y: number }>();
	nosContents = new NosContentsTracker();
	private readonly cosmeticsEnabled = !isLiteRuntime();
	private nosSnapshot = new NosSnapshotTracker((pid) => this.resolveNosMemory(pid, 'layout'));
	private nosRoles = new NosRoleTracker((pid) => resolveNosSnapshot(pid, 'roles', this.is_64bit));
	private tohRoles = new TohLiveTracker((pid) => readTohLayout(pid, this.is_64bit));
	private nosPalette = new NosPaletteTracker((pid) => this.resolveNosMemory(pid, 'palette'));
	private snrRound = 0;
	private snrInGame = false;
	private snrCosmeticAppearances = new Map<string, { hat: string; skin: string; visor: string }>();

	constructor(sendIPC: Electron.WebContents['send']) {
		this.is_linux = platform() === 'linux';
		this.sendIPC = sendIPC;
	}

	private async resolveNosMemory(pid: number, command: 'layout' | 'palette'): Promise<unknown> {
		if (!this.is_linux) return resolveNosSnapshot(pid, command, this.is_64bit);
		const addon = nosAddonLink.current(pid);
		if (!addon) throw new Error('タヌキ丼に接続していません。');
		return resolveProtonNosSnapshot(pid, addon.pid, command);
	}

	private async openGameProcess(processOpen: ProcessObject): Promise<string> {
		try {
			this.pid = processOpen.th32ProcessID;
			if (this.is_linux) {
				this.gameAssembly = findLinuxGameAssembly(this.pid, fs.readFileSync(`/proc/${this.pid}/maps`, 'utf8'));
				if (!this.gameAssembly) return '';
				this.amongUs = openProcess(this.pid);
				// A shared GameAssembly.dll can resolve to the vanilla copy under Proton.
				// Cosmetics and addons belong to the executable selected by the launcher.
				this.deckMod = steamDeckCommand && getSteamDeckModLaunch(steamDeckCommand.slice(1));
				this.gamePath =
					this.deckMod?.game ?? path.join(path.dirname(this.gameAssembly.szExePath), processOpen.szExeFile);
				const { handle } = this.amongUs;
				const { modBaseAddr } = this.gameAssembly;
				this.linuxGameCode = readLinuxGameCode((rva, size) => readBuffer(handle, modBaseAddr + rva, size));
			} else {
				this.amongUs = openProcess(this.pid);
				this.gameAssembly = findModule('GameAssembly.dll', this.pid);
				this.gamePath = getProcessPath(this.amongUs.handle);
			}
			this.loadedMod = this.getInstalledMods(this.gamePath);
			this.nextModCheck = Date.now() + 2000;
			await this.initializeoffsets();
			this.sendIPC(IpcRendererMessages.NOTIFY_GAME_OPENED, true);
			return '';
		} catch (error) {
			console.log('ERROR:', error);
			this.amongUs = null;
			if (this.is_linux && (error as NodeJS.ErrnoException).code === 'EACCES') {
				return 'Cannot read Among Us on Linux. Start it using the TanukiBCL Steam launch option.';
			}
			return String(error) === 'Error: unable to find process' ? Errors.OPEN_AS_ADMINISTRATOR : String(error);
		} finally {
			this.linuxGameCode = [];
		}
	}

	async checkProcessOpen(): Promise<void> {
		const processesOpen = getProcesses()
			.filter((p) => p.szExeFile === targetProcessName)
			.filter((p) => this.is_linux || p.cntThreads > 0)
			.filter((p) => !targetProcessId || p.th32ProcessID === targetProcessId)
			.filter((p) => !this.is_linux || !steamDeckMode || isLinuxProcessDescendant(p.th32ProcessID, process.pid))
			.sort((a, b) => a.th32ProcessID - b.th32ProcessID);
		let error = '';
		const reset = this.amongUs && processesOpen.filter((o) => o.th32ProcessID === this.pid).length === 0;
		if (!this.amongUs || reset) {
			this.snrRoles.reset();
			this.snrPush.reset();
			this.snrVoiceOrigins.clear();
			this.tohRoles.reset();
			this.nosSnapshot.reset();
			nosAddonLink.close();
			this.nosRoles.reset();
			this.nosPalette.reset();
			this.snrCosmeticAppearances.clear();
		}
		if ((!this.amongUs || reset) && processesOpen.length > 0) {
			for (const processOpen of processesOpen.slice(targetProcessIndex, targetProcessIndex + 1)) {
				error = await this.openGameProcess(processOpen);
				if (!error) break;
			}
			if (!this.amongUs && error) {
				throw error;
			}
		} else if (this.amongUs && (processesOpen.length === 0 || reset)) {
			this.snrRoles.reset();
			this.snrPush.reset();
			this.snrVoiceOrigins.clear();
			this.tohRoles.reset();
			this.nosSnapshot.reset();
			nosAddonLink.close();
			this.nosRoles.reset();
			this.nosPalette.reset();
			this.amongUs = null;
			this.loadedMod = modList[0];
			this.loadedMods = [];
			this.nosAddonIds = [];
			try {
				this.sendIPC(IpcRendererMessages.NOTIFY_GAME_OPENED, false);
			} catch {
				/*empty*/
			}
		}
		// ランチャーがゲーム起動後にDLLを読み込む場合にも追従する。
		if (this.amongUs && Date.now() >= this.nextModCheck) {
			this.nextModCheck = Date.now() + 2000;
			const detectedMod = this.getInstalledMods(this.gamePath);
			if (detectedMod.id !== this.loadedMod.id) {
				console.log('MOD detection changed', { pid: this.pid, previous: this.loadedMod.id, current: detectedMod.id });
			}
			this.loadedMod = detectedMod;
		}
		return;
	}

	getInstalledMods(filePath: string): AmongusMod {
		const finishDetection = (mod: AmongusMod): AmongusMod => {
			this.nosAddonIds = mod.id === 'NoS' ? readNosAddonIds(path.dirname(filePath)) : [];
			return mod;
		};
		this.loadedMods = this.readPluginFiles(filePath);
		if (this.deckMod?.game === filePath) {
			return finishDetection(modList.find((mod) => mod.id === this.deckMod!.modId)!);
		}
		// SNRランチャーやNebulaは通常のpluginsフォルダ外からMODを読み込む。
		// 接続対象のPIDに実際にロードされたDLLを優先する。
		if (this.pid > 0 && !this.is_linux) {
			for (const [dll, id] of [
				['SuperNewRoles.dll', 'SUPER_NEW_ROLES'],
				['Nebula.dll', 'NoS'],
				['TownOfHost_ForE_EM.dll', 'TOH4E'],
				['TownOfHost_ForE.dll', 'TOH4E'],
				['TownOfHostForE_EM.dll', 'TOH4E'],
				['TownOfHostForE.dll', 'TOH4E'],
			] as const) {
				const module = this.getLoadedModModule(dll);
				if (!module) continue;
				this.loadedMods = [...new Set([...this.loadedMods, module.szExePath || dll])];
				return finishDetection(modList.find((mod) => mod.id === id)!);
			}
		}
		if (/(^|[\\/])[^\\/]*TOH4E(?:[_-]EM)?[^\\/]*([\\/]|$)/i.test(filePath)) {
			return finishDetection(modList.find((mod) => mod.id === 'TOH4E')!);
		}
		for (const file of this.loadedMods) {
			if (isToh4eDll(file)) return finishDetection(modList.find((mod) => mod.id === 'TOH4E')!);
			const mod = modList.find((o) => o.dllStartsWith && file.includes(o.dllStartsWith));
			if (mod) return finishDetection(mod);
		}
		return finishDetection(modList[0]);
	}

	private getLoadedModModule(dll: string): ModuleObject | undefined {
		try {
			const module = findModule(dll, this.pid);
			if (
				module.modBaseAddr &&
				module.modBaseSize > 0 &&
				module.th32ProcessID === this.pid &&
				module.szModule?.toLowerCase() === dll.toLowerCase() &&
				path.basename(module.szExePath).toLowerCase() === dll.toLowerCase()
			)
				return module;
		} catch {
			// 未ロード・プロセス終了時は従来のフォルダ検出へ戻る。
		}
		return undefined;
	}

	private readPluginFiles(filePath: string): string[] {
		if (filePath.toLowerCase().includes('?\\volume')) {
			return [];
		}
		const dir = path.dirname(filePath);
		if (!fs.existsSync(path.join(dir, 'winhttp.dll'))) return [];
		const plugins = path.join(dir, 'BepInEx', 'plugins');
		const files = fs.existsSync(path.join(dir, 'BepInEx', 'nebula', 'Nebula.dll')) ? ['Nebula.dll'] : [];
		if (!fs.existsSync(plugins)) return files;
		try {
			return [...new Set([...files, ...fs.readdirSync(plugins).filter((file) => /\.dll$/i.test(file))])];
		} catch (e) {
			console.log('failed to read plugins directory:', e);
			return files;
		}
	}

	getGameInfo(): GameInfo {
		return {
			appVersion: app.getVersion(),
			broadcastVersion: this.broadcastVersion,
			offsetsVersion: this.offsetsVersion,
			is64bit: this.is_64bit,
			platform: platform(),
			mod: this.loadedMod.id,
			mods: this.loadedMods,
		};
	}

	checkProcessDelay = 0;
	private reconnectRequested = false;

	requestReconnect(): void {
		this.reconnectRequested = true;
	}
	isLocalGame = false;
	async loop(): Promise<string | null> {
		if (this.reconnectRequested) {
			this.reconnectRequested = false;
			this.resetAmongUsProcess();
			this.checkProcessDelay = 0;
		}
		if (this.checkProcessDelay-- <= 0) {
			this.checkProcessDelay = this.is_linux && steamDeckMode && !this.amongUs ? 4 : 30;
			try {
				await this.checkProcessOpen();
			} catch (e) {
				this.checkProcessDelay = 0;
				return String(e);
			}
		}
		if (!this.PlayerStruct || !this.offsets || !this.amongUs || !this.gameAssembly) return null;
		try {
			this.loadColors();

			let state = GameState.UNKNOWN;
			const meetingHud = this.readMemory<number>('pointer', this.gameAssembly.modBaseAddr, this.offsets.meetingHud);
			const meetingHud_cachePtr =
				meetingHud === 0 ? 0 : this.readMemory<number>('pointer', meetingHud, this.offsets.objectCachePtr);
			const meetingHudState =
				meetingHud_cachePtr === 0 ? 4 : this.readMemory('int', meetingHud, this.offsets.meetingHudState, 4);

			const innerNetClient = this.readMemory<number>(
				'ptr',
				this.gameAssembly.modBaseAddr,
				this.offsets.innerNetClient.base
			);
			if (!innerNetClient) return null;

			const gameState = this.readMemory<number>('int', innerNetClient, this.offsets.innerNetClient.gameState);

			switch (gameState) {
				case 0:
					state = GameState.MENU;
					break;
				case 1:
				case 3:
					state = GameState.LOBBY;
					break;
				default:
					if (meetingHudState < 4) state = GameState.DISCUSSION;
					else state = GameState.TASKS;
					break;
			}
			// const DEBUG = true;
			const lobbyCodeInt =
				state === GameState.MENU
					? -1
					: this.readMemory<number>('int32', innerNetClient, this.offsets.innerNetClient.gameId);

			this.gameCode =
				state === GameState.MENU
					? ''
					: lobbyCodeInt === this.lastState.lobbyCodeInt
						? this.gameCode
						: this.IntToGameCode(lobbyCodeInt);

			// if (DEBUG) {
			// 	this.gameCode = 'oof';
			// }

			const allPlayersPtr = this.readMemory<number>('ptr', this.gameAssembly.modBaseAddr, this.offsets.allPlayersPtr);
			if (!allPlayersPtr) return null;
			const allPlayers = this.readMemory<number>('ptr', allPlayersPtr, this.offsets.allPlayers);
			if (!allPlayers) return null;

			const playerCount = this.readMemory<number>('int' as const, allPlayersPtr, this.offsets.playerCount, 0);
			const playerAddrPtr = allPlayers + this.offsets.playerAddrPtr;
			const players: Player[] = [];

			const hostId = this.readMemory<number>('uint32', innerNetClient, this.offsets.innerNetClient.hostId);
			const clientId = this.readMemory<number>('uint32', innerNetClient, this.offsets.innerNetClient.clientId);
			this.isLocalGame = lobbyCodeInt === 32; // is local game
			let lightRadius = 1;
			let comsSabotaged = false;
			let mixupSabotaged = false;
			const camouflaged = false;
			let currentCamera = CameraLocation.NONE;
			let map = MapType.UNKNOWN;
			let maxPlayers = 10;
			const closedDoors: number[] = [];
			let localPlayer = undefined;
			let localObjectFlags = '';
			let localObjectDiffs = '';
			let localPlayerDiffs = '';
			let innerNetDiffs = '';
			let airshipMeetingByOutfit = false;
			let currentOutfits = '';

			if ((this.gameCode || this.isLocalGame) && playerCount) {
				players.push(...this.readPlayers(playerAddrPtr, playerCount, clientId, hostId, state));
				localPlayer = players.reduce<Player | undefined>(
					(local, player) => (player.isLocal ? player : local),
					undefined
				);

				this.normalizePlayerColors(players);
				if (localPlayer) {
					this.fixPingMessage();
					lightRadius = this.readMemory<number>('float', localPlayer.objectPtr, this.offsets.lightRadius, -1);
					({ localObjectFlags, localObjectDiffs, localPlayerDiffs } = this.readLocalDebug(localPlayer));
				}
				if (voiceDebugEnabled) {
					innerNetDiffs = this.readDebugIntDiffs('net', innerNetClient, 0, 220);
				}
				const gameOptionsPtr = this.readMemory<number>(
					'ptr',
					this.gameAssembly.modBaseAddr,
					this.offsets.gameoptionsData
				);
				maxPlayers = this.readMemory<number>('byte', gameOptionsPtr, this.offsets.gameOptions_MaxPLayers);
				map = this.normalizeMapType(
					this.readMemory<number>('byte', gameOptionsPtr, this.offsets.gameOptions_MapId, MapType.UNKNOWN)
				);
				const shipPtr = this.readMemory<number>('ptr', this.gameAssembly.modBaseAddr, this.offsets.shipStatus);
				if (map === MapType.UNKNOWN && shipPtr) {
					map = this.normalizeMapType(
						this.readMemory<number>('byte', shipPtr, this.offsets.shipStatus_map, MapType.UNKNOWN)
					);
				}
				if (state === GameState.TASKS) {
					({ mixupSabotaged, currentOutfits, airshipMeetingByOutfit } = this.readTaskAppearance(players, map));
				}
				if (state === GameState.TASKS) {
					comsSabotaged = this.readShipSystems(shipPtr, map, closedDoors);

					currentCamera = this.readCurrentCamera(map, localPlayer);
					this.readClosedDoors(shipPtr, map, closedDoors);
				}
				//	console.log('doorcount: ', doorCount, doorsOpen);
			}

			// if (this.oldGameState === GameState.DISCUSSION && state === GameState.TASKS) {
			// 	if (impostors === 0 || impostors >= crewmates) {
			// 		this.exileCausesEnd = true;
			// 		state = GameState.LOBBY;
			// 	}
			// }

			if (
				this.oldGameState === GameState.MENU &&
				state === GameState.LOBBY &&
				this.menuUpdateTimer > 0 &&
				(this.lastPlayerPtr === allPlayers || !players.find((p) => p.isLocal))
			) {
				state = GameState.MENU;
				this.menuUpdateTimer--;
			} else {
				this.menuUpdateTimer = 20;
				this.lastPlayerPtr = allPlayers;
			}
			const lobbyCode = state !== GameState.MENU ? this.gameCode || 'MENU' : 'MENU';
			const snrActive = state === GameState.TASKS || state === GameState.DISCUSSION;
			if (snrActive && !this.snrInGame) this.snrRound++;
			this.snrInGame = snrActive;
			const deckCosmetics = steamDeckMode && this.is_64bit && this.cosmeticsEnabled;
			if (this.loadedMod.id === 'SUPER_NEW_ROLES' && (!this.is_linux || deckCosmetics)) {
				const falling = !this.is_linux && state === GameState.TASKS ? this.snrPush.update(this.pid, this.is_64bit) : [];
				if (state !== GameState.TASKS) this.snrPush.reset();
				if (state !== GameState.TASKS) this.snrVoiceOrigins.clear();
				const readSnr = snrActive || (state === GameState.LOBBY && this.cosmeticsEnabled);
				if (!readSnr) this.snrRoles.reset();
				const roles = readSnr
					? this.snrRoles.update(this.pid, `${lobbyCode}:${this.snrRound}:${snrActive}`, (address, size) =>
							readBuffer(this.amongUs!.handle, address, size)
						)
					: new Map();
				for (const player of players) {
					if (!this.is_linux) {
						this.applySnrPushState(player, falling);
						player.snrRole = player.disconnected || !snrActive ? undefined : roles.get(player.id);
						player.roleName = player.snrRole ? formatSnrRole(player.snrRole) : 'SNR役職未取得';
					}
					Object.assign(
						player,
						this.snrRoles.cosmetics(player, (address, size) => readBuffer(this.amongUs!.handle, address, size))
					);
				}
			} else {
				this.snrRoles.reset();
				this.snrPush.reset();
				this.snrVoiceOrigins.clear();
			}
			if (this.loadedMod.id === 'TOH4E' && !this.is_linux && (state === GameState.LOBBY || snrActive)) {
				const roles = this.tohRoles.update(this.pid, `${lobbyCode}:${this.snrRound}`, (address, size) =>
					readBuffer(this.amongUs!.handle, address, size)
				);
				for (const player of players) {
					player.tohRole = player.disconnected ? undefined : roles.get(player.id);
					player.roleName = player.tohRole?.roleName ? `TOH4E: ${player.tohRole.roleName}` : 'TOH4E役職未取得';
					Object.assign(player, withImpostorClassification('TOH4E', player));
				}
			} else this.tohRoles.reset();
			const readNos = this.loadedMod.id === 'NoS' && (snrActive || state === GameState.LOBBY);
			const addonEnabled = hasTanukiAddon({ mod: this.loadedMod.id, nosAddonIds: this.nosAddonIds });
			const nosSession = `${lobbyCode}:${this.snrRound}:${snrActive ? 'game' : 'lobby'}`;
			const updateNosAddon = (marker?: number) =>
				nosAddonLink.update(
					addonEnabled && readNos ? this.pid : 0,
					nosSession,
					marker,
					state === GameState.LOBBY ? 'lobby' : state === GameState.DISCUSSION ? 'meeting' : 'tasks',
					localPlayer?.id
				);
			// On Proton the link identifies the Windows PID for the reader. On Windows the snapshot can publish the port.
			const canResolveNos = !this.is_linux || !!updateNosAddon();
			const readGameMemory = (address: number, size: number) => readBuffer(this.amongUs!.handle, address, size);
			const nos =
				readNos && (!this.is_linux || this.is_64bit)
					? this.nosSnapshot.update(this.pid, nosSession, readGameMemory, canResolveNos)
					: undefined;
			if (!this.is_linux) updateNosAddon(nos?.addonData);
			if (this.loadedMod.id !== 'NoS' || state === GameState.MENU) this.nosSnapshot.reset();
			const readNosColors = readNos && (this.is_linux ? this.is_64bit : state === GameState.LOBBY);
			const nosColors = readNosColors ? this.nosPalette.update(this.pid, readGameMemory, canResolveNos) : undefined;
			if (this.loadedMod.id !== 'NoS' || state === GameState.MENU) this.nosPalette.reset();
			const nosPlayers = nos ? new Map(nos.players.map((player) => [player.playerId, player])) : undefined;
			if (this.loadedMod.id === 'NoS') {
				if (this.cosmeticsEnabled) this.nosContents.update(path.dirname(this.gamePath));
				for (const player of players) {
					const paletteId =
						state !== GameState.LOBBY &&
						player.currentOutfit > 0 &&
						player.currentOutfit <= 10 &&
						player.appearanceColorId >= 0
							? player.appearanceColorId
							: player.id;
					this.applyNosAppearance(
						player,
						player.disconnected ? undefined : nosPlayers?.get(player.id),
						nosColors?.body[paletteId],
						nosColors?.shadow?.[paletteId],
						state
					);
				}
			}
			if (this.loadedMod.id === 'NoS' && !this.is_linux && snrActive) {
				const publishedBody = (this.nosSnapshot.schemaVersion ?? 0) >= 20261009;
				const roles = this.nosRoles.update(
					this.pid,
					`${lobbyCode}:${this.snrRound}`,
					publishedBody ? undefined : (address, size) => readBuffer(this.amongUs!.handle, address, size)
				);
				this.applyNosRoles(players, roles, publishedBody);
			} else this.nosRoles.reset();
			const missingNosPlayers = nosPlayers
				? players.filter((player) => !player.disconnected && !nosPlayers.has(player.id))
				: [];
			const addonPid = this.pid;
			const addonProcess = this.amongUs;
			const addonMod = this.loadedMod.id;
			const addonState = await readTanukiAddonState(
				addonPid,
				{
					mod: this.loadedMod.id,
					nosAddonIds: this.nosAddonIds,
					gameState: state,
				},
				nos
			);
			if (
				this.pid !== addonPid ||
				this.amongUs !== addonProcess ||
				this.loadedMod.id !== addonMod ||
				this.reconnectRequested
			)
				return null;
			const newState: AmongUsState = normalizeMeetingState({
				nosReadStatus:
					this.loadedMod.id === 'NoS'
						? {
								failed: snrActive && (!nos || missingNosPlayers.length > 0),
								message:
									snrActive && nos && missingNosPlayers.length > 0
										? `NoSプレイヤーデータ未取得: PlayerId ${missingNosPlayers.map((player) => player.id).join(', ')}`
										: this.nosSnapshot.message,
								schemaVersion: this.nosSnapshot.schemaVersion,
							}
						: undefined,
				nosLoadedContents:
					this.loadedMod.id === 'NoS' && voiceDebugEnabled
						? this.nosContents.update(path.dirname(this.gamePath))
						: undefined,
				nosLocalMicPosition: nos?.localMicPosition,
				nosLocalIsPseudocide: nos?.localIsPseudocide,
				nosRadios: nos?.radios,
				...(addonEnabled === hasTanukiAddon({ mod: this.loadedMod.id, nosAddonIds: this.nosAddonIds })
					? addonState
					: {}),
				lobbyCode: lobbyCode,
				lobbyCodeInt,
				players,
				gameState: lobbyCode === 'MENU' ? GameState.MENU : state,
				oldGameState: this.oldGameState,
				isHost: (hostId && clientId && hostId === clientId) as boolean,
				hostId: hostId,
				clientId: clientId,
				comsSabotaged,
				mixupSabotaged,
				camouflaged,
				currentCamera,
				lightRadius,
				lightRadiusChanged: lightRadius != this.lastState?.lightRadius,
				map,
				mod: this.loadedMod.id,
				nosAddonIds: this.loadedMod.id === 'NoS' ? this.nosAddonIds : undefined,
				tohRoleCatalog: this.loadedMod.id === 'TOH4E' ? this.tohRoles.roleCatalog : undefined,
				closedDoors,
				maxPlayers,
				oldMeetingHud: this.oldMeetingHud,
				snrMeeting:
					this.loadedMod.id === 'SUPER_NEW_ROLES' && state === GameState.DISCUSSION
						? this.snrRoles.readMeeting((address, size) => readBuffer(this.amongUs!.handle, address, size))
						: undefined,
				airshipMeetingByOutfit,
				...(voiceDebugEnabled
					? {
							debug: {
								rawGameState: gameState,
								meetingHud,
								meetingHudCachePtr: meetingHud_cachePtr,
								meetingHudState,
								onlineScene: this.readMemory<number>(
									'int',
									innerNetClient,
									this.offsets.innerNetClient.onlineScene,
									-1
								),
								mainMenuScene: this.readMemory<number>(
									'int',
									innerNetClient,
									this.offsets.innerNetClient.mainMenuScene,
									-1
								),
								localTaskPtr: localPlayer?.taskPtr || 0,
								localObjectFlags,
								initPatternDebug: this.initPatternDebug,
								airshipMeetingByOutfit,
								currentOutfits,
								localObjectDiffs,
								localPlayerDiffs,
								innerNetDiffs,
								localRoleTeam: localPlayer?.roleTeam ?? -1,
								localRoleLabel: localPlayer?.roleName || 'unknown',
								localRolePtr: localPlayer?.rolePtr || 0,
								localRoleDiffs: this.readDebugIntDiffs('role', localPlayer?.rolePtr || 0, 0, 160),
								localRoleSnapshot: this.readDebugIntSnapshot(localPlayer?.rolePtr || 0, 0, 160),
								colorDebug: this.formatColorDebug(players, localPlayer),
								sizeDebug: this.formatSizeDebug(players),
								nosSnapshotStatus: this.loadedMod.id === 'NoS' ? this.nosSnapshot.message : undefined,
								nosRoleStatus: this.loadedMod.id === 'NoS' ? this.nosRoles.message : undefined,
								tohRoleStatus: this.loadedMod.id === 'TOH4E' ? this.tohRoles.message : undefined,
								snrRoleStatus:
									this.loadedMod.id === 'SUPER_NEW_ROLES'
										? snrActive
											? this.snrRoles.message
											: '試合開始後にSNR役職を自動取得します。'
										: undefined,
							},
						}
					: {}),
			});
			//	const stateHasChanged = !equal(this.lastState, newState);
			if (
				state !== GameState.MENU ||
				this.oldGameState !== GameState.MENU ||
				this.lastState.mod !== newState.mod ||
				hasTanukiAddon(this.lastState) !== hasTanukiAddon(newState)
			) {
				try {
					this.sendIPC(IpcRendererMessages.NOTIFY_GAME_STATE_CHANGED, newState);
				} catch {
					process.exit(0);
				}
			}
			this.lastState = newState;
			this.oldGameState = state;
			if (state === GameState.MENU) {
				this.stablePlayerColors = {};
				this.debugBaselines = {};
			}
			this.nativeReadFailureCount = 0;
		} catch (e) {
			this.nativeReadFailureCount++;
			console.error('Failed to read Among Us memory:', e);
			this.resetAmongUsProcess();
			this.checkProcessDelay = 0;
			return this.nativeReadFailureCount >= 3 ? Errors.NATIVE_MEMORY_READ_ERROR : null;
		}
		return null;
	}

	private readTaskAppearance(
		players: Player[],
		map: MapType
	): { mixupSabotaged: boolean; currentOutfits: string; airshipMeetingByOutfit: boolean } {
		const activePlayers = players.filter((player) => !player.disconnected && !player.bugged);
		const shiftedPlayers = activePlayers.filter((player) => this.hasDisguisedAppearance(player));
		const shiftedPlayerCount = shiftedPlayers.length;
		const mixupThreshold = 1;
		const mixupSabotaged = shiftedPlayerCount >= mixupThreshold;
		const currentOutfits = voiceDebugEnabled
			? activePlayers.map((player) => `${player.id}:${player.currentOutfit}`).join(',')
			: '';
		const airshipMeetingByOutfit =
			map === MapType.AIRSHIP &&
			activePlayers.length >= 2 &&
			activePlayers.every((player) => player.currentOutfit === 1) &&
			!mixupSabotaged;
		return { mixupSabotaged, currentOutfits, airshipMeetingByOutfit };
	}

	private readPlayers(
		playerAddrPtr: number,
		playerCount: number,
		clientId: number,
		hostId: number,
		state: GameState
	): Player[] {
		const offsets = this.offsets!;
		const players: Player[] = [];
		for (let i = 0; i < Math.min(playerCount, 40); i++) {
			const { address, last } = this.offsetAddress(playerAddrPtr, offsets.player.offsets);
			playerAddrPtr += this.is_64bit ? 8 : 4;
			if (address === 0) continue;
			let player: Player | undefined;
			try {
				const playerData = readBuffer(this.amongUs!.handle, address + last, offsets.player.bufferLength);
				player = this.parsePlayer(address + last, playerData, clientId);
			} catch {
				continue;
			}
			if (!player || state === GameState.MENU) {
				continue;
			}
			this.applySnrCosmeticAppearance(player, state);

			if (this.isLocalGame && player.clientId == hostId) {
				this.gameCode = (player.nameHash % 99999).toString();
			}

			players.push(player);
		}
		return players;
	}

	private readShipSystems(shipPtr: number, map: MapType, closedDoors: number[]): boolean {
		const offsets = this.offsets!;
		const systemsPtr = this.readMemory<number>('ptr', shipPtr, offsets.shipStatus_systems);
		if (!systemsPtr) return false;
		let comsSabotaged = false;
		this.readDictionary(systemsPtr, 64, (k, v) => {
			const key = this.readMemory<number>('int32', k);
			if (key === 14) {
				comsSabotaged = this.readCommsSabotage(this.readMemory<number>('ptr', v), map);
				return;
			}
			if (key !== 18 || map !== MapType.MIRA_HQ) return;
			const value = this.readMemory<number>('ptr', v);
			if (!this.readMemory<number>('int', value, offsets.deconDoorLowerOpen)) closedDoors.push(0);
			if (!this.readMemory<number>('int', value, offsets.deconDoorUpperOpen)) closedDoors.push(1);
		});
		return comsSabotaged;
	}

	private readCommsSabotage(value: number, map: MapType): boolean {
		const offsets = this.offsets!;
		if ([MapType.AIRSHIP, MapType.POLUS, MapType.THE_SKELD, MapType.SUBMERGED].includes(map))
			return this.readMemory<number>('uint32', value, offsets.HudOverrideSystemType_isActive) === 1;
		if ([MapType.FUNGLE, MapType.MIRA_HQ].includes(map))
			return this.readMemory<number>('uint32', value, offsets.hqHudSystemType_CompletedConsoles) < 2;
		return false;
	}

	private readCurrentCamera(map: MapType, localPlayer: Player | undefined): CameraLocation {
		const offsets = this.offsets!;
		const minigamePtr = this.readMemory<number>('ptr', this.gameAssembly!.modBaseAddr, offsets.miniGame);
		const cachePtr = this.readMemory<number>('ptr', minigamePtr, offsets.objectCachePtr);
		if (!cachePtr || !localPlayer) return CameraLocation.NONE;
		if (map === MapType.POLUS || map === MapType.AIRSHIP) {
			const id = this.readMemory<number>('uint32', minigamePtr, offsets.planetSurveillanceMinigame_currentCamera);
			const count = this.readMemory<number>('uint32', minigamePtr, offsets.planetSurveillanceMinigame_camarasCount);
			return id >= 0 && id <= 5 && count === 6 ? (id as CameraLocation) : CameraLocation.NONE;
		}
		if (map !== MapType.THE_SKELD) return CameraLocation.NONE;
		const count = this.readMemory<number>('uint32', minigamePtr, offsets.surveillanceMinigame_FilteredRoomsCount);
		if (count !== 4) return CameraLocation.NONE;
		const distance = Math.sqrt(Math.pow(localPlayer.x - -12.9364, 2) + Math.pow(localPlayer.y - -2.7928, 2));
		return distance < 0.6 ? CameraLocation.Skeld : CameraLocation.NONE;
	}

	private readClosedDoors(shipPtr: number, map: MapType, closedDoors: number[]): void {
		if (map === MapType.MIRA_HQ) return;
		const offsets = this.offsets!;
		const allDoors = this.readMemory<number>('ptr', shipPtr, offsets.shipstatus_allDoors);
		const doorCount = Math.min(this.readMemory<number>('int', allDoors, offsets.playerCount), 16);
		for (let doorNr = 0; doorNr < doorCount; doorNr++) {
			const door = this.readMemory<number>(
				'ptr',
				allDoors + offsets.playerAddrPtr + doorNr * (this.is_64bit ? 0x8 : 0x4)
			);
			const doorOpen = this.readMemory<number>('int', door + offsets.door_isOpen) === 1;
			//	const doorId = this.readMemory<number>('int', door + offsets.door_doorId);
			//console.log(doorId);
			if (!doorOpen) {
				closedDoors.push(doorNr);
			}
		}
	}

	private applySnrPushState(player: Player, falling: readonly number[]): void {
		player.snrPushedFalling = !player.disconnected && falling.includes(player.id);
		if (!player.isDead && !player.disconnected) this.snrVoiceOrigins.set(player.id, { x: player.x, y: player.y });
		player.snrPushOrigin = player.snrPushedFalling ? this.snrVoiceOrigins.get(player.id) : undefined;
	}

	private applyNosRoles(players: Player[], roles: ReadonlyMap<number, NosRole>, publishedBody: boolean): void {
		for (const player of players) {
			const role = player.disconnected ? undefined : roles.get(player.id);
			const bodyType = player.nosPlayer?.bodyType;
			player.nosRole =
				role && publishedBody
					? {
							...role,
							bodyType,
							isBerserking: role.roleName === 'berserker' && bodyType !== undefined ? bodyType === 2 : undefined,
						}
					: role;
			if (player.nosRole) player.roleName = formatNosRole(player.nosRole);
		}
	}

	private applyNosAppearance(
		player: Player,
		published: Player['nosPlayer'],
		bodyColor: string | undefined,
		shadowColor: string | undefined,
		state: GameState
	): void {
		// NoS lobby color RPCs index DynamicPalette by player ID, independently of role snapshots.
		const hasDynamicColor =
			!player.disconnected && bodyColor !== undefined && (state === GameState.LOBBY || !published);
		player.nosLobbyColor = hasDynamicColor && state === GameState.LOBBY ? bodyColor : undefined;
		player.nosAppearanceColor = hasDynamicColor && state !== GameState.LOBBY ? bodyColor : undefined;
		const matchesPublishedColor = bodyColor !== undefined && bodyColor === nosColorHex(published);
		player.nosAppearanceShadow =
			!player.disconnected && (hasDynamicColor || matchesPublishedColor) ? shadowColor : undefined;
		player.nosPlayer = published;
		player.nosCosmetics = !this.cosmeticsEnabled
			? undefined
			: state === GameState.LOBBY || (this.is_linux && !published)
				? this.nosContents.lobbyCosmetics(
						player,
						player.nosLobbyColor ?? player.nosAppearanceColor ?? this.playercolors[player.appearanceColorId]?.[0]
					)
				: this.nosContents.cosmetics(published);
		// Vanilla's substitute role is not an authoritative NoS team.
		player.isImpostor = published?.isImpostor ?? false;
		player.isThirdParty = published?.isNeutral ?? false;
		player.roleName = published ? formatNosTeam(published) : 'NoS陣営未取得';
		if (published) player.appearanceName = published.name;
	}

	private readLocalDebug(player: Player): {
		localObjectFlags: string;
		localObjectDiffs: string;
		localPlayerDiffs: string;
	} {
		if (!voiceDebugEnabled) return { localObjectFlags: '', localObjectDiffs: '', localPlayerDiffs: '' };
		return {
			localObjectFlags: this.readLocalObjectFlags(player.objectPtr),
			localObjectDiffs: this.readDebugIntDiffs('obj', player.objectPtr, 0, 240),
			localPlayerDiffs: this.readDebugIntDiffs('plr', player.ptr, 0, 140),
		};
	}

	private resetAmongUsProcess(): void {
		this.snrRoles.reset();
		this.snrPush.reset();
		this.snrVoiceOrigins.clear();
		this.tohRoles.reset();
		this.nosSnapshot.reset();
		nosAddonLink.close();
		this.nosRoles.reset();
		this.nosPalette.reset();
		this.nosAddonIds = [];
		this.snrInGame = false;
		this.amongUs = null;
		this.gameAssembly = null;
		this.PlayerStruct = undefined;
		this.initializedWrite = false;
		this.writtenPingMessage = true;
		this.colorsInitialized = false;
		this.shellcodeAddr = -1;
		this.stablePlayerColors = {};
		this.debugBaselines = {};
		try {
			this.sendIPC(IpcRendererMessages.NOTIFY_GAME_OPENED, false);
		} catch {
			/* empty */
		}
	}

	private readDebugIntDiffs(key: string, address: number, start: number, end: number): string {
		if (!address) return '';
		const current: Record<number, number> = {};
		for (let offset = start; offset <= end; offset += 4) {
			current[offset] = this.readMemory<number>('int32', address + offset, undefined, 0);
		}
		if (!this.debugBaselines[key]) {
			this.debugBaselines[key] = current;
			return 'base';
		}
		const baseline = this.debugBaselines[key];
		return Object.keys(current)
			.map((offsetText) => Number(offsetText))
			.filter((offset) => current[offset] !== baseline[offset])
			.slice(0, 28)
			.map((offset) => `${offset}:${baseline[offset]}>${current[offset]}`)
			.join(' ');
	}

	private readDebugIntSnapshot(address: number, start: number, end: number): string {
		if (!address) return '';
		const values: string[] = [];
		for (let offset = start; offset <= end; offset += 4) {
			values.push(`${offset}:${this.readMemory<number>('int32', address + offset, undefined, 0)}`);
		}
		return values.join(' ');
	}

	private formatColorDebug(players: Player[], localPlayer?: Player): string {
		const describeColor = (colorId: number): string => {
			const colors = this.playercolors[colorId];
			return colors ? `${colorId}:${colors[0]}/${colors[1]}` : `${colorId}:?`;
		};
		const describePlayerName = (player: Player): string => {
			const name = player.name.replace(/\s+/g, '_').slice(0, 12) || '-';
			return `${player.id}:${name}`;
		};
		const activePlayers = players.filter((player) => !player.disconnected && !player.bugged).slice(0, 24);
		const formatGroup = (label: string, getColorId: (player: Player) => number): string => {
			const groups = activePlayers.reduce<Record<number, string[]>>((result, player) => {
				const colorId = getColorId(player);
				if (!result[colorId]) result[colorId] = [];
				result[colorId].push(describePlayerName(player));
				return result;
			}, {});
			const lines = Object.keys(groups)
				.map((colorIdText) => Number(colorIdText))
				.sort((a, b) => a - b)
				.map((colorId) => `  ${describeColor(colorId)} -> ${groups[colorId].join(',')}`);
			return `${label}:\n${lines.length ? lines.join('\n') : '  -'}`;
		};
		const local = localPlayer
			? `${describePlayerName(localPlayer)} base=${describeColor(localPlayer.colorId)} shown=${describeColor(
					localPlayer.appearanceColorId
				)} shifted=${localPlayer.shiftedColor}`
			: '-';
		return [
			`palette=${this.playercolors.length} rainbow=${this.rainbowColor}`,
			`local=${local}`,
			formatGroup('baseColors', (player) => player.colorId),
			formatGroup('shownColors', (player) => player.appearanceColorId),
		].join('\n');
	}

	private readDebugFloatCandidates(address: number, start: number, end: number): string {
		if (!address) return '';
		const values: string[] = [];
		for (let offset = start; offset <= end; offset += 4) {
			const value = this.readMemory<number>('float', address + offset, undefined, NaN);
			if (!Number.isFinite(value) || Math.abs(value) < 0.01 || Math.abs(value) > 10) {
				continue;
			}
			values.push(`${offset}:${value.toFixed(3)}`);
		}
		return values.slice(0, 24).join(' ');
	}

	private formatSizeDebug(players: Player[]): string {
		return players
			.filter((player) => !player.disconnected && !player.bugged)
			.slice(0, 12)
			.map((player) => {
				const name = player.name.replace(/\s+/g, '_').slice(0, 12) || '-';
				const objectFloats = this.readDebugFloatCandidates(player.objectPtr, 0, 220);
				const playerFloats = this.readDebugFloatCandidates(player.ptr, 0, 160);
				const roleFloats = this.readDebugFloatCandidates(player.rolePtr, 0, 260);
				return `${player.clientId}:${name} role=${player.roleName} pos=${player.x.toFixed(2)},${player.y.toFixed(2)} obj=[${objectFloats || '-'}] player=[${playerFloats || '-'}] roleFloats=[${roleFloats || '-'}]`;
			})
			.join('\n');
	}

	private readLocalObjectFlags(objectPtr: number): string {
		if (!this.offsets || !objectPtr) return '';
		const offsets = [
			56, 60, 64, 68, 72, 76, 80, 84, 88, 92, 96, 100, 104, 108, 112, 116, 120, 124, 128, 132, 136, 140, 144, 148, 152,
			156, 160, 164, 168, 172, 176, 180, 184, 188, 192,
		];
		return offsets
			.map((offset) => {
				const value = this.readMemory<number>('byte', objectPtr + offset, undefined, 0);
				return `${offset}:${value}`;
			})
			.join(' ');
	}

	private getStableColorKey(player: Player): string {
		return `${this.gameCode || 'LOCAL'}:${player.id}:${player.clientId}`;
	}

	private isValidColorId(colorId: number): boolean {
		return colorId >= 0 && colorId < this.playercolors.length;
	}

	private normalizeHatId(hatId: string): string {
		return hatId === 'hat_NoHat' ? '' : hatId;
	}

	private normalizeSkinId(skinId: string): string {
		return skinId === 'skin_None' ? '' : skinId;
	}

	private normalizeVisorId(visorId: string): string {
		return visorId === 'visor_EmptyVisor' ? '' : visorId;
	}

	private getAppearanceKey(colorId: number, hatId: string, skinId: string, visorId: string): string {
		return [
			colorId,
			this.normalizeHatId(hatId || ''),
			this.normalizeSkinId(skinId || ''),
			this.normalizeVisorId(visorId || ''),
		].join('|');
	}

	private hasDisguisedAppearance(player: Player): boolean {
		const originalAppearance = this.getAppearanceKey(player.colorId, player.hatId, player.skinId, player.visorId);
		const displayAppearance = this.getAppearanceKey(
			player.appearanceColorId,
			player.appearanceHatId,
			player.appearanceSkinId,
			player.appearanceVisorId
		);

		return player.currentOutfit > 0 && player.currentOutfit <= 10 && displayAppearance !== originalAppearance;
	}

	private normalizePlayerColors(players: Player[]): void {
		const activePlayers = players.filter(
			(player) => !player.disconnected && !player.bugged && this.isValidColorId(player.colorId)
		);
		const colorCounts: Record<number, number> = {};

		for (const player of activePlayers) {
			colorCounts[player.colorId] = (colorCounts[player.colorId] || 0) + 1;
		}

		const duplicateColors = new Set(
			Object.keys(colorCounts)
				.filter((colorId) => colorCounts[Number(colorId)] > 1)
				.map(Number)
		);

		if (duplicateColors.size === 0) {
			for (const player of activePlayers) {
				this.stablePlayerColors[this.getStableColorKey(player)] = player.colorId;
			}
			return;
		}

		for (const player of activePlayers) {
			const key = this.getStableColorKey(player);
			if (!duplicateColors.has(player.colorId)) {
				this.stablePlayerColors[key] = player.colorId;
				continue;
			}

			const stableColor = this.stablePlayerColors[key];
			if (stableColor === undefined || !this.isValidColorId(stableColor)) {
				continue;
			}

			if (player.shiftedColor === -1) {
				player.shiftedColor = player.colorId;
			}
			player.colorId = stableColor;
		}
	}

	async initializeoffsets(): Promise<void> {
		console.log('INITIALIZEOFFSETS???');
		this.is_64bit = this.isX64Version();
		this.shellcodeAddr = -1;
		this.initializedWrite = false;
		this.disableWriting = false;

		const offsetLookups = (await fetchOffsetLookup()) as IOffsetsLookup;
		let broadcastVersionAddr = undefined;
		if (this.is_64bit) {
			broadcastVersionAddr = this.findPattern(
				offsetLookups.patterns.x64.broadcastVersion.sig,
				offsetLookups.patterns.x64.broadcastVersion.patternOffset,
				offsetLookups.patterns.x64.broadcastVersion.addressOffset,
				false,
				true
			);
		} else {
			broadcastVersionAddr = this.findPattern(
				offsetLookups.patterns.x86.broadcastVersion.sig,
				offsetLookups.patterns.x86.broadcastVersion.patternOffset,
				offsetLookups.patterns.x86.broadcastVersion.addressOffset,
				false,
				true
			);
		}

		const broadcastVersion = Number.isFinite(broadcastVersionAddr)
			? this.readMemory<number>('int', this.gameAssembly!.modBaseAddr, broadcastVersionAddr)
			: -1;
		console.log('broadcastVersion: ', broadcastVersion);
		this.broadcastVersion = broadcastVersion;

		const versionLookup = offsetLookups.versions[broadcastVersion] ?? offsetLookups.versions['default'];
		this.offsetsVersion = versionLookup.offsetsVersion;
		this.offsets = await fetchOffsets(this.is_64bit, versionLookup.file, versionLookup.offsetsVersion);

		this.disableWriting = this.offsets.disableWriting;
		this.oldMeetingHud = this.offsets.oldMeetingHud;

		const innerNetClient = this.findPattern(
			this.offsets.signatures.innerNetClient.sig,
			this.offsets.signatures.innerNetClient.patternOffset,
			this.offsets.signatures.innerNetClient.addressOffset
		);

		const meetingHud = this.findPattern(
			this.offsets.signatures.meetingHud.sig,
			this.offsets.signatures.meetingHud.patternOffset,
			this.offsets.signatures.meetingHud.addressOffset
		);
		const gameData = this.findPattern(
			this.offsets.signatures.gameData.sig,
			this.offsets.signatures.gameData.patternOffset,
			this.offsets.signatures.gameData.addressOffset
		);
		const shipStatus = this.findPattern(
			this.offsets.signatures.shipStatus.sig,
			this.offsets.signatures.shipStatus.patternOffset,
			this.offsets.signatures.shipStatus.addressOffset
		);
		const miniGame = this.findPattern(
			this.offsets.signatures.miniGame.sig,
			this.offsets.signatures.miniGame.patternOffset,
			this.offsets.signatures.miniGame.addressOffset
		);

		const palette = this.findPattern(
			this.offsets.signatures.palette.sig,
			this.offsets.signatures.palette.patternOffset,
			this.offsets.signatures.palette.addressOffset
		);

		const playerControl = this.findPattern(
			this.offsets.signatures.playerControl.sig,
			this.offsets.signatures.playerControl.patternOffset,
			this.offsets.signatures.playerControl.addressOffset
		);
		if (this.offsets.newGameOptions) {
			const gameOptionsManager = this.findPattern(
				this.offsets.signatures.gameOptionsManager.sig,
				this.offsets.signatures.gameOptionsManager.patternOffset,
				this.offsets.signatures.gameOptionsManager.addressOffset
			);
			this.offsets.gameoptionsData[0] = this.patternResultOrFallback(
				gameOptionsManager,
				this.offsets.gameoptionsData[0]
			);
		} else {
			this.offsets.gameoptionsData[0] = this.patternResultOrFallback(playerControl, this.offsets.gameoptionsData[0]);
		}
		const originalOffsets = {
			innerNetClient: this.offsets.innerNetClient.base[0],
			meetingHud: this.offsets.meetingHud[0],
			gameData: this.offsets.allPlayersPtr[0],
			shipStatus: this.offsets.shipStatus[0],
			miniGame: this.offsets.miniGame[0],
			palette: this.offsets.palette[0],
			playerControl: playerControl,
		};
		this.offsets.palette[0] = this.patternResultOrFallback(palette, this.offsets.palette[0]);
		this.offsets.meetingHud[0] = this.resolveMeetingHudOffset(meetingHud, this.offsets.meetingHud[0]);
		this.offsets.allPlayersPtr[0] = this.patternResultOrFallback(gameData, this.offsets.allPlayersPtr[0]);
		this.offsets.innerNetClient.base[0] = this.patternResultOrFallback(
			innerNetClient,
			this.offsets.innerNetClient.base[0]
		);
		this.offsets.shipStatus[0] = this.patternResultOrFallback(shipStatus, this.offsets.shipStatus[0]);
		this.offsets.miniGame[0] = this.patternResultOrFallback(miniGame, this.offsets.miniGame[0]);
		this.initPatternDebug = [
			`inc=${this.formatPatternDebug(innerNetClient, originalOffsets.innerNetClient, this.offsets.innerNetClient.base[0])}`,
			`meet=${this.formatPatternDebug(meetingHud, originalOffsets.meetingHud, this.offsets.meetingHud[0])}`,
			`data=${this.formatPatternDebug(gameData, originalOffsets.gameData, this.offsets.allPlayersPtr[0])}`,
			`ship=${this.formatPatternDebug(shipStatus, originalOffsets.shipStatus, this.offsets.shipStatus[0])}`,
			`mini=${this.formatPatternDebug(miniGame, originalOffsets.miniGame, this.offsets.miniGame[0])}`,
			`pal=${this.formatPatternDebug(palette, originalOffsets.palette, this.offsets.palette[0])}`,
		].join(' ');
		if (!this.is_64bit) {
			this.offsets.connectFunc = this.findPattern(
				this.offsets.signatures.connectFunc.sig,
				this.offsets.signatures.connectFunc.patternOffset,
				this.offsets.signatures.connectFunc.addressOffset,
				true
			);
			this.offsets.fixedUpdateFunc = this.findPattern(
				this.offsets.signatures.fixedUpdateFunc.sig,
				this.offsets.signatures.fixedUpdateFunc.patternOffset,
				this.offsets.signatures.fixedUpdateFunc.addressOffset,
				false,
				true
			);
			this.offsets.showModStampFunc = this.findPattern(
				this.offsets.signatures.showModStamp.sig,
				this.offsets.signatures.showModStamp.patternOffset,
				this.offsets.signatures.showModStamp.addressOffset,
				false,
				true
			);
			this.offsets.modLateUpdateFunc = this.findPattern(
				this.offsets.signatures.modLateUpdate.sig,
				this.offsets.signatures.modLateUpdate.patternOffset,
				this.offsets.signatures.modLateUpdate.addressOffset,
				false,
				true
			);
		}
		this.colorsInitialized = false;

		this.PlayerStruct = new Struct();
		for (const member of this.offsets.player.struct) {
			if (member.type === 'SKIP' && member.skip) {
				this.PlayerStruct = this.PlayerStruct.addMember(Struct.TYPES.SKIP(member.skip), member.name);
			} else {
				this.PlayerStruct = this.PlayerStruct.addMember<unknown>(
					Struct.TYPES[member.type] as ValueType<unknown>,
					member.name
				);
			}
		}
		console.log(
			JSON.stringify(
				this.offsets,
				function (k, v) {
					if (v instanceof Array && k != 'struct') return JSON.stringify(v);
					return v;
				},
				2
			)
				.replace(/\\/g, '')
				.replace(/"\[/g, '[')
				.replace(/\]"/g, ']')
				.replace(/"\{/g, '{')
				.replace(/\}"/g, '}')
		);
		this.initializeWrites();
	}

	initializeWrites(): void {
		if (this.is_64bit || !this.offsets || !this.amongUs || !this.gameAssembly || this.disableWriting || this.is_linux) {
			//not supported atm
			return;
		}

		// Shellcode to join games when u press join..
		const shellCodeAddr = virtualAllocEx(this.amongUs.handle, null, 0x60, 0x00001000 | 0x00002000, 0x40);
		const compareAddr = shellCodeAddr + 0x30;

		const compareAddr1 = (compareAddr & 0xff000000) >> 24;
		const compareAddr2 = (compareAddr & 0x00ff0000) >> 16;
		const compareAddr3 = (compareAddr & 0x0000ff00) >> 8;
		const compareAddr4 = compareAddr & 0x000000ff;

		//(DESTINATION_RVA - CURRENT_RVA (E9) - 5)
		const connectFunc = this.gameAssembly.modBaseAddr + this.offsets.connectFunc;
		const relativeConnectJMP = connectFunc - (shellCodeAddr + 0x18) - 0x4;

		const fixedUpdateFunc = this.gameAssembly!.modBaseAddr + this.offsets.fixedUpdateFunc;
		const relativefixedJMP = fixedUpdateFunc + 0x5 - (shellCodeAddr + 0x24) - 0x4;

		const relativeShellJMP = shellCodeAddr - (fixedUpdateFunc + 0x1) - 0x4;

		const shellcode = [
			0x80, // cmp byte ptr [ShellcodeAddr + 0x30], 0x0,
			0x3d,
			compareAddr4, // 0x0
			compareAddr3, // 0x0
			compareAddr2, // 0xA3
			compareAddr1, // 0x0
			0x00,
			0x74, // je 0x13
			0x13,
			0xc6, // mov byte ptr [ShellcodeAddr + 0x30], 0x00
			0x05,
			compareAddr4, // 0x0
			compareAddr3, // 0x0
			compareAddr2, // 0xA3
			compareAddr1, // 0x0
			0x00, // write 0x0
			0xc7, // mov [ebp - 0x4], 0x1
			0x45,
			0xfc,
			0x01,
			0x00,
			0x00,
			0x00,
			0xe9, // jmp innerNet.InnerNetClient.Connect
			relativeConnectJMP & 0x000000ff,
			(relativeConnectJMP & 0x0000ff00) >> 8,
			(relativeConnectJMP & 0x00ff0000) >> 16,
			(relativeConnectJMP & 0xff000000) >> 24,
			0x55, // original 5 bytes && (je 0x13 endpoint)
			0x8b,
			0xec,
			0x56,
			0x8b,
			0x75,
			0x08,
			0xe9, // jmp innerNet.InnerNetClient.FixedUpdate + 0x5
			relativefixedJMP & 0x000000ff,
			(relativefixedJMP & 0x0000ff00) >> 8,
			(relativefixedJMP & 0x00ff0000) >> 16,
			(relativefixedJMP & 0xff000000) >> 24,
		];

		const shellcodeJMP = [
			// jmp ShellcodeRelativeAddress
			0xe9,
			relativeShellJMP & 0x000000ff,
			(relativeShellJMP & 0x0000ff00) >> 8,
			(relativeShellJMP & 0x00ff0000) >> 16,
			(relativeShellJMP & 0xff000000) >> 24,
		];

		//MMOnline
		this.writeString(shellCodeAddr + 0x70, 'OnlineGame');
		this.writeString(shellCodeAddr + 0x95, 'MMOnline');

		this.writeString(shellCodeAddr + 0xd5, 'Ping: {0}ms');

		writeBuffer(this.amongUs!.handle, shellCodeAddr, Buffer.from(shellcode));
		writeBuffer(this.amongUs!.handle, fixedUpdateFunc, Buffer.from(shellcodeJMP));

		this.shellcodeAddr = shellCodeAddr;
		this.writtenPingMessage = false;
		this.initializedWrite = true;
	}

	writeString(address: number, text: string): void {
		const innerNetClient = this.readMemory<number>(
			'ptr',
			this.gameAssembly!.modBaseAddr,
			this.offsets!.innerNetClient.base
		);
		const stringBase = this.readMemory<number>('int', innerNetClient, [0x80, 0x0]); // mainMenuScene just a random string where we can base our string off

		const connectionString = [
			stringBase & 0x000000ff,
			(stringBase & 0x0000ff00) >> 8,
			(stringBase & 0x00ff0000) >> 16,
			(stringBase & 0xff000000) >> 24,
			0x00,
			0x00,
			0x00,
			0x00,
			text.length, // length
			0x00,
			0x00,
			0x00,
		];
		for (let index = 0; index < text.length; index++) {
			connectionString.push(text.charCodeAt(index));
			connectionString.push(0x0);
		}
		writeBuffer(this.amongUs!.handle, address, Buffer.from(connectionString));
	}
	skipPingMessage = 25;
	fixPingMessage() {
		if (
			!this.offsets ||
			!this.gameAssembly ||
			!this.initializedWrite ||
			this.writtenPingMessage ||
			this.skipPingMessage-- > 0
		) {
			return;
		}
		// Super New Roles also draws in the top-left corner. Keep BetterCrewLink's
		// injected mod stamp disabled so it does not cover the mod's own logo.
		writeMemory(this.amongUs!.handle, this.shellcodeAddr + 0x44, 0, 'int32');

		this.skipPingMessage = 25;
		this.writtenPingMessage = true;
		for (let index = 0; index < 3; index++) {
			const stringOffset = this.findPattern(
				this.offsets.signatures.pingMessageString.sig,
				this.offsets.signatures.pingMessageString.patternOffset,
				this.offsets.signatures.pingMessageString.addressOffset,
				false,
				false,
				index
			);
			const stringPtr = this.readMemory<number>('int', this.gameAssembly.modBaseAddr, stringOffset);
			const pingstring = this.readString(stringPtr);
			if (pingstring.includes('Ping') || pingstring.includes('<color=#BA68C8')) {
				writeMemory(
					this.amongUs!.handle,
					this.gameAssembly!.modBaseAddr + stringOffset,
					this.shellcodeAddr + 0xd5,
					'int32'
				);
				break;
			}
		}
	}

	joinGame(_code: string, _server: string): boolean {
		return false;
		// if (
		// 	!this.amongUs ||
		// 	!this.initializedWrite ||
		// 	server.length > 15 ||
		// 	!this.offsets ||
		// 	this.is_64bit
		// 	// || this.loadedMod.id === 'POLUS_GG'
		// ) {
		// 	return false;
		// }
		// const innerNetClient = this.readMemory<number>(
		// 	'ptr',
		// 	this.gameAssembly!.modBaseAddr,
		// 	this.offsets!.innerNetClient.base
		// );
		// this.writeString(this.shellcodeAddr + 0x40, server);
		// writeMemory(
		// 	this.amongUs.handle,
		// 	innerNetClient + this.offsets.innerNetClient.networkAddress,
		// 	this.shellcodeAddr + 0x40,
		// 	'int32'
		// );
		// writeMemory(
		// 	this.amongUs.handle,
		// 	innerNetClient + this.offsets.innerNetClient.onlineScene,
		// 	this.shellcodeAddr + 0x70,
		// 	'int32'
		// );
		// writeMemory(
		// 	this.amongUs.handle,
		// 	innerNetClient + this.offsets.innerNetClient.mainMenuScene,
		// 	this.shellcodeAddr + 0x95,
		// 	'int32'
		// );
		// writeMemory(this.amongUs.handle, innerNetClient + this.offsets.innerNetClient.networkPort, 22023, 'int32');
		// writeMemory(this.amongUs.handle, innerNetClient + this.offsets.innerNetClient.gameMode, 1, 'int32');
		// writeMemory(
		// 	this.amongUs.handle,
		// 	innerNetClient + this.offsets.innerNetClient.gameId,
		// 	this.gameCodeToInt(code),
		// 	'int32'
		// );
		// writeMemory(this.amongUs.handle, this.shellcodeAddr + 0x30, 1, 'int32'); // call connect function
		// return true;
	}

	loadColors(): void {
		if (this.colorsInitialized) {
			return;
		}
		const palletePtr = this.readMemory<number>('ptr', this.gameAssembly!.modBaseAddr, this.offsets!.palette);
		const PlayerColorsPtr = this.readMemory<number>('ptr', palletePtr, this.offsets!.palette_playercolor);
		const ShadowColorsPtr = this.readMemory<number>('ptr', palletePtr, this.offsets!.palette_shadowColor);

		const colorLength = this.readMemory<number>('int', ShadowColorsPtr, this.offsets!.playerCount);
		console.log('Initializecolors', colorLength, this.loadedMod.id);

		const isNoS = this.loadedMod.id === 'NoS';
		const waitsForModdedPalette = this.loadedMod.id === 'THE_OTHER_ROLES';
		const maxColorLength = isNoS ? MAX_NOS_PLAYER_COLORS : MAX_PLAYER_COLORS;
		if (
			!colorLength ||
			colorLength <= 0 ||
			colorLength > maxColorLength ||
			(waitsForModdedPalette && colorLength <= VANILLA_COLOR_COUNT)
		) {
			return;
		}

		this.rainbowColor = -9999;
		const playercolors = [];
		for (let i = 0; i < colorLength; i++) {
			const playerColor = this.readMemory<number>('uint32', PlayerColorsPtr, [this.offsets!.playerAddrPtr + i * 0x4]);
			const shadowColor = this.readMemory<number>('uint32', ShadowColorsPtr, [this.offsets!.playerAddrPtr + i * 0x4]);
			if (i == 0 && playerColor != VANILLA_RED_COLOR && !isNoS) {
				return;
			}
			if (playerColor === 4278190080) {
				this.rainbowColor = i;
			}
			//4278190080
			playercolors[i] = [numberToColorHex(playerColor), numberToColorHex(shadowColor)];
		}
		this.colorsInitialized = colorLength > 0;
		this.playercolors = playercolors;
		try {
			GenerateAvatars(playercolors)
				.then(() => {
					if (this.playercolors !== playercolors) return;
					console.log('done generate');
					this.sendIPC(IpcOverlayMessages.NOTIFY_PLAYERCOLORS_CHANGED, playercolors);
				})
				.catch((e) => {
					if (this.playercolors === playercolors) this.colorsInitialized = false;
					console.error(e);
				});
		} catch {
			/* Empty block */
		}
	}

	isX64Version(): boolean {
		if (!this.amongUs || !this.gameAssembly) return false;

		const optionalHeader_offset = readMemoryRaw<number>(
			this.amongUs.handle,
			this.gameAssembly.modBaseAddr + 0x3c,
			'uint32'
		);
		const optionalHeader_magic = readMemoryRaw<number>(
			this.amongUs.handle,
			this.gameAssembly.modBaseAddr + optionalHeader_offset + 0x18,
			'short'
		);
		//	console.log(optionalHeader_magic, 'optionalHeader_magic');
		return optionalHeader_magic === 0x20b;
	}

	readMemory<T>(dataType: DataType, address: number, offsets?: number[] | number, defaultParam?: T): T {
		if (!this.amongUs) return defaultParam as T;
		if (address === 0) return defaultParam as T;
		dataType = dataType == 'pointer' || dataType == 'ptr' ? (this.is_64bit ? 'uint64' : 'uint32') : dataType;
		if (typeof offsets === 'number') {
			offsets = [offsets];
		}
		const { address: addr, last } = this.offsetAddress(address, offsets || []);
		if (addr === 0) return defaultParam as T;
		return readMemoryRaw<T>(this.amongUs.handle, addr + last, dataType);
	}

	normalizeMapType(value: number | undefined): MapType {
		return value !== undefined && MapType[value] !== undefined ? value : MapType.UNKNOWN;
	}

	offsetAddress(address: number, offsets: number[]): { address: number; last: number } {
		if (!this.amongUs) throw 'Among Us not open? Weird error';
		address = this.is_64bit ? address : address;
		for (let i = 0; i < offsets.length - 1; i++) {
			address = readMemoryRaw<number>(this.amongUs.handle, address + offsets[i], this.is_64bit ? 'uint64' : 'uint32');

			if (address == 0) break;
		}
		const last = offsets.length > 0 ? offsets[offsets.length - 1] : 0;
		return { address, last };
	}

	readString(address: number, maxLength = 50): string {
		try {
			if (!address || !this.amongUs) {
				return '';
			}
			const length = Math.max(
				0,
				Math.min(readMemoryRaw<number>(this.amongUs.handle, address + (this.is_64bit ? 0x10 : 0x8), 'int'), maxLength)
			);
			// readMemoryRaw<number>(this.amongUs.handle, address + (this.is_64bit ? 0x10 : 0x8), 'int')
			const buffer = readBuffer(this.amongUs.handle, address + (this.is_64bit ? 0x14 : 0xc), length << 1);
			if (buffer) {
				return buffer.toString('utf16le').replace(/\0/g, '');
			} else {
				return '';
			}
		} catch {
			return '';
		}
	}

	readDictionary(
		address: number,
		maxLen: number,
		callback: (keyPtr: number, valPtr: number, index: number) => void
	): void {
		if (!address) return;
		const entries = this.readMemory<number>('ptr', address + (this.is_64bit ? 0x18 : 0xc), undefined, 0);
		let len = this.readMemory<number>('uint32', address + (this.is_64bit ? 0x20 : 0x10), undefined, 0);
		if (!entries || !len) return;

		len = len > maxLen ? maxLen : len;

		for (let i = 0; i < len; i++) {
			const offset = entries + ((this.is_64bit ? 0x20 : 0x10) + i * (this.is_64bit ? 0x18 : 0x10));
			callback(offset, offset + (this.is_64bit ? 0x10 : 0xc), i);
		}
	}

	findPattern(
		signature: string,
		patternOffset = 0x1,
		addressOffset = 0x0,
		relative = false,
		getLocation = false,
		skip = 0
	): number {
		if (!this.amongUs || !this.gameAssembly) return 0x0;
		const instruction_location = this.is_linux
			? (findLinuxGamePattern(this.linuxGameCode, signature, skip) ?? NaN) + patternOffset
			: findPatternRaw(this.amongUs.handle, 'GameAssembly.dll', signature, 0x2, patternOffset, 0x0, skip);
		if (!Number.isFinite(instruction_location)) return NaN;
		if (getLocation) {
			return instruction_location + addressOffset;
		}
		const offsetAddr = this.readMemory<number>('int', this.gameAssembly.modBaseAddr, [instruction_location]);

		return this.is_64bit || relative
			? offsetAddr + instruction_location + addressOffset
			: offsetAddr - this.gameAssembly.modBaseAddr;
	}

	private patternResultOrFallback(value: number, fallback: number): number {
		return Number.isFinite(value) && value > 0 ? value : fallback;
	}

	private resolveMeetingHudOffset(patternValue: number, fallback: number): number {
		if (Number.isFinite(patternValue) && patternValue > 0) {
			return patternValue;
		}
		if (this.is_64bit) {
			return fallback;
		}
		return KNOWN_X86_MEETING_HUD_TYPEINFO_OFFSETS[0] || fallback;
	}

	private formatPatternDebug(value: number, fallback: number, applied: number): string {
		const raw = Number.isFinite(value) ? value : -1;
		return `${raw}>${applied}${applied === fallback && raw !== fallback ? 'f' : ''}`;
	}

	IntToGameCode(input: number): string {
		if (!input || input === 0) return '';
		else if (input <= -1000) return this.IntToGameCodeV2Impl(input);
		else if (input > 0) return this.IntToGameCodeV1Impl(input);
		else return '';
	}

	IntToGameCodeV1Impl(input: number): string {
		const buf = Buffer.alloc(4);
		buf.writeInt32LE(input, 0);
		return buf.toString();
	}

	IntToGameCodeV2Impl(input: number): string {
		const V2 = 'QWXRTYLPESDFGHUJKZOCVBINMA';
		const a = input & 0x3ff;
		const b = (input >> 10) & 0xfffff;
		return [
			V2[Math.floor(a % 26)],
			V2[Math.floor(a / 26)],
			V2[Math.floor(b % 26)],
			V2[Math.floor((b / 26) % 26)],
			V2[Math.floor((b / 676) % 26)],
			V2[Math.floor((b / 17576) % 26)],
		].join('');
	}

	gameCodeToInt(code: string): number {
		return code.length === 4 ? this.gameCodeToIntV1Impl(code) : this.gameCodeToIntV2Impl(code);
	}

	gameCodeToIntV1Impl(code: string): number {
		const buf = Buffer.alloc(4);
		buf.write(code);
		return buf.readInt32LE(0);
	}

	gameCodeToIntV2Impl(code: string): number {
		const V2Map = [25, 21, 19, 10, 8, 11, 12, 13, 22, 15, 16, 6, 24, 23, 18, 7, 0, 3, 9, 4, 14, 20, 1, 2, 5, 17];
		const a = V2Map[code.charCodeAt(0) - 65];
		const b = V2Map[code.charCodeAt(1) - 65];
		const c = V2Map[code.charCodeAt(2) - 65];
		const d = V2Map[code.charCodeAt(3) - 65];
		const e = V2Map[code.charCodeAt(4) - 65];
		const f = V2Map[code.charCodeAt(5) - 65];
		const one = (a + 26 * b) & 0x3ff;
		const two = c + 26 * (d + 26 * (e + 26 * f));
		return one | ((two << 10) & 0x3ffffc00) | 0x80000000;
	}

	hashCode(s: string): number {
		let h = 0;
		for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
		return h;
	}

	formatRoleLabel(player?: Player): string {
		if (!player) return 'unknown';
		if (player.isImpostor) return 'Impostor';
		if (player.isThirdParty) return `ThirdParty(${player.roleTeam})`;
		return 'Crewmate';
	}

	private readPosition(
		objectPtr: number,
		xOffsets: number[],
		yOffsets: number[]
	): { x: number; y: number } | undefined {
		if (
			!this.amongUs ||
			!xOffsets.length ||
			xOffsets.length !== yOffsets.length ||
			yOffsets[yOffsets.length - 1] !== xOffsets[xOffsets.length - 1] + 4 ||
			!xOffsets.slice(0, -1).every((offset, index) => offset === yOffsets[index])
		)
			return undefined;
		const { address, last } = this.offsetAddress(objectPtr, xOffsets);
		if (address === 0) return undefined;
		const buffer = readBuffer(this.amongUs.handle, address + last, 8);
		if (buffer.length < 8) return undefined;
		return { x: buffer.readFloatLE(0), y: buffer.readFloatLE(4) };
	}

	parsePlayer(ptr: number, buffer: Buffer, LocalclientId = -1): Player | undefined {
		if (!this.PlayerStruct || !this.offsets) return undefined;

		const { data } = this.PlayerStruct.report<PlayerReport>(buffer as unknown as BufferSource, 0, {});

		if (this.is_64bit) {
			const pointer = (name: string): number => {
				const offset = this.PlayerStruct!.getOffsetByName(name);
				return offset >= 0 && offset + 8 <= buffer.length
					? Number(buffer.readBigUInt64LE(offset))
					: this.readMemory<number>('pointer', ptr, [offset]);
			};
			data.objectPtr = pointer('objectPtr');
			data.outfitsPtr = pointer('outfitsPtr');
			data.taskPtr = pointer('taskPtr');
			data.rolePtr = pointer('rolePtr');

			if (Object.prototype.hasOwnProperty.call(data, 'friendCode')) {
				data.friendCode = pointer('friendCode');
				data.puid = pointer('puid');
			}
		}
		if (data.objectPtr === 0) {
			return undefined;
		}
		const clientId = Object.prototype.hasOwnProperty.call(data, 'clientId')
			? data.clientId
			: this.readMemory<number>('uint32', data.objectPtr, this.offsets.player.clientId);
		const isLocal = clientId === LocalclientId && data.disconnected === 0;

		const positionOffsets = isLocal
			? [this.offsets.player.localX, this.offsets.player.localY]
			: [this.offsets.player.remoteX, this.offsets.player.remoteY];

		const position = this.amongUs
			? this.readPosition(data.objectPtr, positionOffsets[0], positionOffsets[1])
			: undefined;
		let x = position?.x ?? this.readMemory<number>('float', data.objectPtr, positionOffsets[0]);
		let y = position?.y ?? this.readMemory<number>('float', data.objectPtr, positionOffsets[1]);
		const currentOutfit = this.readMemory<number>('uint32', data.objectPtr, this.offsets.player.currentOutfit);
		const isDummy = this.readMemory<boolean>('boolean', data.objectPtr, this.offsets.player.isDummy);
		const friendCode = this.readString(data.friendCode);
		const playerUid = this.readString(data.puid);
		const playerIdentifier = playerUid || (clientId === undefined ? '' : clientId.toString());

		let name = 'error';
		let shiftedColor = -1;
		let currentName = '';
		let currentColor = -1;
		let currentHat = '';
		let currentSkin = '';
		let currentVisor = '';
		let hasCurrentOutfit = false;
		if (Object.prototype.hasOwnProperty.call(data, 'name')) {
			name = this.readString(data.name, 1000).split(/<.*?>/).join('');
		} else {
			this.readDictionary(data.outfitsPtr, 12, (k, v) => {
				const key = this.readMemory<number>('int32', k);
				const val = this.readMemory<number>('ptr', v);
				if (key === 0) {
					const namePtr = this.readMemory<number>('pointer', val, this.offsets!.player.outfit.playerName); // 0x40
					data.color = this.readMemory<number>('uint32', val, this.offsets!.player.outfit.colorId); // 0x14
					name = this.readString(namePtr, 1000).split(/<.*?>/).join('');
					data.hat = this.readString(this.readMemory<number>('ptr', val, this.offsets!.player.outfit.hatId), 500);
					data.skin = this.readString(this.readMemory<number>('ptr', val, this.offsets!.player.outfit.skinId), 500);
					data.visor = this.readString(this.readMemory<number>('ptr', val, this.offsets!.player.outfit.visorId), 500);
					if (currentOutfit == 0 || currentOutfit > 10) return;
				} else if (key === currentOutfit) {
					const currentNamePtr = this.readMemory<number>('pointer', val, this.offsets!.player.outfit.playerName); // 0x40
					currentName = this.readString(currentNamePtr, 1000).split(/<.*?>/).join('');
					currentColor = this.readMemory<number>('uint32', val, this.offsets!.player.outfit.colorId); // 0x14
					currentHat = this.readString(this.readMemory<number>('ptr', val, this.offsets!.player.outfit.hatId), 500);
					currentSkin = this.readString(this.readMemory<number>('ptr', val, this.offsets!.player.outfit.skinId), 500);
					currentVisor = this.readString(this.readMemory<number>('ptr', val, this.offsets!.player.outfit.visorId), 500);
					shiftedColor = currentColor;
					hasCurrentOutfit = true;
				}
			});

			const roleTeam = this.readMemory<number>('uint32', data.rolePtr, this.offsets!.player.roleTeam);
			data.impostor = roleTeam;
		}
		name = name.split(/<.*?>/).join('');
		// SNR can assign cosmetic colors outside the palette exposed by Among Us.
		const invalidColor =
			this.loadedMod.id !== 'SUPER_NEW_ROLES' && (data.color < 0 || data.color > this.playercolors.length);
		let bugged = false;
		if (x === undefined || y === undefined || data.disconnected != 0 || invalidColor) {
			x = 9999;
			y = 9999;
			bugged = true;
		}

		const x_round = parseFloat(x?.toFixed(4));
		const y_round = parseFloat(y?.toFixed(4));

		const roleName = this.formatRoleLabel({
			roleTeam: data.impostor,
			isImpostor: data.impostor == 1,
			isThirdParty: data.impostor != 0 && data.impostor != 1,
		} as Player);
		const nameHash = this.hashCode(name);
		const playerConfigId = playerUid ? this.hashCode(playerUid) : nameHash;
		const colorId = data.color === this.rainbowColor ? RainbowColorId : data.color;
		const visibleColorId = currentColor === this.rainbowColor ? RainbowColorId : currentColor;
		const hasDisplayOutfit = currentOutfit > 0 && currentOutfit <= 10 && hasCurrentOutfit;
		const appearanceName = currentName || name;
		const appearanceColor = hasDisplayOutfit && visibleColorId >= 0 ? visibleColorId : colorId;
		const appearanceHat = hasDisplayOutfit ? currentHat : data.hat || '';
		const appearanceSkin = hasDisplayOutfit ? currentSkin : data.skin || '';
		const appearanceVisor = hasDisplayOutfit ? currentVisor : data.visor || '';
		return {
			ptr,
			id: data.id,
			clientId: clientId,
			name,
			nameHash,
			playerConfigId,
			friendCode,
			playerUid,
			playerIdentifier,
			colorId,
			hatId: data.hat ?? '',
			petId: data.pet,
			skinId: data.skin ?? '',
			visorId: data.visor ?? '',
			currentOutfit,
			appearanceName,
			appearanceColorId: appearanceColor,
			appearanceHatId: appearanceHat,
			appearanceSkinId: appearanceSkin,
			appearanceVisorId: appearanceVisor,
			appearanceId: `${appearanceColor}|${appearanceHat}|${appearanceSkin}|${appearanceVisor}`,
			disconnected: data.disconnected != 0,
			rolePtr: data.rolePtr,
			roleTeam: data.impostor,
			roleName,
			isImpostor: data.impostor == 1,
			isThirdParty: data.impostor != 0 && data.impostor != 1,
			isDead: data.dead == 1,
			taskPtr: data.taskPtr,
			objectPtr: data.objectPtr,
			shiftedColor,
			bugged,
			inVent: this.readMemory<number>('byte', data.objectPtr, this.offsets.player.inVent) > 0,
			isLocal,
			isDummy,
			x: Number.isFinite(x_round) ? x_round || x : 999,
			y: Number.isFinite(y_round) ? y_round || y : 999,
		};
	}

	private applySnrCosmeticAppearance(player: Player, state: GameState): void {
		if (this.loadedMod.id !== 'SUPER_NEW_ROLES') return;
		const key = player.playerIdentifier || String(player.clientId);
		if (state === GameState.LOBBY && player.currentOutfit > 0 && player.currentOutfit <= 10) {
			const cached = this.snrCosmeticAppearances.get(key) ?? { hat: '', skin: '', visor: '' };
			if (player.appearanceHatId.startsWith('Modded_') && cached.hat !== player.appearanceHatId) {
				cached.hat = player.appearanceHatId;
				console.log('[SNR cosmetics] Hat:', player.appearanceHatId);
			}
			if (player.appearanceSkinId.startsWith('Modded_')) cached.skin = player.appearanceSkinId;
			if (player.appearanceVisorId.startsWith('Modded_')) cached.visor = player.appearanceVisorId;
			this.snrCosmeticAppearances.set(key, cached);
		}

		if (player.currentOutfit !== 0) return;
		const cached = this.snrCosmeticAppearances.get(key);
		if (!cached) return;
		if (cached.hat) player.appearanceHatId = cached.hat;
		if (cached.skin) player.appearanceSkinId = cached.skin;
		if (cached.visor) player.appearanceVisorId = cached.visor;
		player.appearanceId = `${player.appearanceColorId}|${player.appearanceHatId}|${player.appearanceSkinId}|${player.appearanceVisorId}`;
	}
}
