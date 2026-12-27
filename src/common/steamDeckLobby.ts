import { GameState, type AmongUsState } from './AmongUsState';
import { RADIO_ONLY_FORCED_SETTINGS } from './radioOnlySettings';
import { tohGhostRoleEnabled, tohGhostRoleGroups } from './TohGhostRoles';
import { defaultLobbySettings } from './defaultLobbySettings';
import type { ILobbySettings, ISettings } from './ISettings';
import { displayHostName, isToh4eHostName } from './Mods';

export interface SteamDeckVoiceState {
	ready: boolean;
	muted: boolean;
	deafened: boolean;
	connected: boolean;
	lobbyCode?: string;
	hostId?: number;
	hostSettings?: ILobbySettings | null;
}

type Setting = [label: string, key: keyof ILobbySettings];
export type LobbyInput = boolean | number | string;
export type LobbyEdit = { key: keyof ILobbySettings; value: LobbyInput; locked?: boolean };
type Group = { title: string; rows: { label: string; host: string | null; mine: string; edit?: LobbyEdit }[] };

function editField(settings: ILobbySettings, key: keyof ILobbySettings): LobbyEdit | undefined {
	const value = settings[key] ?? defaultLobbySettings[key];
	if (typeof value !== 'boolean' && typeof value !== 'string' && typeof value !== 'number') return;
	const locked =
		settings.impostorRadioOnlyMode &&
		(key === 'maxDistance' ||
			(key !== 'impostorRadioOnlyMode' && key !== 'snrPushReverb' && Object.hasOwn(RADIO_ONLY_FORCED_SETTINGS, key)));
	return { key, value, locked };
}

function valueText(settings: ILobbySettings, key: keyof ILobbySettings): string {
	const value = settings[key] ?? defaultLobbySettings[key];
	if (key === 'tohGhostRoles') {
		if (!value || typeof value !== 'object') return settings.tohNeutralKillerHaunting ? '全員' : 'なし';
		return (
			Object.keys(value)
				.filter((role) => value[role] === true)
				.sort()
				.join('、')
				.slice(0, 512) || 'なし'
		);
	}
	if (key === 'nosGluttonySwallowVoice') {
		if (value === 'quiet') return '小声';
		if (value === 'normal') return '通常';
		return '消音';
	}
	if (key === 'publicLobby_title') return typeof value === 'string' && value ? value.slice(0, 128) : '未設定';
	if (key === 'publicLobby_language')
		return value === 'ja' ? '日本語' : typeof value === 'string' ? value.slice(0, 16) : '—';
	if (key === 'maxDistance') return Number.isFinite(value) ? String(value) : '—';
	return value === true ? 'ON' : 'OFF';
}

// Only send the displayed fields to Decky. A peer may include unrelated data in its settings packet.
export function steamDeckLobby(
	game: AmongUsState | undefined,
	{ myLobbySettings: mine, hideCode }: Pick<ISettings, 'myLobbySettings' | 'hideCode'>,
	voice: SteamDeckVoiceState,
	editSession?: string
) {
	const inLobby =
		!!game?.lobbyCode &&
		game.lobbyCode !== 'MENU' &&
		game.gameState !== GameState.MENU &&
		game.gameState !== GameState.UNKNOWN;
	const sameLobby = inLobby && game.lobbyCode === voice.lobbyCode;
	const hostId = game && game.hostId > 0 ? game.hostId : sameLobby ? voice.hostId : undefined;
	const self = inLobby && (game.isHost || (!!hostId && hostId === game.clientId));
	const player = inLobby && hostId ? game.players?.find((p) => p.clientId === hostId && !p.disconnected) : undefined;
	const host = self
		? mine
		: sameLobby && voice.connected && hostId && hostId === voice.hostId
			? voice.hostSettings
			: null;
	const groups: Group[] = [];
	let roleGroups;
	function group(title: string, settings: Setting[]) {
		const rows = settings.map(([label, key]) => ({
			label,
			host: host ? valueText(host, key) : null,
			mine: valueText(mine, key),
			...(editSession ? { edit: editField(mine, key) } : {}),
		}));
		groups.push({ title, rows });
	}

	group('近接通話', [
		['ボイスの距離', 'maxDistance'],
		['壁越しの声を遮断', 'wallsBlockAudio'],
		['視界内の声のみ', 'visionHearing'],
		['ボイスエフェクト', 'voiceEffectEnabled'],
		['通信妨害で消音', 'commsSabotage'],
		['カメラ越しの声', 'hearThroughCameras'],
	]);
	group('通話ルール', [
		['幽霊のみ', 'deadOnly'],
		['会議・ロビーのみ', 'meetingGhostOnly'],
	]);
	group('インポスター', [
		['ラジオ', 'impostorRadioEnabled'],
		['ラジオ専用モード', 'impostorRadioOnlyMode'],
		['幽霊の声が聞こえる', 'haunting'],
		['ベント内で外の声が聞こえる', 'hearImpostorsInVents'],
		['ベント内で仲間と会話', 'impostersHearImpostersInvent'],
	]);
	if (game?.mod === 'NoS') {
		group('NoS', [
			['大きさで声が変化', 'nosSizeVoiceEffect'],
			['ろくろ首の声', 'nosRokurokubiVoiceEffect'],
			['バーサーカーの声', 'nosBerserkerVoiceEffect'],
			['ジャッカルラジオ', 'jackalRadioEnabled'],
			['第三陣営のキル役に幽霊の声が届く', 'nosNeutralKillerHaunting'],
			['バスカーの偽装死中の声を隠す', 'nosBuskerReviveHideVoice'],
			['フィクサーの妨害で消音', 'nosFixerJammingVoiceBlock'],
			['フィクサーの妨害で声がこもる', 'nosFixerJammingLowpass'],
		]);
		if (game.nosAddonIds?.includes('UchuAddon')) {
			group('UchuAddon', [
				['シトラスの声', 'nosCitrusVoiceEffect'],
				['虹色スターの残響', 'nosRainbowStarEcho'],
				['グラトニーに飲まれた人の声', 'nosGluttonySwallowVoice'],
			]);
		}
	} else if (game?.mod === 'SUPER_NEW_ROLES') {
		group('SNR', [
			['ジャンボの声', 'snrJumboVoice'],
			['突き落としの残響', 'snrPushReverb'],
			['バスカーの偽装死中の声を隠す', 'snrBuskerReviveHideVoice'],
			['第三陣営のキル役に幽霊の声が届く', 'jackalHaunting'],
			['ジャッカルラジオ', 'jackalRadioEnabled'],
			['ジャッカルがベント内で外の声を聞く', 'jackalHearOutsideVents'],
			['ジャッカルがベント内で会話', 'jackalTalkInVents'],
		]);
		group('サイドキック', [
			['幽霊の声が聞こえる', 'sidekickHaunting'],
			['ベント内で外の声が聞こえる', 'sidekickHearOutsideVents'],
			['ベント内で仲間と会話', 'sidekickTalkInVents'],
		]);
	} else if (game?.mod === 'TOH4E' || isToh4eHostName(player?.name) || isToh4eHostName(player?.appearanceName)) {
		group('TOH4E', [['幽霊の声が聞こえる役職', 'tohGhostRoles']]);
		if (editSession) {
			roleGroups = tohGhostRoleGroups(game?.tohRoleCatalog ?? []).map(({ label, roles }) => ({
				label,
				roles: roles.map(({ roleName, displayName }) => ({
					key: roleName,
					label: displayName,
					checked: tohGhostRoleEnabled(mine, roleName),
				})),
			}));
		}
	}
	group('公開ロビー', [
		['ロビーを公開', 'publicLobby_on'],
		['タイトル', 'publicLobby_title'],
		['言語', 'publicLobby_language'],
	]);
	return {
		inLobby,
		self,
		editSession,
		roleGroups,
		code: inLobby && !hideCode ? game.lobbyCode : null,
		hostName: self ? '自分' : displayHostName(player?.name ?? '').slice(0, 64) || '不明',
		received: !!host,
		groups,
	};
}

export type SteamDeckLobby = ReturnType<typeof steamDeckLobby>;
