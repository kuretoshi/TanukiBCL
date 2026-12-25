import { VoiceRoleSources } from '../../common/VoiceRoleSource';
import { ConnectionQuality, ConnectionQualitySampler } from './connectionQuality';
import io, { Socket } from 'socket.io-client';
import { Client, GameState, SocketClientMap, numberStringMap } from '../../common/AmongUsState';
import { ILobbySettings } from '../../common/ISettings';
import { GameInfo } from '../../common/GameInfo';
import { PublicLobby } from '../../common/PublicLobby';
import PeerConnection, { SignalData } from '../lib/PeerConnection';
import { TypedEmitter } from '../lib/TypedEmitter';
import { validateClientPeerConfig } from '../lib/validateClientPeerConfig';
import SettingsStore from '../settings/SettingsStore';
import { ClientPeerConfig, DEFAULT_ICE_CONFIG, DEFAULT_ICE_CONFIG_TURN } from './types';

const ICE_DISCONNECT_TIMEOUT_MS = 12000;
const PEER_CONNECT_TIMEOUT_MS = 30000;
const PEER_RETRY_DELAY_MS = 1000;
const MAX_PEER_RETRY_DELAY_MS = 15000;
const MOBILE_BEACON_INTERVAL_MS = 5000;

interface SocketError {
	message?: string;
}

interface MobilePlayerInfo {
	mobilePlayerInfo: {
		code: string;
		askingForHost: boolean;
		nosCosmeticIds?: string[];
	};
}

export interface ConnectionContext {
	isHost: boolean;
	lobbyCode: string;
	gameState: GameState;
	parsedHostId: number;
	activeLobbySettings: ILobbySettings;
}

interface ConnectionControllerEvents extends Record<string, unknown[]> {
	connected: [];
	disconnected: [];
	error: [string];
	serverHost: [number];
	socketClients: [SocketClientMap];
	peerStream: [peerId: string, stream: MediaStream];
	peerClosed: [peerId: string];
	peerReady: [peerId: string];
	peerQuality: [peerId: string, quality: ConnectionQuality | undefined];
	serverQuality: [quality: ConnectionQuality | undefined];
	peerData: [peerId: string, data: Record<string, unknown>];
	vad: [clientId: number, activity: boolean];
	voiceRoleControl: [from: string, client: Client | undefined, data: Record<string, unknown>];
	mobileDetected: [];
	mobileCosmeticsRequested: [ids: string[]];
	obsCosmeticsRequested: [from: string, secret: string, sources: string[]];
	lobbyReset: [];
}

export class ConnectionController extends TypedEmitter<ConnectionControllerEvents> {
	private socket?: Socket;
	private stream?: MediaStream;
	private outboundAudioEnabled = false;
	private radioRecipients: ReadonlySet<number> | null = null;
	private started = false;
	private currentLobby = '';
	private iceConfig: RTCConfiguration = DEFAULT_ICE_CONFIG;

	private qualityTimers = new Map<string, ReturnType<typeof setTimeout>>();
	private peers = new Map<string, PeerConnection>();
	private peerConnectionIds = new Map<string, string>();
	private peerOffers = new Map<string, string>();
	private iceDisconnectTimers = new Map<string, ReturnType<typeof setTimeout>>();
	private peerConnectTimers = new Map<string, ReturnType<typeof setTimeout>>();
	private peerRetryTimers = new Map<string, ReturnType<typeof setTimeout>>();
	private peerRetryAttempts = new Map<string, number>();
	private readonly voiceRoleSources = new VoiceRoleSources();
	private clients: SocketClientMap = {};
	private mobileBeaconTimer?: ReturnType<typeof setTimeout>;
	private mobileRunning = false;
	private serverPingMs: number | null = null;
	private serverPingStartedAt = 0;
	private serverPingEngine?: Socket['io']['engine'];
	private readonly onServerPing = (): void => {
		this.serverPingStartedAt = performance.now();
	};
	private readonly onServerPong = (): void => {
		if (!this.serverPingStartedAt) return;
		this.serverPingMs = Math.max(0, performance.now() - this.serverPingStartedAt);
		this.serverPingStartedAt = 0;
		this.emit('serverQuality', {
			rttMs: null,
			jitterMs: null,
			lossPercent: null,
			direct: false,
			serverPingMs: this.serverPingMs,
		});
	};

	private context: ConnectionContext = {
		isHost: false,
		lobbyCode: 'MENU',
		gameState: GameState.UNKNOWN,
		parsedHostId: 0,
		activeLobbySettings: {} as ILobbySettings,
	};

	get socketClients(): SocketClientMap {
		return this.clients;
	}
	get ownSocketId(): string | undefined {
		return this.socket?.id;
	}

	get playerSocketIds(): numberStringMap {
		const map: numberStringMap = {};
		for (const socketId of Object.keys(this.clients)) {
			map[this.clients[socketId].clientId] = socketId;
		}
		return this.voiceRoleSources.apply(map, this.clients);
	}

	get isMobileRunning(): boolean {
		return this.mobileRunning;
	}

	setMobileRunning(running: boolean): void {
		this.mobileRunning = running;
	}

	setContext(context: Partial<ConnectionContext>): void {
		this.context = { ...this.context, ...context };
	}

	start(serverUrl: string, stream: MediaStream): void {
		if (this.started) return;
		this.started = true;
		this.stream = stream;

		const socket = io(serverUrl, { transports: ['websocket'] });
		this.socket = socket;

		socket.on('error', (error: SocketError) => {
			if (error.message) this.emit('error', error.message);
			console.error('socketIO error:', error);
			this.voiceRoleSources.clear();
			this.currentLobby = 'MENU';
		});

		socket.on('connect', () => {
			this.serverPingEngine = socket.io.engine;
			this.serverPingEngine.on('ping', this.onServerPing);
			this.serverPingEngine.on('pong', this.onServerPong);
			this.emit('connected');
		});

		socket.on('disconnect', () => {
			this.detachServerPing();
			this.emit('serverQuality', undefined);
			this.currentLobby = 'MENU';
			this.destroyAllPeers();
			this.setClients({});
			this.emit('disconnected');
		});

		socket.on('setHost', (hostId: number) => this.emit('serverHost', hostId));

		socket.on('clientPeerConfig', (clientPeerConfig: ClientPeerConfig) => {
			if (!validateClientPeerConfig(clientPeerConfig)) {
				const errorsFormatted = (validateClientPeerConfig.errors ?? [])
					.map((error) => error.instancePath + ' ' + error.message)
					.join('\n');
				alert(
					`Server sent a malformed peer config. Default config will be used. See errors below:\n${errorsFormatted}`
				);
				return;
			}

			if (
				clientPeerConfig.forceRelayOnly &&
				!clientPeerConfig.iceServers.some((server) => server.urls.toString().includes('turn:'))
			) {
				alert('Server has forced relay mode enabled but provides no relay servers. Default config will be used.');
				return;
			}

			this.iceConfig = {
				iceTransportPolicy: clientPeerConfig.forceRelayOnly ? 'relay' : 'all',
				iceServers: clientPeerConfig.iceServers,
			};
		});

		socket.on('VAD', (data: { activity: boolean; client: Client; socketId: string }) => {
			this.emit('vad', data.client.clientId, data.activity);
		});

		socket.on('setClient', (socketId: string, client: Client) => {
			this.setClients({ ...this.clients, [socketId]: client });
		});

		socket.on('setClients', (clients: SocketClientMap) => {
			this.setClients(clients);
		});

		socket.on('join', (peer: string, client: Client) => {
			this.setClients({ ...this.clients, [peer]: client });
			if (!this.canReconnectPeer(peer) || this.peers.has(peer) || this.peerRetryTimers.has(peer)) return;
			this.createPeerConnection(peer, true, client);
		});

		socket.on('signal', ({ data, from, client }: { data: SignalData; from: string; client: Client }) => {
			if ((data as { type?: string }).type === 'obs-cosmetics-request') {
				const request = data as unknown as { secret?: unknown; sources?: unknown };
				if (typeof from === 'string' && typeof request.secret === 'string' && Array.isArray(request.sources))
					this.emit(
						'obsCosmeticsRequested',
						from,
						request.secret,
						request.sources.slice(0, 4).filter((source): source is string => typeof source === 'string')
					);
				return;
			}
			if ((data as { type?: string }).type === 'nos-voice-source') {
				if (this.voiceRoleSources.receive(client, data, this.context.lobbyCode, this.clients))
					this.emit('socketClients', this.clients);
				return;
			}
			if (['nos-voice-role', 'nos-host-voice'].includes((data as { type: string }).type)) {
				this.emit('voiceRoleControl', from, client, data as unknown as Record<string, unknown>);
				return;
			}
			if (
				(data as { type?: string }).type === 'bcl-control' &&
				typeof (data as { payload?: unknown }).payload === 'string' &&
				this.clients[from]
			) {
				try {
					this.emit(
						'peerData',
						from,
						JSON.parse((data as unknown as { payload: string }).payload) as Record<string, unknown>
					);
				} catch (error) {
					console.warn('Failed to parse relayed peer data', error);
				}
				return;
			}
			if (Object.prototype.hasOwnProperty.call(data, 'mobilePlayerInfo')) {
				const mobileData = data as unknown as MobilePlayerInfo;
				if (mobileData.mobilePlayerInfo.code === this.context.lobbyCode && this.context.gameState !== GameState.MENU) {
					this.mobileRunning = true;
					const requested = mobileData.mobilePlayerInfo.nosCosmeticIds;
					if (Array.isArray(requested))
						this.emit(
							'mobileCosmeticsRequested',
							requested.slice(0, 75).filter((id) => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id))
						);
					else this.emit('mobileDetected');
				}
				return;
			}

			if (!this.canReconnectPeer(from)) {
				console.warn('Signal from unknown socket, ignoring');
				return;
			}
			if (!Object.prototype.hasOwnProperty.call(data, 'type')) return;

			const existing = this.peers.get(from);
			if (data.type === 'offer') {
				if (this.peerOffers.get(from) === data.sdp && this.peerConnectionIds.get(from) === data.connectionId) return;
				// Both endpoints may retry at once. Keep exactly one of the competing offers.
				if (
					existing?.initiator &&
					(existing.connectionState === 'new' || existing.connectionState === 'connecting') &&
					socket.id! < from
				) {
					return;
				}
				const connection = this.createPeerConnection(from, false, client, data.connectionId);
				this.peerOffers.set(from, data.sdp);
				void connection.signal(data);
			} else if (existing) {
				// Older clients omit the ID; updated clients echo it for the entire handshake.
				if (data.connectionId !== undefined && data.connectionId !== this.peerConnectionIds.get(from)) return;
				if (data.type === 'answer' && !existing.initiator) return;
				void existing.signal(data);
			}
		});

		this.scheduleMobileBeacon();
	}

	stop(): void {
		if (!this.started) {
			this.removeAllListeners();
			return;
		}
		this.voiceRoleSources.clear();
		this.started = false;

		if (this.mobileBeaconTimer) {
			clearTimeout(this.mobileBeaconTimer);
			this.mobileBeaconTimer = undefined;
		}
		this.mobileRunning = false;
		this.detachServerPing();

		this.socket?.emit('leave');
		this.destroyAllPeers();
		this.socket?.close();
		this.socket = undefined;
		this.stream = undefined;
		this.radioRecipients = null;
		this.clients = {};
		this.currentLobby = '';
		this.removeAllListeners();
	}

	private detachServerPing(): void {
		this.serverPingEngine?.off('ping', this.onServerPing);
		this.serverPingEngine?.off('pong', this.onServerPong);
		this.serverPingEngine = undefined;
		this.serverPingStartedAt = 0;
		this.serverPingMs = null;
	}

	private scheduleMobileBeacon(): void {
		this.notifyMobilePlayers();
		this.mobileBeaconTimer = setTimeout(() => this.scheduleMobileBeacon(), MOBILE_BEACON_INTERVAL_MS);
	}

	private notifyMobilePlayers(): void {
		if (!this.started) return;
		const { gameState, lobbyCode, isHost } = this.context;
		if (!SettingsStore.store.mobileHost) return;
		if (gameState === GameState.MENU || gameState === GameState.UNKNOWN) return;

		this.socket?.emit('signal', {
			to: lobbyCode + '_mobile',
			data: { mobileHostInfo: { isHostingMobile: true, isGameHost: isHost } },
		});
	}

	joinLobby(
		lobbyCode: string,
		playerId: number,
		clientId: number,
		isHost: boolean,
		friendCode = '',
		playerUid = '',
		playerIdentifier = ''
	): void {
		if (!this.socket) return;

		if (lobbyCode === 'MENU') {
			this.leaveLobby();
			this.emit('lobbyReset');
			return;
		}

		if (this.currentLobby === lobbyCode) return;

		this.destroyAllPeers();
		this.setClients({});
		this.socket.emit('leave');
		this.socket.emit('id', playerId, clientId, friendCode, playerUid, playerIdentifier);
		this.socket.emit('join', lobbyCode, playerId, clientId, isHost);
		this.voiceRoleSources.clear();
		this.currentLobby = lobbyCode;
		this.emit('lobbyReset');
	}

	leaveLobby(): void {
		this.voiceRoleSources.clear();
		this.currentLobby = 'MENU';
		this.socket?.emit('leave');
		this.destroyAllPeers();
		this.setClients({});
	}

	emitId(playerId: number, clientId: number, friendCode = '', playerUid = '', playerIdentifier = ''): void {
		this.socket?.emit('id', playerId, clientId, friendCode, playerUid, playerIdentifier);
	}

	emitSetHost(lobbyCode: string, clientId: number): void {
		this.socket?.emit('setHost', lobbyCode, clientId);
	}

	emitVad(talking: boolean): void {
		this.socket?.emit('VAD', talking);
	}

	publishLobby(lobbyCode: string, lobby: Omit<PublicLobby, 'stateTime'>): void {
		this.socket?.emit('lobby', lobbyCode, lobby);
	}

	sendGameInfo(gameInfo: GameInfo): void {
		this.socket?.emit('gameinfo', gameInfo);
	}

	signalTo(target: string, data: unknown): void {
		this.socket?.emit('signal', { to: target, data });
	}

	replaceOutboundTrack(track: MediaStreamTrack, enabled: boolean): void {
		this.stream = new MediaStream([track]);
		this.outboundAudioEnabled = enabled;
		for (const [peerId, peer] of this.peers) {
			peer.replaceAudioTrack(track, this.canSendAudio(peerId));
		}
	}

	setOutboundAudioEnabled(enabled: boolean): void {
		if (this.outboundAudioEnabled === enabled) return;
		this.outboundAudioEnabled = enabled;
		this.updateOutboundAudio();
	}

	setRadioRecipients(recipients: ReadonlySet<number> | null): void {
		if (this.radioRecipients === recipients) return;
		this.radioRecipients = recipients;
		this.updateOutboundAudio();
	}

	private canSendAudio(peerId: string): boolean {
		if (!this.outboundAudioEnabled) return false;
		if (!this.radioRecipients) return true;
		const client = this.clients[peerId];
		return !!client && this.radioRecipients.has(client.clientId);
	}

	private updateOutboundAudio(): void {
		for (const [peerId, peer] of this.peers) peer.setOutboundAudioEnabled(this.canSendAudio(peerId));
	}

	broadcast(payload: string): void {
		for (const peer of this.peers.values()) {
			if (!peer.writable) continue;
			try {
				peer.send(payload);
			} catch (error) {
				console.warn('Failed to send to peer:', error);
			}
		}
	}

	sendToPeers(peerIds: string[], payload: string): number {
		let sent = 0;
		for (const peerId of peerIds) {
			const peer = this.peers.get(peerId);
			if (!peer?.writable) continue;
			try {
				peer.send(payload);
				sent++;
			} catch (error) {
				console.warn('Failed to send to peer:', error);
			}
		}
		return sent;
	}

	sendControlToPeers(peerIds: string[], payload: string): number {
		const sent = this.sendToPeers(peerIds, payload);
		if (this.socket?.connected) {
			for (const peerId of peerIds) {
				if (!this.clients[peerId]) continue;
				this.socket.emit('signal', { to: peerId, data: { type: 'bcl-control', payload } });
			}
		}
		return sent;
	}

	getClient(peerId: string): Client | undefined {
		return this.clients[peerId];
	}

	destroyAllPeers(): void {
		for (const peerId of new Set([...this.peers.keys(), ...this.peerRetryTimers.keys()])) {
			this.disconnectPeer(peerId);
		}
	}

	disconnectPeer(peerId: string): void {
		this.destroyPeer(peerId);
		this.peerRetryAttempts.delete(peerId);
	}

	private clearPeerTimer(timers: Map<string, ReturnType<typeof setTimeout>>, peerId: string): void {
		const timer = timers.get(peerId);
		if (timer !== undefined) clearTimeout(timer);
		timers.delete(peerId);
	}

	private destroyPeer(peerId: string): void {
		this.clearPeerTimer(this.qualityTimers, peerId);
		this.clearPeerTimer(this.iceDisconnectTimers, peerId);
		this.clearPeerTimer(this.peerConnectTimers, peerId);
		this.clearPeerTimer(this.peerRetryTimers, peerId);
		this.peerConnectionIds.delete(peerId);
		this.peerOffers.delete(peerId);

		const connection = this.peers.get(peerId);
		if (!connection) return;

		// Remove ownership before close callbacks can run.
		this.peers.delete(peerId);
		connection.destroy();
		this.emit('peerClosed', peerId);
	}

	private setClients(clients: SocketClientMap): void {
		this.clients = clients;
		this.updateOutboundAudio();
		for (const peerId of new Set([...this.peers.keys(), ...this.peerRetryTimers.keys()])) {
			if (!clients[peerId]) this.disconnectPeer(peerId);
		}
		this.emit('socketClients', this.clients);
	}

	private canReconnectPeer(peerId: string): boolean {
		return Boolean(
			this.started &&
			this.stream &&
			this.socket?.connected &&
			this.socket.id !== peerId &&
			this.currentLobby &&
			this.currentLobby !== 'MENU' &&
			this.clients[peerId]
		);
	}

	private retryPeer(peerId: string, connection: PeerConnection, reason: string): void {
		if (this.peers.get(peerId) !== connection) return;
		this.destroyPeer(peerId);
		if (!this.canReconnectPeer(peerId)) {
			this.peerRetryAttempts.delete(peerId);
			return;
		}

		const attempt = this.peerRetryAttempts.get(peerId) ?? 0;
		const delay = Math.min(PEER_RETRY_DELAY_MS * 2 ** Math.min(attempt, 4), MAX_PEER_RETRY_DELAY_MS);
		this.peerRetryAttempts.set(peerId, attempt + 1);
		console.warn('Reconnecting peer', peerId, 'in', delay, 'ms:', reason);
		this.peerRetryTimers.set(
			peerId,
			setTimeout(() => {
				this.peerRetryTimers.delete(peerId);
				if (!this.canReconnectPeer(peerId) || this.peers.has(peerId)) return;
				this.createPeerConnection(peerId, true, this.clients[peerId]);
			}, delay)
		);
	}

	private createPeerConnection(
		peer: string,
		initiator: boolean,
		client: Client,
		connectionId: string | undefined = initiator ? crypto.randomUUID() : undefined
	): PeerConnection {
		this.destroyPeer(peer);
		// Retire refreshed sockets, retaining an explicitly paired phone across PC reconnects.
		const clients = { ...this.clients };
		const preferred = this.voiceRoleSources.apply({}, clients)[client.clientId];
		for (const [oldPeer, oldClient] of Object.entries(clients)) {
			if (oldPeer !== peer && oldClient.clientId === client.clientId && oldPeer !== preferred) delete clients[oldPeer];
		}
		this.setClients({ ...clients, [peer]: client });

		const config = SettingsStore.store.natFix ? DEFAULT_ICE_CONFIG_TURN : this.iceConfig;
		const connection = new PeerConnection({
			stream: this.stream as MediaStream,
			initiator,
			config,
			outboundAudioEnabled: this.canSendAudio(peer),
		});
		this.peers.set(peer, connection);
		const sampler = new ConnectionQualitySampler();
		const sampleQuality = async (): Promise<void> => {
			let quality: ConnectionQuality | undefined;
			try {
				if (connection.connectionState === 'connected') {
					quality = { ...sampler.read(await connection.getStats()), serverPingMs: this.serverPingMs };
				}
			} catch {
				// Closing a peer while getStats is pending is expected.
			}
			if (this.peers.get(peer) !== connection) return;
			this.emit('peerQuality', peer, connection.connectionState === 'connected' ? quality : undefined);
			this.qualityTimers.set(
				peer,
				setTimeout(() => void sampleQuality(), 3000)
			);
		};
		void sampleQuality();
		if (connectionId !== undefined) this.peerConnectionIds.set(peer, connectionId);
		this.peerConnectTimers.set(
			peer,
			setTimeout(() => this.retryPeer(peer, connection, 'connection timed out'), PEER_CONNECT_TIMEOUT_MS)
		);

		connection.on('connect', () => {
			if (this.peers.get(peer) !== connection) return;
			this.emit('peerReady', peer);
			this.clearPeerTimer(this.peerConnectTimers, peer);
			this.clearPeerTimer(this.iceDisconnectTimers, peer);
			this.peerRetryAttempts.delete(peer);
			setTimeout(() => {
				if (this.peers.get(peer) !== connection || !this.context.isHost || !connection.writable) return;
				try {
					connection.send(JSON.stringify(this.context.activeLobbySettings));
				} catch (error) {
					console.warn('failed to send lobby settings: ', error);
				}
			}, 1000);
		});

		connection.on('iceStateChange', (iceState: RTCIceConnectionState) => {
			if (this.peers.get(peer) !== connection) return;
			if (iceState !== 'connected' && iceState !== 'completed') this.emit('peerQuality', peer, undefined);
			if (iceState === 'failed' || iceState === 'closed') {
				this.retryPeer(peer, connection, `ICE ${iceState}`);
				return;
			}
			if (iceState === 'connected' || iceState === 'completed') {
				this.clearPeerTimer(this.iceDisconnectTimers, peer);
				return;
			}

			if (iceState === 'disconnected' && !this.iceDisconnectTimers.has(peer)) {
				this.iceDisconnectTimers.set(
					peer,
					setTimeout(() => this.retryPeer(peer, connection, 'ICE stayed disconnected'), ICE_DISCONNECT_TIMEOUT_MS)
				);
			}
		});

		connection.on('stream', (stream: MediaStream) => {
			if (this.peers.get(peer) !== connection) return;
			this.emit('peerStream', peer, stream);
		});

		connection.on('signal', (data) => {
			if (this.peers.get(peer) !== connection || !this.socket?.connected) return;
			this.socket.emit('signal', { data: { ...data, connectionId }, to: peer });
		});

		connection.on('data', (data) => {
			if (this.peers.get(peer) !== connection) return;
			try {
				this.emit('peerData', peer, JSON.parse(data) as Record<string, unknown>);
			} catch (error) {
				console.warn('Failed to parse peer data', error);
			}
		});

		connection.on('close', () => this.retryPeer(peer, connection, 'connection closed'));

		connection.on('error', (error) => {
			this.retryPeer(peer, connection, error.message);
		});

		return connection;
	}
}
