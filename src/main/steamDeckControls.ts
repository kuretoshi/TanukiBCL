import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { WebContents } from 'electron';
import { GameState, type AmongUsState, type Player } from '../common/AmongUsState';
import { isPlayerImpostor } from '../common/Impostor';
import { NOS_IMPOSTOR_RADIO_KIND } from '../common/nosRadio';
import type { ILobbySettings, ISettings, SocketConfig } from '../common/ISettings';
import { IpcMessages, IpcRendererMessages } from '../common/ipc-messages';
import { steamDeckLobby, type SteamDeckVoiceState } from '../common/steamDeckLobby';
import { defaultVoiceServerUrl, normalizeVoiceServerUrl } from '../common/voiceServerUrl';
import settingsStore, { currentSettings, setSetting, setVoiceServer } from './settingsStore';
import type { SpeechDictionaryContext } from './localSpeechSettings';
import { localSpeechStatus, setLocalSpeech } from './localStoneSpeech';
import { startSteamDeckControlSocket } from './steamDeckControlSocket';
import { createLobbyEditor } from './steamDeckLobbyEditor';
import { createSteamDeckRadioHold } from './steamDeckRadio';

const overlayPositions = new Set(['left', 'right', 'top', 'bottom_left', 'left1', 'right1', 'hidden']);
let controlsWindowId: string | undefined;

export function isSteamDeckControlsWindow(xid: string): boolean {
	return xid === controlsWindowId;
}

function playerConfig(settings: ISettings, player: Player): SocketConfig {
	const saved = settings.playerConfigMap[player.playerConfigId] ?? settings.playerConfigMap[player.nameHash];
	return { volume: saved?.volume ?? 1, isMuted: saved?.isMuted ?? false };
}

function canEditLobbyVoiceEffect(game: AmongUsState | undefined, settings: ILobbySettings): boolean {
	return game?.isHost === true && game.gameState === GameState.LOBBY && !settings.impostorRadioOnlyMode;
}

export function startSteamDeckControls(contents: WebContents, readGame: () => SpeechDictionaryContext): void {
	const display = process.env.BETTERCREWLINK_GAME_DISPLAY;
	if (!display) return;

	const script = join(process.resourcesPath, 'steam-deck', 'controls.py');
	const env: NodeJS.ProcessEnv = { ...process.env, DISPLAY: display, GDK_BACKEND: 'x11' };
	delete env.LD_PRELOAD;
	const controls = spawn('python3', ['-u', script], {
		env,
		stdio: ['pipe', 'pipe', 'inherit'],
	});
	const messages = createInterface({ input: controls.stdout });
	const emptyVoice: SteamDeckVoiceState = { ready: false, muted: false, deafened: false, connected: false };
	let voice = emptyVoice;
	const editor = createLobbyEditor();
	let xid: string | undefined;
	let ready = false;
	const radio = createSteamDeckRadioHold((pressed, pending) => {
		if (contents.isDestroyed()) return;
		// On a lost release, mute before reopening the normal meeting channel.
		if (pending) contents.send(IpcRendererMessages.RADIO_PENDING, true);
		contents.send(IpcRendererMessages.IMPOSTOR_RADIO, pressed);
		if (!pending) contents.send(IpcRendererMessages.RADIO_PENDING, false);
	});

	function localRadioPlayer(game: AmongUsState | undefined): Player | undefined {
		if (!voice.ready || !voice.connected || contents.isDestroyed()) return;
		if (game?.gameState !== GameState.TASKS && game?.gameState !== GameState.DISCUSSION) return;
		return game.players?.find((player) => player.isLocal && !player.isDead && !player.disconnected && !player.bugged);
	}

	function radioAvailable(game: AmongUsState | undefined): boolean {
		const local = localRadioPlayer(game);
		if (!local) return false;
		return game.mod === 'NoS'
			? (game.nosRadios?.some((channel) => channel.kind === NOS_IMPOSTOR_RADIO_KIND) ?? false)
			: isPlayerImpostor(game.mod, local);
	}

	function otherPlayers(): Player[] {
		const { state: game } = readGame();
		if (!game || game.gameState === GameState.MENU || game.gameState === GameState.UNKNOWN) return [];
		return (game.players ?? []).filter((player) => !player.isLocal && !player.isDummy && !player.disconnected);
	}

	function getState(forDecky = false) {
		const settings = currentSettings();
		const {
			masterVolume,
			overlayPosition,
			compactOverlay,
			voiceEffectStrength,
			snrPushReverbStrength,
			myLobbySettings,
		} = settings;
		const context = readGame();
		const { state: game } = context;
		const lobbyVoiceEffect = game?.isHost
			? { enabled: myLobbySettings.voiceEffectEnabled, editable: canEditLobbyVoiceEffect(game, myLobbySettings) }
			: undefined;
		const serverURL = normalizeVoiceServerUrl(settings.serverURL);
		const serverURLs = [
			...new Set([defaultVoiceServerUrl, ...settings.serverURLs.map(normalizeVoiceServerUrl), serverURL]),
		].filter((url): url is string => url !== undefined);
		const players = otherPlayers().map((player) => {
			const config = playerConfig(settings, player);
			return {
				id: player.playerConfigId,
				clientId: player.clientId,
				name: player.name.slice(0, 64),
				volume: Math.min(200, Math.max(0, Math.round(config.volume * 100))),
				muted: config.isMuted,
			};
		});
		return {
			ready: voice.ready,
			connected: voice.connected,
			muted: voice.muted,
			deafened: voice.deafened,
			speakerMuted: !contents.isDestroyed() && contents.audioMuted,
			lobby: forDecky ? steamDeckLobby(game, settings, voice, editor.session(context)) : undefined,
			radioAvailable: radioAvailable(game),
			masterVolume,
			overlayPosition,
			compactOverlay,
			voiceEffectStrength,
			snrPushReverbStrength,
			lobbyVoiceEffect,
			serverURL,
			serverURLs,
			players,
			speechDictionary: true,
		};
	}

	function publish(): void {
		if (!ready || !controls.stdin.writable) return;
		controls.stdin.write(JSON.stringify(getState()) + '\n');
	}

	function applyControl(line: string): boolean {
		if (line.startsWith('lobby-set ')) {
			return editor.apply(readGame(), voice, line.slice('lobby-set '.length));
		}
		const [action, value, extra] = line.split(' ');
		if (extra !== undefined) return false;
		switch (action) {
			case 'impostor-radio': {
				if (value === 'false') {
					radio.release();
					return true;
				}
				const { state: game } = readGame();
				const local = localRadioPlayer(game);
				if (value !== 'true' || !local) return false;
				// NoS can briefly lose RadioData at phase changes. The renderer mutes the held key until it returns.
				if (game.mod !== 'NoS' && !isPlayerImpostor(game.mod, local)) return false;
				radio.hold();
				return true;
			}
			case 'refresh':
			case 'mute':
				if (value !== undefined || !voice.ready || contents.isDestroyed()) return false;
				contents.send(action === 'refresh' ? IpcRendererMessages.REFRESH_VOICE : IpcRendererMessages.TOGGLE_MUTE);
				return true;
			case 'speaker-mute':
				if ((value !== 'true' && value !== 'false') || !voice.ready || contents.isDestroyed()) return false;
				// Mute only this window's playback. Deafen would also disable the outgoing microphone.
				contents.audioMuted = value === 'true';
				return true;
			case 'volume':
				if (!/^\d{1,3}$/.test(value) || Number(value) > 200) return false;
				setSetting('masterVolume', Number(value));
				return true;
			case 'voice-effect-strength':
			case 'snr-reverb-strength':
				if (!/^\d{1,3}$/.test(value) || Number(value) > 100) return false;
				setSetting(action === 'voice-effect-strength' ? 'voiceEffectStrength' : 'snrPushReverbStrength', Number(value));
				return true;
			case 'lobby-voice-effect': {
				if (value !== 'true' && value !== 'false') return false;
				const lobby = currentSettings().myLobbySettings;
				if (!canEditLobbyVoiceEffect(readGame().state, lobby)) return false;
				setSetting('myLobbySettings.voiceEffectEnabled', value === 'true');
				return true;
			}
			case 'player-volume':
			case 'player-mute': {
				const [id, input, trailing] = value?.split(':') ?? [];
				if (trailing !== undefined) return false;
				const player = otherPlayers().find((candidate) => String(candidate.playerConfigId) === id);
				if (!player) return false;
				const config = playerConfig(currentSettings(), player);
				if (action === 'player-volume') {
					if (!/^\d{1,3}$/.test(input) || Number(input) > 200) return false;
					config.volume = Number(input) / 100;
				} else {
					if (input !== 'true' && input !== 'false') return false;
					config.isMuted = input === 'true';
				}
				setSetting(`playerConfigMap.${player.playerConfigId}`, config);
				return true;
			}
			case 'position':
				if (!overlayPositions.has(value)) return false;
				setSetting('overlayPosition', value);
				return true;
			case 'compact':
				if (value !== 'true' && value !== 'false') return false;
				setSetting('compactOverlay', value === 'true');
				return true;
			case 'shared-speech':
				return (value === 'true' || value === 'false') && setLocalSpeech(value === 'true');
			case 'server': {
				const url = value && normalizeVoiceServerUrl(value);
				if (!url) return false;
				setVoiceServer(url);
				return true;
			}
			default:
				return false;
		}
	}

	const closeSocket = startSteamDeckControlSocket(
		() => ({ ...getState(true), sharedSpeech: localSpeechStatus() }),
		applyControl,
		readGame
	);
	messages.on('line', (line) => {
		const window = /^window (\d+)$/.exec(line);
		if (!window) {
			applyControl(line);
			return;
		}
		xid = window[1];
		controlsWindowId = xid;
		ready = true;
		publish();
	});
	const unsubscribeSettings = settingsStore.onDidAnyChange(publish);
	const onVoiceState = (_event: Electron.IpcMainEvent, state: typeof emptyVoice) => {
		voice = state;
		publish();
	};
	const resetVoice = () => {
		radio.release();
		voice = emptyVoice;
		publish();
	};
	contents.ipc.on(IpcMessages.STEAM_DECK_VOICE_STATE, onVoiceState);
	contents.on('did-start-loading', resetVoice);
	contents.on('render-process-gone', resetVoice);
	contents.once('destroyed', () => {
		radio.release();
		closeSocket();
		controls.kill();
		unsubscribeSettings();
	});

	controls.stdin.on('error', (error: NodeJS.ErrnoException) => {
		if (error.code !== 'EPIPE') console.warn('Steam Deck controls:', error.message);
	});
	controls.once('error', (error) => console.warn('Could not open Steam Deck controls:', error.message));
	controls.once('close', () => {
		ready = false;
		if (controlsWindowId === xid) controlsWindowId = undefined;
		messages.close();
	});
}
