import { voiceJammingFor } from '../../common/VoiceJammingState';
import { isTanukiSpeechMuted } from '../../common/tanukiAddon';
import { HostVoiceAdmission } from '../HostVoiceAdmission';
import { RemoteVoiceRoleInput, voiceRoleIdentity } from '../../common/RemoteVoiceRole';
import packageJson from '../../../package.json';
import { compareAppVersions, mismatchedAppVersions, requiredAppVersion } from '../../common/appVersion';
import { AmongUsState, ClientBoolMap, GameState, numberStringMap, Player } from '../../common/AmongUsState';
import { MapType } from '../../common/AmongusMap';
import { GameInfo } from '../../common/GameInfo';
import { ILobbySettings, ISettings, playerConfigMap } from '../../common/ISettings';
import { isLiteRuntime } from '../../common/appVariant';
import { voiceHearingDistance } from './spatialAudio';
import { IpcMessages, IpcOverlayMessages, IpcRendererMessages } from '../../common/ipc-messages';
import type { SteamDeckVoiceState } from '../../common/steamDeckLobby';
import { ObsVoiceState } from '../../common/ObsOverlay';
import { DEFAULT_PLAYERCOLORS } from '../../common/playerColors';
import {
	canHearNosImpostorRadio,
	canHearNosJackalRadio,
	isNosRadioData,
	nosDisplayColor,
	canUseNosRadio,
	canReceiveNosRadio,
} from '../../common/NosSnapshot';
import { HeldNosRadio, NOS_IMPOSTOR_RADIO_KIND, resolveNosRadioKind, isNosRadioEnabled } from '../../common/nosRadio';
import { VoiceState } from '../../common/AmongUsState';
import { isTohRole, isTohRoleCatalog, TohRole } from '../../common/TohRole';
import {
	isPlayerImpostor,
	withImpostorClassification,
	isTohImpostorEntries,
	TohImpostorEntry,
} from '../../common/Impostor';
import { ipcRenderer } from '../lib/electron-bridge';
import { TypedEmitter } from '../lib/TypedEmitter';
import SettingsStore from '../settings/SettingsStore';
import { gameStore } from '../state/gameStore';
import { AudioController } from './AudioController';
import { ConnectionController } from './ConnectionController';
import { MobileCosmetics } from './MobileCosmetics';
import { ObsSkinAssets, obsAppearance } from './ObsSkinAssets';
import { ObsDiscordAvatars } from './ObsDiscordAvatars';
import { ObsOutfits } from './ObsOutfits';
import { defaultLobbySettings, VoiceSnapshot } from './types';
import { isToh4eHostName } from '../../common/Mods';
import { isSnrJackalTeam } from '../../common/SnrRole';
// @ts-ignore
import radioOnSound from '../../../static/sounds/radio_on.wav';

interface HostInfo {
	map: MapType;
	gamestate: GameState;
	code: string;
	hostId: number;
	parsedHostId: number;
	isHost: boolean;
	serverHostId: number;
}

interface VoiceControllerEvents extends Record<string, unknown[]> {
	change: [];
}

const radioOnAudio = new Audio();
radioOnAudio.src = radioOnSound;
radioOnAudio.volume = 0.02;

const OVERLAY_VOICE_KEYS: (keyof VoiceSnapshot)[] = [
	'otherTalking',
	'cloneTalking',
	'otherDead',
	'socketClients',
	'playerSocketIds',
	'audioConnected',
	'talking',
	'muted',
	'deafened',
	'impostorRadioClientId',
	'impostorRadioClientIds',
];

// Host packets expire after five seconds on clients. Refresh reliable peer data
// with enough margin for a delayed frame without flooding every peer each second.
const TOH_SYNC_REFRESH_MS = 3000;

const EMPTY_SNAPSHOT: VoiceSnapshot = {
	remoteVoiceCode: '',
	remoteVoiceConnected: false,
	connected: false,
	error: '',
	versionWarning: '',
	talking: false,
	muted: false,
	deafened: false,
	otherTalking: {},
	cloneTalking: {},
	otherDead: {},
	socketClients: {},
	playerSocketIds: {},
	audioConnected: {},
	connectionQuality: {},
	impostorRadioClientId: -1,
	impostorRadioClientIds: [],
	activeLobbySettings: null,
	hostId: 0,
	toh4eLobby: false,
	tohRole: null,
	tohRoleCatalog: [],
	tohGameStartNames: {},
	nosRadiosByPlayer: {},
};

function emptyHost(): HostInfo {
	return {
		map: MapType.UNKNOWN,
		gamestate: GameState.UNKNOWN,
		code: 'MENU',
		hostId: 0,
		parsedHostId: 0,
		isHost: false,
		serverHostId: 0,
	};
}

function emptyPrev() {
	return {
		lobbyCode: '',
		gameState: GameState.UNKNOWN,
		isHost: false,
		playerId: -1,
		clientId: -1,
		playerName: '',
		vadHidden: false,
		playerCount: -1,
		publicLobbyTitle: '',
		publicLobbyLanguage: '',
		publicLobbyOn: false,
		publicLobbyGameState: GameState.UNKNOWN,
		pushToTalkMode: -1,
		microphoneGain: -1,
		micSensitivity: -1,
		speaker: '',
		inputSignature: '',
		serverURL: '',
		myLobbySettings: null as ILobbySettings | null,
		lobbySettingsLobby: null as string | null,
		lobbySettingsHosted: false,
		deckHostPeer: undefined as string | undefined,
		gameOpen: false,
		gameInfo: '',
		versionWarningInputs: '',
		obsPayload: '',
		obsSentAt: 0,
		toh4eLobby: false,
		tohRole: null,
		tohRoleSentSignatures: {} as Record<number, string>,
		tohLobbySentSignature: '',
		tohLobbySentAt: 0,
		tohSession: '',
		tohRoleSentAt: {} as Record<number, number>,
		tohRosterSentSignature: '',
		nosRadioSession: '',
		nosRadioSentSignature: '',
		nosRadioSentAt: 0,
	};
}

export class VoiceController extends TypedEmitter<VoiceControllerEvents> {
	private readonly remoteVoice = new RemoteVoiceRoleInput();
	private readonly hostVoiceAdmission = new HostVoiceAdmission();
	private remoteSourceSentAt = 0;
	private remoteVoiceTimer?: ReturnType<typeof setInterval>;
	private readonly audio = new AudioController();
	private readonly connection = new ConnectionController();
	private readonly mobileCosmetics = new MobileCosmetics();
	private readonly obsSkinAssets = new ObsSkinAssets();
	readonly obsDiscord = new ObsDiscordAvatars();
	private readonly obsOutfits = new ObsOutfits();

	private started = false;
	private startToken = 0;
	private snapshot: VoiceSnapshot = EMPTY_SNAPSHOT;
	private unsubscribers: (() => void)[] = [];
	private audioUnsubscribers: (() => void)[] = [];
	private connectionUnsubscribers: (() => void)[] = [];

	private peerVersions: Record<string, string> = {};
	private versionSentAt = 0;
	private versionSession = '';
	private otherVAD: ClientBoolMap = {};
	private localTalking = false;
	private playerConfigs: playerConfigMap = {};
	private impostorRadioPressed = false;
	private radioLobbyCode = '';
	private readonly heldNosRadio = new HeldNosRadio();
	private activeNosRadioKind?: number;
	private nosRadioKinds: Record<number, number | undefined> = {};
	private nosPseudocideReports: Record<number, { clientId: number; active: boolean; receivedAt: number }> = {};
	private nosPseudocideSession = '';
	private nosPseudocideSent?: boolean;
	private nosPseudocideSentAt = 0;
	private radioStatusVersion = 0;
	private radioStatusVersions: Record<number, number> = {};
	private lastRadioStatusSentAt = 0;
	private tohRoleOverride: TohRole | null = null;
	private tohRoleReceivedAt = 0;
	private tohCatalogReceivedAt = 0;
	private tohImpostors: TohImpostorEntry[] = [];
	private tohLobbyNames: numberStringMap = {};

	private host: HostInfo = emptyHost();

	private prev = emptyPrev();

	private get activeLobbySettings(): ILobbySettings {
		return this.snapshot.activeLobbySettings ?? defaultLobbySettings;
	}

	getSnapshot = (): VoiceSnapshot => this.snapshot;

	/** The same host-derived MOD/role state is used by audio, settings and diagnostics. */
	getEffectiveGameState(state: AmongUsState): AmongUsState {
		if (state.mod === 'NoS') {
			const now = Date.now();
			const players = state.players?.map((player) => {
				const report = this.nosPseudocideReports[player.id];
				const active = player.isLocal
					? state.nosLocalIsPseudocide
					: report?.clientId === player.clientId && now - report.receivedAt < 10000
						? report.active
						: undefined;
				return player.nosIsPseudocide === active ? player : { ...player, nosIsPseudocide: active };
			});
			return players?.some((player, index) => player !== state.players[index]) ? { ...state, players } : state;
		}
		if (!this.snapshot.toh4eLobby && state.mod !== 'TOH4E') return state;
		return {
			...state,
			mod: 'TOH4E',
			tohRoleCatalog: this.host.isHost ? state.tohRoleCatalog : this.snapshot.tohRoleCatalog,
			players: state.players?.map((player) => {
				const fixedName = this.snapshot.tohGameStartNames[player.clientId];
				const namedPlayer = fixedName ? { ...player, name: fixedName, appearanceName: fixedName } : player;
				if (this.host.isHost) return withImpostorClassification('TOH4E', namedPlayer);
				const fresh = this.tohRoleOverride !== null && Date.now() - this.tohRoleReceivedAt <= 5000;
				const entry = fresh
					? this.tohImpostors?.find((value) => value.playerId === player.id && value.clientId === player.clientId)
					: undefined;
				const role = fresh ? this.tohRoleOverride : null;
				const effectivePlayer = { ...namedPlayer, tohImpostor: entry?.isImpostor };
				if (!player.isLocal) return withImpostorClassification('TOH4E', effectivePlayer);
				return withImpostorClassification('TOH4E', {
					...effectivePlayer,
					tohRole: role ?? undefined,
					roleName: role?.roleName ? `TOH4E: ${role.roleName}` : 'TOH4E役職未取得（ホストからの受信待ち）',
				});
			}),
			...(state.debug && !this.host.isHost
				? {
						debug: {
							...state.debug,
							tohRoleStatus: this.tohRoleOverride
								? 'TOH4E役職取得済み／取得元: ホストのベタクル'
								: 'TOH4E役職未取得（ホストからの受信待ち）',
						},
					}
				: {}),
		};
	}

	subscribe = (listener: () => void): (() => void) => this.on('change', listener);

	get running(): boolean {
		return this.started;
	}

	async start(): Promise<void> {
		if (this.started) return;
		this.started = true;
		const token = ++this.startToken;

		const settings = SettingsStore.store;
		this.playerConfigs = settings.playerConfigMap;
		this.prev.pushToTalkMode = settings.pushToTalkMode;
		this.prev.microphoneGain = settings.microphoneGain;
		this.prev.micSensitivity = settings.micSensitivity;
		this.prev.speaker = settings.speaker;
		this.prev.inputSignature = VoiceController.inputSignature(settings);
		this.prev.serverURL = settings.serverURL;
		this.prev.myLobbySettings = settings.myLobbySettings;
		this.patch({ activeLobbySettings: settings.myLobbySettings ?? defaultLobbySettings, error: '' });

		this.wireAudio();
		this.wireConnection();

		try {
			await this.audio.start();
		} catch {
			if (token === this.startToken) this.teardown(true);
			return;
		}
		if (!this.started || token !== this.startToken) return;

		const stream = this.audio.outboundStream;
		if (!stream) {
			this.teardown(true);
			return;
		}

		this.connection.setOutboundAudioEnabled(this.audio.outboundAudioEnabled);
		this.connection.start(settings.serverURL, stream);

		this.unsubscribers.push(gameStore.subscribe(() => this.onGameStore()));
		const onSettings = (next: ISettings) => this.onSettings(next);
		SettingsStore.onDidAnyChange(onSettings);
		this.unsubscribers.push(() => SettingsStore.offDidAnyChange(onSettings));

		ipcRenderer.on(IpcRendererMessages.IMPOSTOR_RADIO, this.onImpostorRadioKey);
		ipcRenderer.on(IpcRendererMessages.JACKAL_RADIO, this.onJackalRadioKey);
		this.unsubscribers.push(() => ipcRenderer.off(IpcRendererMessages.JACKAL_RADIO, this.onJackalRadioKey));
		this.unsubscribers.push(() => ipcRenderer.off(IpcRendererMessages.IMPOSTOR_RADIO, this.onImpostorRadioKey));
		if (this.deckControls) {
			ipcRenderer.on(IpcRendererMessages.REFRESH_VOICE, this.refreshVoice);
			this.unsubscribers.push(() => ipcRenderer.off(IpcRendererMessages.REFRESH_VOICE, this.refreshVoice));
			this.publishDeckVoiceState();
		}

		this.onGameStore();
	}

	stop(): void {
		if (!this.started) return;
		this.teardown();
	}

	private teardown(preserveError = false): void {
		this.started = false;
		this.startToken++;
		const lastError = this.snapshot.error;

		for (const unsubscribe of this.unsubscribers) unsubscribe();
		this.unsubscribers = [];

		this.disableRemoteVoice();
		this.connection.stop();
		this.mobileCosmetics.reset();
		this.obsSkinAssets.reset();
		this.obsDiscord.setSnapshot(undefined);
		this.obsOutfits.reset();
		this.audio.stop();
		this.unwireConnection();
		this.unwireAudio();

		this.otherVAD = {};
		this.localTalking = false;
		this.tohRoleOverride = null;
		this.tohRoleReceivedAt = 0;
		this.tohLobbyNames = {};
		this.impostorRadioPressed = false;
		this.radioLobbyCode = '';
		this.heldNosRadio.clear();
		this.activeNosRadioKind = undefined;
		this.audio.setLocalRadioPending(false);
		this.nosRadioKinds = {};
		this.radioStatusVersion = 0;
		this.radioStatusVersions = {};
		this.lastRadioStatusSentAt = 0;
		this.playerConfigs = {};
		this.peerVersions = {};
		this.versionSentAt = 0;
		this.versionSession = '';
		this.host = emptyHost();
		this.prev = emptyPrev();
		this.snapshot = preserveError && lastError ? { ...EMPTY_SNAPSHOT, error: lastError } : EMPTY_SNAPSHOT;
		this.emit('change');
		this.publishDeckVoiceState();
	}

	enableRemoteVoice = (): void => {
		const state = gameStore.getSnapshot().gameState;
		const identity = voiceRoleIdentity(
			state,
			state?.players.find((p) => p.isLocal)
		);
		if (!identity) return;
		this.disableRemoteVoice();
		this.remoteVoice.enable(identity, crypto.randomUUID().replace(/-/g, '').slice(0, 12));
		this.audio.setRemoteVoiceInput(true);
		this.patch({ remoteVoiceCode: this.remoteVoice.code, remoteVoiceConnected: false });
		this.remoteVoiceTimer = setInterval(() => {
			const game = gameStore.getSnapshot().gameState;
			this.remoteVoice.sync(
				voiceRoleIdentity(
					game,
					game?.players.find((p) => p.isLocal)
				)
			);
			if (!this.remoteVoice.code) {
				this.disableRemoteVoice();
				return;
			}
			this.patch({ remoteVoiceConnected: this.snapshot.connected && this.remoteVoice.connected });
			if (this.remoteVoice.pairedPeer && Date.now() - this.remoteSourceSentAt >= 750) {
				this.remoteSourceSentAt = Date.now();
				const me = game?.players.find((p) => p.isLocal);
				if (me)
					this.connection.signalTo(game.lobbyCode, {
						type: 'nos-voice-source',
						lobbyCode: game.lobbyCode,
						playerId: me.id,
						clientId: me.clientId,
						peerId: this.remoteVoice.pairedPeer,
					});
			}
		}, 250);
	};

	disableRemoteVoice = (): void => {
		const revocation = this.remoteVoice.revocation;
		if (revocation) {
			this.connection.signalTo(this.remoteVoice.pairedPeer, { type: 'nos-voice-role', ack: revocation });
			const player = gameStore.getSnapshot().gameState?.players.find((p) => p.isLocal);
			if (player)
				this.connection.emitId(
					player.id,
					player.clientId,
					player.friendCode,
					player.playerUid,
					player.playerIdentifier
				);
			if (this.connection.ownSocketId)
				this.connection.signalTo(revocation.lobbyCode, {
					type: 'nos-voice-source',
					lobbyCode: revocation.lobbyCode,
					playerId: revocation.playerId,
					clientId: revocation.clientId,
					peerId: this.connection.ownSocketId,
				});
		}
		if (this.remoteVoiceTimer) clearInterval(this.remoteVoiceTimer);
		this.remoteVoiceTimer = undefined;
		this.remoteVoice.clear();
		this.audio.setRemoteVoiceInput(false);
		this.patch({ remoteVoiceCode: '', remoteVoiceConnected: false });
	};

	toggleMute = (): void => this.audio.toggleMute();

	toggleDeafen = (): void => this.audio.toggleDeafen();

	private readonly deckControls = new URLSearchParams(window.location?.search).get('deckControls') === '1';

	private refreshVoice = (): void => this.reconnectToServer(SettingsStore.store.serverURL);

	private publishDeckVoiceState(): void {
		if (!this.deckControls) return;
		const { muted, deafened, connected } = this.snapshot;
		ipcRenderer.send(IpcMessages.STEAM_DECK_VOICE_STATE, {
			ready: this.started && !!this.audio.outboundStream,
			muted,
			deafened,
			connected,
			lobbyCode: this.host.code,
			hostId: this.host.parsedHostId,
			// The initial snapshot can contain our own defaults before the host has sent anything.
			hostSettings: connected && this.prev.deckHostPeer ? this.snapshot.activeLobbySettings : null,
		} satisfies SteamDeckVoiceState);
	}

	private onImpostorRadioKey = (_: unknown, pressing: boolean): void => {
		this.setImpostorRadio(pressing);
	};

	private onJackalRadioKey = (_: unknown, pressing: boolean): void => {
		this.setImpostorRadio(pressing, 1);
	};

	setImpostorRadio(pressing: boolean, kind = 0): void {
		const state = gameStore.getSnapshot().gameState;
		if (state?.mod === 'NoS') {
			const player = state.players?.find((player) => player.isLocal);
			if (
				pressing &&
				(!player || player.isDead || (state.gameState !== GameState.TASKS && state.gameState !== GameState.DISCUSSION))
			)
				return;
			this.heldNosRadio.set(kind, pressing);
			this.refreshNosRadio(state, player);
			return;
		} else if (kind !== 0) return;
		this.radioStatusVersion = Math.max(Date.now(), this.radioStatusVersion + 1);
		this.impostorRadioPressed = pressing;
		this.applyImpostorRadio();
	}

	private stopAllRadio(): void {
		this.heldNosRadio.clear();
		this.activeNosRadioKind = undefined;
		this.impostorRadioPressed = false;
		this.radioStatusVersion = Math.max(Date.now(), this.radioStatusVersion + 1);
		this.applyImpostorRadio();
		this.audio.setLocalRadioPending(false);
	}

	private patch(partial: Partial<VoiceSnapshot>): void {
		let changed = false;
		for (const key of Object.keys(partial) as (keyof VoiceSnapshot)[]) {
			if (this.snapshot[key] !== partial[key]) {
				changed = true;
				break;
			}
		}
		if (!changed) return;
		this.snapshot = { ...this.snapshot, ...partial };
		this.emit('change');
		if (partial.muted !== undefined || partial.deafened !== undefined || partial.connected !== undefined) {
			this.publishDeckVoiceState();
		}

		if (Object.keys(partial).some((key) => OVERLAY_VOICE_KEYS.includes(key as keyof VoiceSnapshot))) {
			this.publishOverlayVoiceState();
		}
	}

	private unwireAudio(): void {
		for (const unsubscribe of this.audioUnsubscribers) unsubscribe();
		this.audioUnsubscribers = [];
	}

	private unwireConnection(): void {
		for (const unsubscribe of this.connectionUnsubscribers) unsubscribe();
		this.connectionUnsubscribers = [];
	}

	private wireAudio(): void {
		this.unwireAudio();
		const add = this.audioUnsubscribers.push.bind(this.audioUnsubscribers);

		add(
			this.audio.on('talking', (talking) => {
				this.localTalking = talking;
				this.patch({ talking: talking && !this.prev.vadHidden });
				if (!this.prev.vadHidden || !talking) {
					this.connection.emitVad(talking && !this.prev.vadHidden);
				}
			})
		);

		add(this.audio.on('muteStateChanged', (muted, deafened) => this.patch({ muted, deafened })));

		add(
			this.audio.on('peerAudioReady', (peerId) => {
				this.patch({ audioConnected: { ...this.snapshot.audioConnected, [peerId]: true } });
			})
		);

		add(
			this.audio.on('voiceRoleSample', (rms, active) => {
				if (!this.remoteVoice.code) ipcRenderer.send(IpcMessages.NOS_VOICE_ROLE_SAMPLE, rms, active);
			})
		);
		add(this.audio.on('error', (error) => this.patch({ error })));
		add(this.audio.on('outboundAudioEnabled', (enabled) => this.connection.setOutboundAudioEnabled(enabled)));
	}

	private wireConnection(): void {
		this.unwireConnection();
		const add = this.connectionUnsubscribers.push.bind(this.connectionUnsubscribers);

		add(
			this.connection.on('connected', () => {
				this.patch({ connected: true });
				this.syncLobbyConnection(true);
				void this.publishGameInfo();
			})
		);

		add(
			this.connection.on('disconnected', () => {
				this.prev.gameInfo = '';
				this.prev.deckHostPeer = undefined;
				this.tohRoleOverride = null;
				this.patch({ connected: false, tohRole: null, tohRoleCatalog: [], tohGameStartNames: {} });
			})
		);

		add(this.connection.on('error', (error) => this.patch({ error })));

		add(
			this.connection.on('serverHost', (hostId) => {
				this.host.serverHostId = hostId;
			})
		);

		add(
			this.connection.on('socketClients', (clients) => {
				this.patch({ socketClients: clients, playerSocketIds: this.connection.playerSocketIds });
				const { gameState } = gameStore.getSnapshot();
				const myPlayer = gameState?.players?.find((player) => player.isLocal);
				if (myPlayer) {
					this.publishToh4eLobby(gameState);
					this.publishToh4eRoster(gameState);
					this.publishToh4eRole(gameState);
				}
			})
		);

		add(
			this.connection.on('vad', (clientId, activity) => {
				this.otherVAD = { ...this.otherVAD, [clientId]: activity };
			})
		);

		add(
			this.connection.on('peerQuality', (peerId, quality) => {
				this.patch({ connectionQuality: { ...this.snapshot.connectionQuality, [peerId]: quality } });
			})
		);
		add(this.connection.on('serverQuality', (serverQuality) => this.patch({ serverQuality })));

		add(this.connection.on('peerStream', (peerId, stream) => this.audio.addPeer(peerId, stream)));
		add(
			this.connection.on('peerReady', () => {
				this.versionSentAt = 0;
				this.prev.tohRoleSentSignatures = {};
				this.prev.nosRadioSentAt = 0;
				const { gameState } = gameStore.getSnapshot();
				if (this.host.isHost) this.broadcastLobbySettings();
				this.publishToh4eLobby(gameState, true);
				this.publishToh4eRoster(gameState, true);
				this.publishToh4eRole(gameState);
				if (this.impostorRadioPressed) this.sendRadioStatus(gameState);
				this.syncNosRadioReports(
					gameState,
					gameState.players?.find((player) => player.isLocal)
				);
			})
		);

		add(
			this.connection.on('peerClosed', (peerId) => {
				if (this.prev.deckHostPeer === peerId) {
					this.prev.deckHostPeer = undefined;
					this.publishDeckVoiceState();
				}
				delete this.peerVersions[peerId];
				this.updateVersionWarning();
				this.prev.tohRoleSentSignatures = {};
				if (this.connection.getClient(peerId)?.clientId === this.host.parsedHostId) {
					this.tohRoleOverride = null;
					this.patch({ tohRole: null, tohRoleCatalog: [], tohGameStartNames: {} });
				}
				this.audio.removePeer(peerId);
				const audioConnected = { ...this.snapshot.audioConnected };
				delete audioConnected[peerId];
				const connectionQuality = { ...this.snapshot.connectionQuality };
				delete connectionQuality[peerId];
				const nosRadiosByPlayer = { ...this.snapshot.nosRadiosByPlayer };
				const clientId = this.connection.getClient(peerId)?.clientId;
				if (clientId !== undefined)
					for (const [playerId, report] of Object.entries(this.nosPseudocideReports))
						if (report.clientId === clientId) delete this.nosPseudocideReports[Number(playerId)];
				if (clientId !== undefined)
					for (const [playerId, report] of Object.entries(nosRadiosByPlayer))
						if (report.clientId === clientId) delete nosRadiosByPlayer[Number(playerId)];
				this.patch({ audioConnected, connectionQuality, nosRadiosByPlayer });
			})
		);

		add(
			this.connection.on('lobbyReset', () => {
				this.peerVersions = {};
				this.versionSentAt = 0;
				this.prev.versionWarningInputs = '';
				this.patch({ versionWarning: '' });
				this.prev.tohLobbySentSignature = '';
				this.prev.tohRoleSentSignatures = {};
				this.otherVAD = {};
				const { gameState } = gameStore.getSnapshot();
				const keepRadio =
					this.impostorRadioPressed &&
					gameState.lobbyCode === this.radioLobbyCode &&
					(gameState.gameState === GameState.TASKS || gameState.gameState === GameState.DISCUSSION);
				if (!keepRadio) {
					this.heldNosRadio.clear();
					this.impostorRadioPressed = false;
					this.activeNosRadioKind = undefined;
					this.radioLobbyCode = '';
				}
				this.updateRadioRecipients(gameState);
				if (!keepRadio) this.audio.setLocalRadioPending(false);
				this.nosRadioKinds = {};
				this.patch({
					otherTalking: {},
					cloneTalking: {},
					impostorRadioClientId: keepRadio ? gameState.clientId : -1,
					impostorRadioClientIds: keepRadio ? [gameState.clientId] : [],
					nosRadiosByPlayer: {},
				});
				this.prev.nosRadioSession = '';
				this.prev.nosRadioSentSignature = '';
				this.prev.nosRadioSentAt = 0;
				this.nosPseudocideReports = {};
				this.nosPseudocideSession = '';
				this.nosPseudocideSent = undefined;
				this.nosPseudocideSentAt = 0;
				this.radioStatusVersions = {};
			})
		);

		add(this.connection.on('peerData', (peerId, data) => this.onPeerData(peerId, data)));
		add(
			this.connection.on('voiceRoleControl', (from, client, data) => {
				const state = gameStore.getSnapshot().gameState;
				if (data.type === 'nos-host-voice') {
					if (!this.hostVoiceAdmission.accept(from, client, data, state)) return;
					ipcRenderer.send('NOS_HOST_VOICE_SAMPLE', data.playerId, data.rms, data.active);
					this.connection.signalTo(from, { type: 'nos-host-voice-ack' });
					return;
				}
				const player = state?.players.find((p) => p.isLocal);
				this.remoteVoice.sync(voiceRoleIdentity(state, player));
				if (!this.remoteVoice.code) return;
				if (data.release && this.remoteVoice.release(from, client, data.release)) {
					this.disableRemoteVoice();
					return;
				}
				if (data.request) {
					const ack = this.remoteVoice.request(from, client, data.request, crypto.randomUUID().replace(/-/g, ''));
					if (ack) this.connection.signalTo(from, { type: 'nos-voice-role', ack });
					return;
				}
				if (!data.sample || !player || player.isDead) return;
				const sample = this.remoteVoice.sample(from, client, data.sample);
				if (!sample) return;
				const jammed =
					this.activeLobbySettings.nosFixerJammingVoiceBlock !== false && player.nosPlayer?.isJammed === true;
				ipcRenderer.send(IpcMessages.NOS_VOICE_ROLE_SAMPLE, sample.rms, sample.active && !jammed);
			})
		);
		add(this.connection.on('mobileDetected', () => this.mobileCosmetics.resend()));
		add(this.connection.on('mobileCosmeticsRequested', (ids) => this.mobileCosmetics.resend(ids)));
		add(
			this.connection.on('obsCosmeticsRequested', (from, secret, sources) => {
				const settings = SettingsStore.store;
				if (!settings.obsOverlay || secret !== settings.obsSecret || secret.length !== 9) return;
				for (const source of sources) {
					void this.obsSkinAssets.get(source).then((png) => {
						if (png && settings.obsOverlay && secret === SettingsStore.store.obsSecret)
							this.connection.signalTo(from, { type: 'obs-cosmetic', source, png });
					});
				}
			})
		);
	}

	private onPeerData(peerId: string, data: Record<string, unknown>): void {
		const state = gameStore.getSnapshot().gameState;
		const senderClientId = this.connection.getClient(peerId)?.clientId;
		if (data.type === 'app-version') {
			if (
				data.lobbyCode !== state.lobbyCode ||
				typeof data.version !== 'string' ||
				compareAppVersions(data.version, packageJson.version) === undefined ||
				senderClientId === undefined ||
				!state.players?.some((player) => player.clientId === senderClientId && !player.disconnected)
			)
				return;
			this.peerVersions[peerId] = data.version;
			this.audio.setSpeechPlatform(peerId, data.platform, senderClientId, data);
			this.updateVersionWarning();
			return;
		}
		if (data.type === 'nos-radio-data') {
			const sender = state.players?.find((player) => player.clientId === senderClientId);
			if (
				state.mod !== 'NoS' ||
				(state.gameState !== GameState.TASKS && state.gameState !== GameState.DISCUSSION) ||
				data.lobbyCode !== state.lobbyCode ||
				!sender ||
				sender.isLocal ||
				sender.disconnected ||
				data.playerId !== sender.id ||
				!Array.isArray(data.radios) ||
				data.radios.length > 8 ||
				!data.radios.every(isNosRadioData)
			)
				return;
			this.patch({
				nosRadiosByPlayer: {
					...this.snapshot.nosRadiosByPlayer,
					[sender.id]: { clientId: sender.clientId, radios: data.radios, receivedAt: Date.now() },
				},
			});
			return;
		}
		if (data.type === 'nos-pseudocide') {
			const sender = state.players?.find((player) => player.clientId === senderClientId);
			if (
				state.mod !== 'NoS' ||
				(state.gameState !== GameState.TASKS && state.gameState !== GameState.DISCUSSION) ||
				data.lobbyCode !== state.lobbyCode ||
				!sender ||
				sender.isLocal ||
				sender.disconnected ||
				data.playerId !== sender.id ||
				typeof data.active !== 'boolean'
			)
				return;
			this.nosPseudocideReports[sender.id] = {
				clientId: sender.clientId,
				active: data.active,
				receivedAt: Date.now(),
			};
			return;
		}
		const fromHost = senderClientId !== undefined && senderClientId === this.host.parsedHostId;
		if (data.type === 'toh4e-lobby' || data.type === 'toh4e-roster' || data.type === 'toh4e-role') {
			if (
				!fromHost ||
				this.host.isHost ||
				data.lobbyCode !== state.lobbyCode ||
				state.gameState === GameState.MENU ||
				state.gameState === GameState.UNKNOWN
			)
				return;
		}
		if (data.type === 'toh4e-lobby' && typeof data.enabled === 'boolean') {
			if (data.roleCatalog !== undefined && !isTohRoleCatalog(data.roleCatalog)) return;
			this.tohCatalogReceivedAt = Date.now();
			this.patch({ tohRoleCatalog: data.enabled && isTohRoleCatalog(data.roleCatalog) ? data.roleCatalog : [] });
			if (!data.enabled) {
				this.tohRoleOverride = null;
				this.patch({ tohRole: null, tohRoleCatalog: [], tohGameStartNames: {} });
			}
			this.patch({ toh4eLobby: data.enabled });
			return;
		}
		if (data.type === 'toh4e-roster' && Array.isArray(data.players)) {
			if (data.players.length > 20) return;
			const names: numberStringMap = {};
			for (const value of data.players) {
				if (!value || typeof value !== 'object') return;
				const player = value as { clientId?: unknown; name?: unknown };
				if (!Number.isInteger(player.clientId) || typeof player.name !== 'string' || player.name.length > 100) return;
				names[player.clientId as number] = player.name;
			}
			this.patch({ tohGameStartNames: names, toh4eLobby: true });
			return;
		}
		if (
			data.type === 'toh4e-role' &&
			data.targetClientId === state.clientId &&
			data.targetPlayerId === state.players?.find((player) => player.isLocal)?.id &&
			(state.gameState === GameState.TASKS || state.gameState === GameState.DISCUSSION)
		) {
			if (data.role !== null && !isTohRole(data.role)) return;
			if (data.impostors !== undefined && !isTohImpostorEntries(data.impostors)) return;
			const role = isTohRole(data.role) ? data.role : null;
			this.tohRoleOverride = role;
			this.tohImpostors = isTohImpostorEntries(data.impostors) ? data.impostors : [];
			this.tohRoleReceivedAt = Date.now();
			this.patch({ tohRole: role, toh4eLobby: true });
			return;
		}
		if (Object.prototype.hasOwnProperty.call(data, 'impostorRadio')) {
			if (data.nosRadioKind !== undefined && data.nosRadioKind !== 0 && data.nosRadioKind !== 1) return;
			const clientId = this.connection.getClient(peerId)?.clientId;
			const sender = state.players?.find((player) => player.clientId === clientId);
			if (
				clientId !== undefined &&
				typeof data.impostorRadio === 'boolean' &&
				(typeof data.impostorRadioVersion === 'number'
					? Number.isSafeInteger(data.impostorRadioVersion) &&
						data.impostorRadioVersion >= (this.radioStatusVersions[clientId] ?? 0)
					: this.radioStatusVersions[clientId] === undefined) &&
				(!data.impostorRadio ||
					(sender &&
						(state.gameState === GameState.TASKS || state.gameState === GameState.DISCUSSION) &&
						!sender.isDead &&
						(state.mod === 'NoS' || this.canUseRadio(state, sender))))
			) {
				if (typeof data.impostorRadioVersion === 'number')
					this.radioStatusVersions[clientId] = data.impostorRadioVersion;
				if (state.mod === 'NoS')
					this.nosRadioKinds[clientId] = data.impostorRadio ? (data.nosRadioKind as number | undefined) : undefined;
				this.setRadioClientActive(clientId, data.impostorRadio);
			}
		}

		if (Object.prototype.hasOwnProperty.call(data, 'maxDistance')) {
			if (!fromHost) return;
			this.patch({ activeLobbySettings: { ...defaultLobbySettings, ...data } as ILobbySettings });
			if (this.deckControls && !this.host.isHost && this.host.code === state.lobbyCode) {
				this.prev.deckHostPeer = peerId;
				this.publishDeckVoiceState();
			}
		}
	}

	private updateVersionWarning(): void {
		const state = gameStore.getSnapshot().gameState;
		const hostVersion = this.host.isHost
			? packageJson.version
			: Object.entries(this.peerVersions).find(
					([peerId]) => this.connection.getClient(peerId)?.clientId === this.host.parsedHostId
				)?.[1];
		const participants = Object.entries(this.peerVersions).flatMap(([peerId, version]) => {
			const clientId = this.connection.getClient(peerId)?.clientId;
			const player = state.players?.find((player) => player.clientId === clientId && !player.disconnected);
			return player ? [{ name: player.name, version }] : [];
		});
		const inputs = JSON.stringify([packageJson.version, this.host.isHost, hostVersion, participants]);
		if (inputs === this.prev.versionWarningInputs) return;
		this.prev.versionWarningInputs = inputs;
		const required = requiredAppVersion(
			packageJson.version,
			hostVersion,
			this.host.isHost,
			participants.map((player) => player.version)
		);
		const mismatches = mismatchedAppVersions(packageJson.version, participants);
		const mismatchWarning = mismatches.length
			? `TanukiBCLのバージョンが異なるプレイヤーがいます: ${mismatches
					.map((player) => `${player.name}（v${player.version}）`)
					.join('、')}。この端末はv${packageJson.version}です。`
			: '';
		const updateWarning = required
			? this.host.isHost
				? `参加者はv${required}です。ホストのTanukiBCLをアップデートしてください（現在v${packageJson.version}）。`
				: `ホストはv${required}です。この端末のTanukiBCLをアップデートしてください（現在v${packageJson.version}）。`
			: '';
		const versionWarning = [mismatchWarning, updateWarning].filter(Boolean).join(' ');
		if (versionWarning !== this.snapshot.versionWarning) this.patch({ versionWarning });
	}

	private static inputSignature(settings: ISettings): string {
		return [
			settings.microphone,
			settings.echoCancellation,
			settings.noiseSuppression,
			settings.autoGainControl,
			settings.oldSampleDebug,
			settings.microphoneGainEnabled,
			settings.micSensitivityEnabled,
		].join('|');
	}

	private reconnectToServer(serverURL: string): void {
		const stream = this.audio.outboundStream;
		if (!stream) return;
		this.connection.stop();
		this.wireConnection();
		this.connection.setOutboundAudioEnabled(this.audio.outboundAudioEnabled);
		this.updateRadioRecipients(gameStore.getSnapshot().gameState);
		this.connection.start(serverURL, stream);
	}

	private async rebuildAudioInput(): Promise<void> {
		const track = await this.audio.restartInput();
		if (!track || !this.started) return;
		this.connection.replaceOutboundTrack(track, this.audio.outboundAudioEnabled);
	}

	private onSettings(settings: ISettings): void {
		this.playerConfigs = settings.playerConfigMap;
		if (!settings.obsOverlay) this.obsOutfits.reset();

		const inputSignature = VoiceController.inputSignature(settings);
		if (inputSignature !== this.prev.inputSignature) {
			this.prev.inputSignature = inputSignature;
			void this.rebuildAudioInput();
		}

		if (settings.serverURL !== this.prev.serverURL) {
			this.prev.serverURL = settings.serverURL;
			this.reconnectToServer(settings.serverURL);
		}

		if (settings.pushToTalkMode !== this.prev.pushToTalkMode) {
			this.prev.pushToTalkMode = settings.pushToTalkMode;
			this.audio.setPushToTalkMode(settings.pushToTalkMode);
		}

		if (settings.speaker !== this.prev.speaker) {
			this.prev.speaker = settings.speaker;
			this.audio.setSpeaker(settings.speaker);
		}

		if (settings.microphoneGain !== this.prev.microphoneGain || settings.micSensitivity !== this.prev.micSensitivity) {
			this.prev.microphoneGain = settings.microphoneGain;
			this.prev.micSensitivity = settings.micSensitivity;
			this.audio.updateMicrophoneSettings(settings);
		}

		if (settings.myLobbySettings !== this.prev.myLobbySettings) {
			this.prev.myLobbySettings = settings.myLobbySettings;
			if (this.host.isHost) {
				this.patch({ activeLobbySettings: settings.myLobbySettings });
				this.broadcastLobbySettings();
			}
		}
	}

	private onGameState(state: AmongUsState): void {
		if (!state) return;
		this.audio.updateGameState(state);
		const myPlayer = state.players?.find((player) => player.isLocal);
		this.audio.setJammed(
			state.mod === 'NoS' &&
				((this.activeLobbySettings.nosFixerJammingVoiceBlock !== false && myPlayer?.nosPlayer?.isJammed === true) ||
					(myPlayer != null && voiceJammingFor(state, myPlayer.id)?.muted === true) ||
					(myPlayer != null && isTanukiSpeechMuted(state, myPlayer.id)))
		);
		const resolvedHostId = state.hostId > 0 ? state.hostId : this.host.serverHostId;
		const session = `${state.lobbyCode}|${resolvedHostId}|${state.clientId}|${myPlayer?.id}`;
		const inactive = state.gameState === GameState.MENU || state.gameState === GameState.UNKNOWN;
		const deckLobbyChanged =
			this.deckControls && (this.host.code !== state.lobbyCode || this.host.parsedHostId !== resolvedHostId);
		if (this.prev.deckHostPeer && (inactive || deckLobbyChanged)) {
			this.prev.deckHostPeer = undefined;
			if (!deckLobbyChanged || !myPlayer) this.publishDeckVoiceState();
		}
		if (session !== this.prev.tohSession || inactive) {
			this.prev.tohSession = session;
			this.prev.tohLobbySentSignature = '';
			this.prev.tohRoleSentSignatures = {};
			this.prev.tohRoleSentAt = {};
			this.prev.tohRosterSentSignature = '';
			this.tohRoleOverride = null;
			this.tohLobbyNames = {};
			this.patch({ toh4eLobby: false, tohRole: null, tohRoleCatalog: [], tohGameStartNames: {} });
		}
		if (!this.host.isHost && Date.now() - this.tohCatalogReceivedAt > 5000 && this.snapshot.tohRoleCatalog.length)
			this.patch({ tohRoleCatalog: [] });
		if (state.gameState === GameState.LOBBY || Date.now() - this.tohRoleReceivedAt > 5000) {
			this.tohRoleOverride = null;
			this.patch({ tohRole: null });
		}

		if (state.players && myPlayer) {
			this.host = {
				map: state.map,
				gamestate: state.gameState,
				code: state.lobbyCode,
				hostId: state.hostId,
				isHost: state.hostId > 0 ? state.isHost : this.host.serverHostId === state.clientId,
				parsedHostId: state.hostId > 0 ? state.hostId : this.host.serverHostId,
				serverHostId: this.host.serverHostId,
			};
			if (deckLobbyChanged) this.publishDeckVoiceState();
			this.patch({ hostId: this.host.parsedHostId });
			const hostPlayer = state.players.find((player) => player.clientId === this.host.parsedHostId);
			const toh4eDetected =
				!inactive &&
				((this.host.isHost && state.mod === 'TOH4E') ||
					isToh4eHostName(hostPlayer?.name) ||
					isToh4eHostName(hostPlayer?.appearanceName));
			if (toh4eDetected && !this.snapshot.toh4eLobby) this.patch({ toh4eLobby: true });
			this.claimLobbySettingsOwnership(state);
		}

		this.connection.setContext({
			isHost: this.host.isHost,
			lobbyCode: state.lobbyCode,
			gameState: state.gameState,
			parsedHostId: this.host.parsedHostId,
			activeLobbySettings: this.activeLobbySettings,
		});

		const versionSession = `${state.lobbyCode}|${state.clientId}`;
		if (inactive || versionSession !== this.versionSession) {
			this.peerVersions = {};
			this.versionSentAt = 0;
			this.versionSession = versionSession;
		}
		if (!inactive && (Date.now() - this.versionSentAt >= 3000 || this.audio.speechRouteChanged)) {
			this.connection.broadcast(
				JSON.stringify({
					type: 'app-version',
					lobbyCode: state.lobbyCode,
					version: packageJson.version,
					platform: 'desktop',
					...this.audio.speechAnnouncement(),
				})
			);
			this.versionSentAt = Date.now();
		}
		this.updateVersionWarning();
		this.handleHostChange(state);
		this.handleGameStateTransition(state, myPlayer);
		this.refreshMeetingDeathDisplay(state);
		this.handleLobbyConnection(state, myPlayer);
		this.publishToh4eLobby(state);
		this.publishToh4eRoster(state);
		this.publishToh4eRole(state);
		this.handlePlayerIdentity(state, myPlayer);
		this.syncNosRadioReports(state, myPlayer);
		this.syncNosPseudocide(state, myPlayer);
		this.handlePublicLobby(state, myPlayer);
		this.cleanupImpostorRadio(state, myPlayer);
		// Resolve after session transitions so audio and relays share the current role state.
		const effectiveState = this.getEffectiveGameState(state);
		const effectiveMe = effectiveState.players?.find((player) => player.isLocal) ?? myPlayer;
		if (effectiveMe)
			this.audio.setMaxDistance(voiceHearingDistance(effectiveState, this.activeLobbySettings, effectiveMe));
		this.updatePeerAudio(effectiveState, effectiveMe);
		this.publishMobileAndObs(effectiveState, effectiveMe);
	}

	private syncNosRadioReports(state: AmongUsState, myPlayer: Player | undefined): void {
		const active =
			state.mod === 'NoS' &&
			(state.gameState === GameState.TASKS || state.gameState === GameState.DISCUSSION) &&
			!!myPlayer;
		const session = active ? `${state.lobbyCode}|${state.clientId}` : '';
		if (session !== this.prev.nosRadioSession) {
			this.prev.nosRadioSession = session;
			this.prev.nosRadioSentSignature = '';
			this.prev.nosRadioSentAt = 0;
			if (Object.keys(this.snapshot.nosRadiosByPlayer).length) this.patch({ nosRadiosByPlayer: {} });
		}
		if (!active || !myPlayer) return;

		const now = Date.now();
		const current = this.snapshot.nosRadiosByPlayer;
		const nosRadiosByPlayer = Object.fromEntries(
			Object.entries(current).filter(([playerId, report]) =>
				state.players.some(
					(player) =>
						player.id === Number(playerId) &&
						player.clientId === report.clientId &&
						!player.disconnected &&
						now - report.receivedAt < 10000
				)
			)
		) as VoiceSnapshot['nosRadiosByPlayer'];
		if (Object.keys(nosRadiosByPlayer).length !== Object.keys(current).length) this.patch({ nosRadiosByPlayer });

		if (!state.nosRadios) return;
		const signature = JSON.stringify(state.nosRadios);
		if (signature === this.prev.nosRadioSentSignature && now - this.prev.nosRadioSentAt < 3000) return;
		const peers = state.players
			.filter((player) => !player.isLocal && !player.disconnected)
			.map((player) => this.connection.playerSocketIds[player.clientId])
			.filter(Boolean);
		this.connection.sendControlToPeers(
			peers,
			JSON.stringify({
				type: 'nos-radio-data',
				lobbyCode: state.lobbyCode,
				playerId: myPlayer.id,
				radios: state.nosRadios,
			})
		);
		this.prev.nosRadioSentSignature = signature;
		this.prev.nosRadioSentAt = now;
	}

	private syncNosPseudocide(state: AmongUsState, myPlayer: Player | undefined): void {
		const active =
			state.mod === 'NoS' &&
			(state.gameState === GameState.TASKS || state.gameState === GameState.DISCUSSION) &&
			!!myPlayer;
		const session = active ? `${state.lobbyCode}|${state.clientId}` : '';
		if (session !== this.nosPseudocideSession) {
			this.nosPseudocideSession = session;
			this.nosPseudocideReports = {};
			this.nosPseudocideSent = undefined;
			this.nosPseudocideSentAt = 0;
		}
		if (!active || !myPlayer || state.nosLocalIsPseudocide === undefined) return;
		const now = Date.now();
		if (this.nosPseudocideSent === state.nosLocalIsPseudocide && now - this.nosPseudocideSentAt < 3000) return;
		const peers = state.players
			.filter((player) => !player.isLocal && !player.disconnected)
			.map((player) => this.connection.playerSocketIds[player.clientId])
			.filter(Boolean);
		this.connection.sendControlToPeers(
			peers,
			JSON.stringify({
				type: 'nos-pseudocide',
				lobbyCode: state.lobbyCode,
				playerId: myPlayer.id,
				active: state.nosLocalIsPseudocide,
			})
		);
		this.nosPseudocideSent = state.nosLocalIsPseudocide;
		this.nosPseudocideSentAt = now;
	}

	private publishToh4eRoster(state: AmongUsState, force = false): void {
		if (
			!this.host.isHost ||
			state.mod !== 'TOH4E' ||
			!Object.keys(this.snapshot.tohGameStartNames).length ||
			(state.gameState !== GameState.TASKS && state.gameState !== GameState.DISCUSSION)
		)
			return;
		const players = Object.entries(this.snapshot.tohGameStartNames).map(([clientId, name]) => ({
			clientId: Number(clientId),
			name,
		}));
		const signature = `${state.lobbyCode}|${JSON.stringify(players)}`;
		if (!force && signature === this.prev.tohRosterSentSignature) return;
		this.prev.tohRosterSentSignature = signature;
		this.connection.broadcast(JSON.stringify({ type: 'toh4e-roster', lobbyCode: state.lobbyCode, players }));
	}

	private publishToh4eLobby(state: AmongUsState, force = false): void {
		if (!this.host.isHost || state.gameState === GameState.MENU || state.gameState === GameState.UNKNOWN) return;
		const enabled = state.mod === 'TOH4E' || this.snapshot.toh4eLobby;
		const roleCatalog = enabled && isTohRoleCatalog(state.tohRoleCatalog) ? state.tohRoleCatalog : [];
		const signature = `${state.lobbyCode}|${enabled ? 1 : 0}|${JSON.stringify(roleCatalog)}`;
		if (
			!force &&
			signature === this.prev.tohLobbySentSignature &&
			Date.now() - this.prev.tohLobbySentAt < TOH_SYNC_REFRESH_MS
		)
			return;
		this.prev.tohLobbySentSignature = signature;
		this.prev.tohLobbySentAt = Date.now();
		this.connection.broadcast(
			JSON.stringify({ type: 'toh4e-lobby', lobbyCode: state.lobbyCode, enabled, roleCatalog })
		);
	}

	private publishToh4eRole(state: AmongUsState): void {
		if (
			!this.host.isHost ||
			state.mod !== 'TOH4E' ||
			(state.gameState !== GameState.TASKS && state.gameState !== GameState.DISCUSSION)
		)
			return;
		const players = state.players ?? [];
		const impostors = players
			.filter((player) => !player.disconnected)
			.map((player) => ({
				playerId: player.id,
				clientId: player.clientId,
				isImpostor: isPlayerImpostor('TOH4E', player),
			}));
		for (const player of players) {
			if (player.isLocal || player.disconnected) continue;
			const peerId = this.connection.playerSocketIds[player.clientId];
			if (!peerId) continue;
			const role = player.tohRole ?? null;
			const signature = `${state.lobbyCode}|${peerId}|${player.id}|${JSON.stringify({ role, impostors })}`;
			if (
				signature === this.prev.tohRoleSentSignatures[player.clientId] &&
				Date.now() - this.prev.tohRoleSentAt[player.clientId] < TOH_SYNC_REFRESH_MS
			)
				continue;
			const sent = this.connection.sendToPeers(
				[peerId],
				JSON.stringify({
					type: 'toh4e-role',
					lobbyCode: state.lobbyCode,
					targetClientId: player.clientId,
					targetPlayerId: player.id,
					role,
					impostors,
				})
			);
			if (sent > 0) {
				this.prev.tohRoleSentSignatures[player.clientId] = signature;
				this.prev.tohRoleSentAt[player.clientId] = Date.now();
			}
		}
	}

	private claimLobbySettingsOwnership(state: AmongUsState): void {
		const lobbyCode = state.lobbyCode ?? 'MENU';
		const joinedOtherLobby = lobbyCode !== this.prev.lobbySettingsLobby;
		const becameHost = this.host.isHost && !this.prev.lobbySettingsHosted;
		this.prev.lobbySettingsLobby = lobbyCode;
		this.prev.lobbySettingsHosted = this.host.isHost;
		if (!joinedOtherLobby && !becameHost) return;

		if (!this.host.isHost) {
			this.patch({ activeLobbySettings: null });
			return;
		}

		const ownSettings = SettingsStore.store.myLobbySettings ?? defaultLobbySettings;
		this.prev.myLobbySettings = ownSettings;
		this.patch({ activeLobbySettings: ownSettings });
		this.broadcastLobbySettings();
	}

	private broadcastLobbySettings(): void {
		const peers = Object.values(this.connection.playerSocketIds).filter(Boolean);
		this.connection.sendControlToPeers(peers, JSON.stringify(this.activeLobbySettings));
	}

	private onGameStore(): void {
		const { gameState, gameOpen } = gameStore.getSnapshot();
		if (gameOpen !== this.prev.gameOpen) {
			this.prev.gameOpen = gameOpen;
			if (gameOpen) void this.publishGameInfo();
			else {
				this.tohRoleOverride = null;
				this.prev.tohSession = '';
				this.tohLobbyNames = {};
				this.patch({ toh4eLobby: false, tohRole: null, tohRoleCatalog: [], tohGameStartNames: {} });
			}
		}
		if (!gameOpen) {
			this.audio.setJammed(false);
			return;
		}
		this.onGameState(gameState);
	}

	private async publishGameInfo(): Promise<void> {
		if (!this.started || !this.snapshot.connected || !gameStore.getSnapshot().gameOpen) return;

		let gameInfo: GameInfo | null = null;
		try {
			gameInfo = (await ipcRenderer.invoke(IpcMessages.REQUEST_GAME_INFO)) as GameInfo | null;
		} catch (error) {
			console.warn('failed to read game info:', error);
			return;
		}
		if (!this.started || !gameInfo || gameInfo.broadcastVersion < 0) return;

		const signature = JSON.stringify(gameInfo);
		if (signature === this.prev.gameInfo) return;
		this.prev.gameInfo = signature;
		this.connection.sendGameInfo(gameInfo);
	}

	private handleHostChange(state: AmongUsState): void {
		if (state.isHost === this.prev.isHost) return;
		this.prev.isHost = state.isHost;
		if (state.isHost && state.hostId > 0) {
			this.connection.emitSetHost(state.lobbyCode, state.clientId);
			this.host.serverHostId = state.hostId;
		}
	}

	private updateRoleTransition(state: AmongUsState, previous: GameState): void {
		if (state.gameState === GameState.LOBBY) {
			this.prev.tohRoleSentSignatures = {};
			this.prev.tohRosterSentSignature = '';
			this.tohLobbyNames = Object.fromEntries(
				(state.players ?? []).filter((player) => !player.disconnected).map((player) => [player.clientId, player.name])
			);
			this.patch({ otherDead: {}, tohGameStartNames: {} });
			return;
		}
		if (
			state.gameState === GameState.TASKS &&
			previous === GameState.LOBBY &&
			this.host.isHost &&
			state.mod === 'TOH4E'
		) {
			const names = Object.keys(this.tohLobbyNames).length
				? this.tohLobbyNames
				: Object.fromEntries(
						(state.players ?? [])
							.filter((player) => !player.disconnected)
							.map((player) => [player.clientId, player.name])
					);
			this.prev.tohRosterSentSignature = '';
			this.patch({ tohGameStartNames: { ...names } });
			return;
		}
		if (state.gameState !== GameState.TASKS && state.players) {
			const otherDead = { ...this.snapshot.otherDead };
			for (const player of state.players) {
				otherDead[player.clientId] = player.isDead || player.disconnected;
			}
			this.patch({ otherDead });
		}
	}

	private refreshMeetingDeathDisplay(state: AmongUsState): void {
		if (state.gameState !== GameState.DISCUSSION || !state.players) return;
		const otherDead = { ...this.snapshot.otherDead };
		let changed = false;
		for (const player of state.players) {
			const dead = player.isDead || player.disconnected;
			if (otherDead[player.clientId] === dead) continue;
			otherDead[player.clientId] = dead;
			changed = true;
		}
		if (changed) this.patch({ otherDead });
	}

	private handleGameStateTransition(state: AmongUsState, myPlayer: Player | undefined): void {
		if (state.gameState === this.prev.gameState) return;
		const previous = this.prev.gameState;
		this.prev.gameState = state.gameState;
		if (this.impostorRadioPressed && state.gameState === GameState.DISCUSSION) this.sendRadioStatus(state);

		this.updateRoleTransition(state, previous);

		if (
			state.lobbyCode &&
			myPlayer?.clientId !== undefined &&
			state.gameState === GameState.LOBBY &&
			(previous === GameState.DISCUSSION || previous === GameState.TASKS)
		) {
			this.connection.setMobileRunning(false);
			this.connection.joinLobby(
				state.lobbyCode,
				myPlayer.clientId,
				state.clientId,
				state.isHost,
				myPlayer.friendCode,
				myPlayer.playerUid,
				myPlayer.playerIdentifier
			);
			this.tohRoleOverride = null;
			this.patch({ tohRole: null });
		} else if (previous !== GameState.UNKNOWN && previous !== GameState.MENU && state.gameState === GameState.MENU) {
			this.connection.setMobileRunning(false);
			this.connection.leaveLobby();
			this.tohRoleOverride = null;
			this.tohLobbyNames = {};
			this.patch({ otherDead: {}, toh4eLobby: false, tohRole: null, tohRoleCatalog: [], tohGameStartNames: {} });
		}
	}

	private handleLobbyConnection(state: AmongUsState, myPlayer: Player | undefined): void {
		const lobbyCode = state.lobbyCode ?? 'MENU';
		const playerName = myPlayer?.name ?? '';
		if (lobbyCode === this.prev.lobbyCode && playerName === this.prev.playerName) return;
		this.prev.lobbyCode = lobbyCode;
		this.prev.playerName = playerName;
		this.syncLobbyConnection();
	}

	private syncLobbyConnection(force = false): void {
		const { gameState: state } = gameStore.getSnapshot();
		if (!state) return;
		const myPlayer = state.players?.find((player) => player.isLocal);
		if (force) {
			this.prev.lobbyCode = state.lobbyCode ?? 'MENU';
			this.prev.playerName = myPlayer?.name ?? '';
		}
		this.connection.joinLobby(
			state.lobbyCode ?? 'MENU',
			myPlayer?.id ?? 0,
			state.clientId,
			state.isHost,
			myPlayer?.friendCode,
			myPlayer?.playerUid,
			myPlayer?.playerIdentifier
		);
		this.publishPublicLobby(state, myPlayer);
	}

	private handlePlayerIdentity(state: AmongUsState, myPlayer: Player | undefined): void {
		if (myPlayer && myPlayer.clientId !== undefined) {
			if (myPlayer.id !== this.prev.playerId || myPlayer.clientId !== this.prev.clientId) {
				this.prev.playerId = myPlayer.id;
				this.prev.clientId = myPlayer.clientId;
				this.connection.emitId(
					myPlayer.id,
					state.clientId,
					myPlayer.friendCode,
					myPlayer.playerUid,
					myPlayer.playerIdentifier
				);
			}
		}

		const vadHidden = this.isVadHidden(state, myPlayer);
		if (vadHidden !== this.prev.vadHidden) {
			this.prev.vadHidden = vadHidden;
			if (vadHidden) {
				this.connection.emitVad(false);
				this.patch({ talking: false });
			} else {
				this.connection.emitVad(this.localTalking);
				this.patch({ talking: this.localTalking });
			}
		}
	}

	private isVadHidden(state: AmongUsState, myPlayer: Player | undefined): boolean {
		if (
			state.mod === 'NoS' &&
			this.activeLobbySettings.nosFixerJammingVoiceBlock !== false &&
			myPlayer?.nosPlayer?.isJammed === true
		)
			return true;
		if (state.gameState === GameState.DISCUSSION) return false;
		return (myPlayer?.shiftedColor ?? -1) !== -1;
	}

	private handlePublicLobby(state: AmongUsState, myPlayer: Player | undefined): void {
		const settings = this.activeLobbySettings;
		const playerCount = state.players?.length ?? -1;
		if (
			state.gameState === this.prev.publicLobbyGameState &&
			playerCount === this.prev.playerCount &&
			settings.publicLobby_title === this.prev.publicLobbyTitle &&
			settings.publicLobby_language === this.prev.publicLobbyLanguage &&
			settings.publicLobby_on === this.prev.publicLobbyOn
		) {
			return;
		}
		this.prev.publicLobbyGameState = state.gameState;
		this.prev.playerCount = playerCount;
		this.prev.publicLobbyTitle = settings.publicLobby_title;
		this.prev.publicLobbyLanguage = settings.publicLobby_language;
		this.prev.publicLobbyOn = settings.publicLobby_on;
		this.publishPublicLobby(state, myPlayer);
	}

	private publishPublicLobby(state: AmongUsState, myPlayer: Player | undefined): void {
		if (isLiteRuntime()) return;
		if (!state || !this.host.isHost || !state.lobbyCode || state.gameState === GameState.MENU || !state.players) {
			return;
		}
		const activeLobbySettings = this.activeLobbySettings;
		this.connection.publishLobby(state.lobbyCode, {
			id: -1,
			title: activeLobbySettings.publicLobby_title,
			host: myPlayer?.name ?? '',
			current_players: state.players.length,
			max_players: state.maxPlayers,
			language: activeLobbySettings.publicLobby_language,
			mods: state.mod,
			isPublic: activeLobbySettings.publicLobby_on,
			gameState: state.gameState,
		});
	}

	private applyImpostorRadio(): void {
		const { gameState: state } = gameStore.getSnapshot();
		const myPlayer = state?.players?.find((player) => player.isLocal);
		if (this.impostorRadioPressed && (!myPlayer || myPlayer.isDead || !this.canUseRadio(state, myPlayer))) {
			this.heldNosRadio.clear();
			this.activeNosRadioKind = undefined;
			this.impostorRadioPressed = false;
			this.radioStatusVersion = Math.max(Date.now(), this.radioStatusVersion + 1);
		}
		this.radioLobbyCode = this.impostorRadioPressed ? state.lobbyCode : '';
		this.updateRadioRecipients(state);
		if (!myPlayer) return;

		void radioOnAudio.play().catch(() => {
			/* autoplay blocked */
		});

		this.setRadioClientActive(myPlayer.clientId, this.impostorRadioPressed);

		this.sendRadioStatus(state);
	}

	private updateRadioRecipients(state: AmongUsState): void {
		if (!this.impostorRadioPressed) {
			this.connection.setRadioRecipients(null);
			return;
		}
		const effectiveState = this.getEffectiveGameState(state);
		const sender = effectiveState.players?.find((player) => player.isLocal);
		const recipients = new Set<number>();
		if (sender) {
			for (const listener of effectiveState.players) {
				if (listener.isLocal || listener.isDummy || listener.disconnected || listener.bugged) continue;
				const canHear =
					effectiveState.mod === 'NoS'
						? this.canNosImpostorRadioReach(effectiveState, sender, listener) ||
							this.canNosJackalRadioReach(effectiveState, sender, listener)
						: listener.isDead || this.areRadioPartners(effectiveState, sender, listener);
				if (canHear) recipients.add(listener.clientId);
			}
		}
		this.connection.setRadioRecipients(recipients);
	}

	private sendRadioStatus(state: AmongUsState): void {
		const myPlayer = state.players?.find((player) => player.isLocal);
		if (!myPlayer) return;
		const playerSocketIds = this.connection.playerSocketIds;
		const targets = (state.players ?? [])
			.filter((player) => !player.isLocal && !player.bugged && !player.disconnected)
			.map((player) => playerSocketIds[player.clientId])
			.filter(Boolean);
		this.connection.sendControlToPeers(
			targets,
			JSON.stringify({
				impostorRadio: this.impostorRadioPressed,
				impostorRadioVersion: this.radioStatusVersion,
				nosRadioKind: state?.mod === 'NoS' ? this.activeNosRadioKind : undefined,
			})
		);
		this.lastRadioStatusSentAt = Date.now();
	}

	private setRadioClientActive(clientId: number, active: boolean): void {
		const ids = new Set(this.snapshot.impostorRadioClientIds);
		if (active) ids.add(clientId);
		else ids.delete(clientId);
		const impostorRadioClientIds = [...ids];
		this.patch({ impostorRadioClientIds, impostorRadioClientId: impostorRadioClientIds[0] ?? -1 });
	}

	private cleanupImpostorRadio(state: AmongUsState, myPlayer: Player | undefined): void {
		if (!state.players || !myPlayer) {
			if (this.impostorRadioPressed) this.connection.setRadioRecipients(new Set());
			return;
		}
		if (state.mod === 'NoS') this.refreshNosRadio(state, myPlayer);
		else if (this.heldNosRadio.kind !== undefined) this.stopAllRadio();
		if (
			this.impostorRadioPressed &&
			(myPlayer.isDead ||
				state.lobbyCode !== this.radioLobbyCode ||
				(state.mod !== 'NoS' && this.heldNosRadio.kind !== undefined) ||
				(state.gameState !== GameState.TASKS && state.gameState !== GameState.DISCUSSION) ||
				!this.canUseRadio(state, myPlayer))
		)
			this.stopAllRadio();
		else if (this.impostorRadioPressed) {
			this.updateRadioRecipients(state);
			if (Date.now() - this.lastRadioStatusSentAt >= 1000) this.sendRadioStatus(state);
		}
		const valid = this.snapshot.impostorRadioClientIds.filter((clientId) => {
			if (clientId === myPlayer.clientId) return this.impostorRadioPressed && this.canUseRadio(state, myPlayer);
			const player = state.players?.find((candidate) => candidate.clientId === clientId);
			// Keep NoS transmission state while its mask is pending, so audio cannot fall back to proximity.
			return (
				!!player &&
				(state.mod === 'NoS' || this.canUseRadio(state, player)) &&
				!player.isDead &&
				!player.disconnected &&
				!player.bugged
			);
		});
		if (valid.length !== this.snapshot.impostorRadioClientIds.length)
			this.patch({ impostorRadioClientIds: valid, impostorRadioClientId: valid[0] ?? -1 });
	}

	private refreshNosRadio(state: AmongUsState, myPlayer: Player | undefined): void {
		const kind = this.heldNosRadio.kind;
		const radios = state.nosRadios;
		if (
			kind !== undefined &&
			(!myPlayer ||
				myPlayer.isDead ||
				(state.gameState !== GameState.TASKS && state.gameState !== GameState.DISCUSSION))
		)
			this.heldNosRadio.clear();
		const activeKind =
			this.heldNosRadio.kind !== undefined &&
			isNosRadioEnabled(this.heldNosRadio.kind, this.activeLobbySettings) &&
			radios?.some((radio) => radio.kind === this.heldNosRadio.kind)
				? this.heldNosRadio.kind
				: undefined;
		const pending = this.heldNosRadio.kind !== undefined && activeKind === undefined;
		if (pending) this.audio.setLocalRadioPending(true);
		if (this.impostorRadioPressed !== (activeKind !== undefined) || this.activeNosRadioKind !== activeKind) {
			this.activeNosRadioKind = activeKind;
			this.impostorRadioPressed = activeKind !== undefined;
			this.radioStatusVersion = Math.max(Date.now(), this.radioStatusVersion + 1);
			this.applyImpostorRadio();
		}
		if (!pending) this.audio.setLocalRadioPending(false);
	}

	private isJackalRadioPlayer(state: AmongUsState, player: Player): boolean {
		return state.mod === 'SUPER_NEW_ROLES' && isSnrJackalTeam(player.snrRole);
	}

	private getNosRadios(state: AmongUsState, player: Player) {
		if (state.mod !== 'NoS') return undefined;
		if (player.isLocal) return state.nosRadios;
		const report = this.snapshot.nosRadiosByPlayer[player.id];
		return report?.clientId === player.clientId ? report.radios : undefined;
	}

	private senderNosRadioKind(state: AmongUsState, sender: Player): number | undefined {
		const selected = sender.isLocal ? this.activeNosRadioKind : this.nosRadioKinds[sender.clientId];
		return resolveNosRadioKind(this.getNosRadios(state, sender), selected);
	}

	private canNosJackalRadioReach(state: AmongUsState, sender: Player, listener: Player): boolean {
		return (
			this.senderNosRadioKind(state, sender) === 1 &&
			canHearNosJackalRadio(this.getNosRadios(state, sender), listener.id)
		);
	}

	private canNosImpostorRadioReach(state: AmongUsState, sender: Player, listener: Player): boolean {
		if (this.senderNosRadioKind(state, sender) !== NOS_IMPOSTOR_RADIO_KIND) return false;
		const radios = this.getNosRadios(state, sender);
		return (
			canHearNosImpostorRadio(radios, listener.id) ||
			(this.activeLobbySettings.impostorRadioOnlyMode === true &&
				listener.isDead &&
				!sender.isDead &&
				radios?.some((radio) => radio.kind === NOS_IMPOSTOR_RADIO_KIND) === true)
		);
	}

	private canNosRadioReach(state: AmongUsState, sender: Player, listener: Player): boolean {
		const kind = this.senderNosRadioKind(state, sender);
		if (kind === undefined) return false;
		return canReceiveNosRadio(
			this.getNosRadios(state, sender)?.filter((radio) => radio.kind === kind),
			listener.id,
			this.activeLobbySettings
		);
	}

	private canUseRadio(state: AmongUsState, player: Player): boolean {
		if (state.mod !== 'NoS') state = this.getEffectiveGameState(state);
		player = state.players?.find((value) => value.id === player.id && value.clientId === player.clientId) ?? player;
		if (state.mod === 'NoS') {
			const kind = player.isLocal ? this.heldNosRadio.kind : undefined;
			const radios = this.getNosRadios(state, player);
			return canUseNosRadio(
				kind === undefined ? radios : radios?.filter((radio) => radio.kind === kind),
				this.activeLobbySettings
			);
		}
		if (this.isJackalRadioPlayer(state, player)) {
			return (
				this.activeLobbySettings.jackalRadioEnabled === true && this.activeLobbySettings.impostorRadioOnlyMode !== true
			);
		}
		return (
			isPlayerImpostor(state.mod, player) &&
			(this.activeLobbySettings.impostorRadioEnabled || this.activeLobbySettings.impostorRadioOnlyMode)
		);
	}

	private areRadioPartners(state: AmongUsState, first: Player, second: Player): boolean {
		if (state.mod === 'NoS') return this.canNosRadioReach(state, second, first);
		if (!this.areRadioTeammates(state, first, second)) return false;
		if (this.isJackalRadioPlayer(state, first)) {
			return (
				this.activeLobbySettings.jackalRadioEnabled === true && this.activeLobbySettings.impostorRadioOnlyMode !== true
			);
		}
		return this.activeLobbySettings.impostorRadioEnabled || this.activeLobbySettings.impostorRadioOnlyMode;
	}

	private areRadioTeammates(state: AmongUsState, first: Player, second: Player): boolean {
		if (state.mod !== 'NoS') state = this.getEffectiveGameState(state);
		first = state.players?.find((player) => player.clientId === first.clientId && player.id === first.id) ?? first;
		second = state.players?.find((player) => player.clientId === second.clientId && player.id === second.id) ?? second;
		if (state.mod === 'NoS') return this.canNosRadioReach(state, first, second);
		if (this.isJackalRadioPlayer(state, first)) return this.isJackalRadioPlayer(state, second);
		return (
			isPlayerImpostor(state.mod, first) &&
			isPlayerImpostor(state.mod, second) &&
			!this.isJackalRadioPlayer(state, second)
		);
	}

	getVisibleRadioClientIds(state: AmongUsState): number[] {
		const local = state.players?.find((player) => player.isLocal);
		if (!local || (state.mod !== 'NoS' && !this.canUseRadio(state, local))) return [];
		const playersByClientId = new Map<number, Player>();
		state.players?.forEach((player) => {
			if (!playersByClientId.has(player.clientId)) playersByClientId.set(player.clientId, player);
		});
		return this.snapshot.impostorRadioClientIds.filter((clientId) => {
			const sender = playersByClientId.get(clientId);
			return (
				!!sender && (sender.isLocal ? this.canUseRadio(state, sender) : this.areRadioPartners(state, local, sender))
			);
		});
	}

	private updatePeerAudio(state: AmongUsState, myPlayer: Player | undefined): void {
		if (!state.players || !myPlayer) {
			this.patch({ cloneTalking: {} });
			return;
		}

		const settings = SettingsStore.store;
		const activeLobbySettings = this.activeLobbySettings;
		const playerSocketIds = this.connection.playerSocketIds;
		const handledPeerIds: string[] = [];
		const otherTalking = { ...this.snapshot.otherTalking };
		let talkingChanged = false;

		for (const player of state.players) {
			if (player.isLocal || player.clientId === myPlayer.clientId) continue;
			const peerId = playerSocketIds[player.clientId];
			if (!peerId || !this.audio.hasPeer(peerId)) continue;

			handledPeerIds.push(peerId);
			let gain = this.audio.applyVoiceAudio(
				peerId,
				state,
				settings,
				activeLobbySettings,
				myPlayer,
				player,
				this.snapshot.impostorRadioClientId,
				this.snapshot.impostorRadioClientIds,
				this.canNosJackalRadioReach(state, player, myPlayer),
				this.canNosImpostorRadioReach(state, player, myPlayer)
			);
			if (gain === null) continue;

			if (
				this.audio.deafened ||
				(this.playerConfigs[player.playerConfigId] ?? this.playerConfigs[player.nameHash])?.isMuted
			) {
				gain = 0;
				this.audio.stopPeerDeathEcho(peerId);
			}

			if (gain > 0) {
				const playerVolume = (this.playerConfigs[player.playerConfigId] ?? this.playerConfigs[player.nameHash])?.volume;
				gain = playerVolume === undefined ? gain : gain * playerVolume;
				if (myPlayer.isDead && !player.isDead) {
					gain = gain * (settings.crewVolumeAsGhost / 100);
				}
				gain = gain * (settings.masterVolume / 100);
			}

			this.audio.setPeerGain(peerId, gain, player);
			const echoConfig = this.playerConfigs[player.playerConfigId] ?? this.playerConfigs[player.nameHash];
			this.audio.setMegaphonePlaybackVolume(
				peerId,
				this.audio.deafened || echoConfig?.isMuted ? 0 : ((echoConfig?.volume ?? 1) * settings.masterVolume) / 100
			);

			const talking = Boolean(this.otherVAD[player.clientId]) && gain > 0;
			if (talking !== otherTalking[player.clientId]) {
				otherTalking[player.clientId] = talking;
				talkingChanged = true;
			}
		}

		this.audio.silencePeersExcept(handledPeerIds);
		this.updateCloneTalking(state);

		if (talkingChanged) {
			this.patch({ otherTalking });
		}
	}

	private updateCloneTalking(state: AmongUsState): void {
		const cloneTalking: ClientBoolMap = {};
		for (const player of state.players) {
			if (!player.disconnected && this.audio.isCloneTalking(player.id)) cloneTalking[player.clientId] = true;
		}
		if (JSON.stringify(cloneTalking) !== JSON.stringify(this.snapshot.cloneTalking ?? {})) this.patch({ cloneTalking });
	}

	private publishMobileAndObs(state: AmongUsState, myPlayer: Player | undefined): void {
		const settings = SettingsStore.store;
		if (!state.players) return;
		if (!this.connection.isMobileRunning && !settings.obsOverlay) return;

		if (this.connection.isMobileRunning) {
			this.connection.signalTo(state.lobbyCode + '_mobile', {
				...this.mobileCosmetics.frame(state),
				activeLobbySettings: this.activeLobbySettings,
			});
		}

		if (
			!settings.obsOverlay ||
			!settings.obsSecret ||
			settings.obsSecret.length !== 9 ||
			!(
				(state.gameState !== GameState.UNKNOWN && state.gameState !== GameState.MENU) ||
				state.oldGameState !== state.gameState
			)
		) {
			return;
		}

		const { playerColors } = gameStore.getSnapshot();
		const { socketClients, playerSocketIds, otherTalking, otherDead, talking } = this.snapshot;
		const visibleRadioClientIds = myPlayer ? this.getVisibleRadioClientIds(state) : [];
		const appearances = state.players.map((player) => obsAppearance(player, state.mod));
		const assetSession = `${state.lobbyCode}:${state.mod}`;
		this.obsSkinAssets.setActive(
			assetSession,
			appearances.flatMap(({ skinSource, bodyMaskSource }) => [skinSource, bodyMaskSource])
		);

		const obsVoiceState: ObsVoiceState = {
			overlayState: {
				gameState: state.gameState,
				players: state.players.map((player, index) => ({
					id: player.id,
					clientId: player.clientId,
					inVent: player.inVent && !this.snapshot.cloneTalking?.[player.clientId],
					isDead: player.isDead,
					name: player.name,
					hatId: appearances[index].hatId,
					petId: player.petId,
					skinId: appearances[index].skinId,
					visorId: appearances[index].visorId,
					skinSource: appearances[index].skinSource,
					bodyMaskSource: appearances[index].bodyMaskSource,
					disconnected: player.disconnected,
					isLocal: player.isLocal,
					bugged: player.bugged,
					// NoS snapshots can disappear between rounds; OBS still needs both fallback colors.
					realColor: playerColors[player.colorId] ?? DEFAULT_PLAYERCOLORS[0],
					...(state.mod === 'NoS'
						? { nosColor: nosDisplayColor(player) }
						: {
								colorId: player.colorId,
								shiftedColor: player.shiftedColor,
							}),
					usingRadio: visibleRadioClientIds.includes(player.clientId),
					connected:
						(playerSocketIds[player.clientId] &&
							socketClients[playerSocketIds[player.clientId]]?.clientId === player.clientId) ||
						false,
				})),
			},
			otherTalking: Object.fromEntries(
				state.players.map((p) => [p.clientId, !!otherTalking[p.clientId] || !!this.snapshot.cloneTalking?.[p.clientId]])
			),
			cloneTalking: this.snapshot.cloneTalking,
			otherDead,
			localTalking: talking || !!this.snapshot.cloneTalking?.[myPlayer?.clientId ?? -1],
			localIsAlive: !myPlayer?.isDead,
			mod: state.mod,
			oldMeetingHud: state.oldMeetingHud,
			snrMeeting: state.snrMeeting,
			assetSession,
		};

		const images = this.obsDiscord.attach(obsVoiceState, state, settings);
		const outfits = this.obsOutfits.attach(obsVoiceState, state, playerColors, settings.obsSecret);
		const payload = settings.obsSecret + JSON.stringify(obsVoiceState);
		if (!images && !outfits && payload === this.prev.obsPayload && Date.now() - this.prev.obsSentAt < 5000) return;
		this.prev.obsPayload = payload;
		this.prev.obsSentAt = Date.now();
		if (images) obsVoiceState.discordImages = images;
		if (outfits) obsVoiceState.outfitImages = outfits;

		this.connection.signalTo(settings.obsSecret, obsVoiceState);
	}

	private publishOverlayVoiceState(): void {
		if (!SettingsStore.store.enableOverlay) return;
		const state = gameStore.getSnapshot().gameState;
		if (!state) return;
		const myPlayer = state.players?.find((player) => player.isLocal);
		const { otherTalking, playerSocketIds, otherDead, socketClients, audioConnected, talking, muted, deafened } =
			this.snapshot;
		const visibleRadioClientIds = this.getVisibleRadioClientIds(state);

		ipcRenderer.send(IpcMessages.SEND_TO_OVERLAY, IpcOverlayMessages.NOTIFY_VOICE_STATE_CHANGED, {
			otherTalking,
			cloneTalking: this.snapshot.cloneTalking,
			playerSocketIds,
			otherDead,
			socketClients,
			audioConnected,
			localTalking: talking || !!this.snapshot.cloneTalking?.[myPlayer?.clientId ?? -1],
			localIsAlive: !myPlayer?.isDead,
			impostorRadioClientId: visibleRadioClientIds[0] ?? -1,
			impostorRadioClientIds: visibleRadioClientIds,
			muted,
			deafened,
			mod: state.mod,
		} as VoiceState);
	}
}
