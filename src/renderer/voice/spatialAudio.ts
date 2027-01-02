import { heroTransformFor } from '../../common/HeroTransformState';
import { wallEarFor } from '../../common/WallEarState';
import { AmongUsState, GameState, Player } from '../../common/AmongUsState';
import { ISettings, ILobbySettings } from '../../common/ISettings';
import { AmongUsMaps, CameraLocation, MapType } from '../../common/AmongusMap';
import { poseCollide } from '../../common/ColliderMap';
import { isSnrJackal, isSnrSidekick, isSnrNeutralKiller } from '../../common/SnrRole';
import { canTohHearGhosts } from '../../common/TohGhostRoles';
import { isPlayerImpostor, withImpostorClassification } from '../../common/Impostor';
import { chargingMegaphone, megaphoneGain, portableMegaphoneExtraRange } from './megaphoneVoice';

export interface MuffleSetting {
	type: BiquadFilterType;
	frequency: number;
	q: number;
}

export interface VoiceAudioInput {
	/** Internal second-source calculation; never overrides the listener's head position. */
	rokuroBodyOrigin?: boolean;
	state: AmongUsState;
	settings: ISettings;
	activeLobbySettings: ILobbySettings;
	me: Player;
	other: Player;
	maxDistance: number;
	impostorRadioClientId: number;
	impostorRadioClientIds?: readonly number[];
	nosJackalRadioHearable?: boolean;
	nosImpostorRadioHearable?: boolean;
	airshipSpawnFallback?: boolean;
}

/**
 * `null` on an effect field means "leave the node as it is"; `false` means "ensure disconnected".
 */
export interface VoiceAudioResult {
	gain: number;
	panPosition: [number, number] | null;
	panMaxDistance: number | null;
	muffle: MuffleSetting | false | null;
	reverb: boolean | null;
	reverbStrength?: number;
	radioEcho: boolean;
}

function distance(panPos: [number, number]): number {
	return Math.sqrt(panPos[0] * panPos[0] + panPos[1] * panPos[1]);
}

export function voiceHearingDistance(state: AmongUsState, lobby: ILobbySettings, me: Player): number {
	let maxDistance = lobby.maxDistance;
	// NoS neutral roles may have a much larger sight radius. Their voice range uses the lobby distance.
	const nosNeutral = state.mod === 'NoS' && (me.nosPlayer?.isNeutral === true || me.isThirdParty);
	if (lobby.visionHearing && !nosNeutral && !isPlayerImpostor(state.mod, me)) maxDistance = state.lightRadius + 0.5;
	return maxDistance <= 0.6 ? 1 : maxDistance;
}

function cameraPanPosition(state: AmongUsState, other: Player): [number, number] | undefined {
	if (state.currentCamera !== CameraLocation.NONE && state.currentCamera !== CameraLocation.Skeld) {
		const cameraPos = AmongUsMaps[state.map].cameras[state.currentCamera];
		return [other.x - cameraPos.x, other.y - cameraPos.y];
	}
	if (state.currentCamera === CameraLocation.Skeld) {
		let closest = 999;
		let cameraPos = { x: 999, y: 999 };
		for (const camera of Object.values(AmongUsMaps[state.map].cameras)) {
			const cameraDist = Math.sqrt(Math.pow(other.x - camera.x, 2) + Math.pow(other.y - camera.y, 2));
			if (closest > cameraDist) {
				closest = cameraDist;
				cameraPos = camera;
			}
		}
		if (closest !== 999) {
			return [other.x - cameraPos.x, other.y - cameraPos.y];
		}
	}
	return undefined;
}

export function calculateVoiceAudio(input: VoiceAudioInput): VoiceAudioResult {
	const audio = calculateBaseVoiceAudio(input);
	const { state, other } = input;
	if (
		audio.gain > 0 &&
		state.gameState === GameState.TASKS &&
		state.mod === 'NoS' &&
		state.nosAddonIds?.includes('tanuki.bcl.roles') &&
		!other.isDead &&
		Array.isArray(state.nosKites) &&
		state.nosKites.includes(other.id)
	) {
		audio.gain *= 0.45;
		audio.radioEcho = true;
		audio.reverb = true;
		audio.reverbStrength = 35;
	}
	return audio;
}

function calculateBaseVoiceAudio(input: VoiceAudioInput): VoiceAudioResult {
	const { state, settings, activeLobbySettings, impostorRadioClientId } = input;
	const useNosPositions = state.mod === 'NoS';
	const ear = wallEarFor(state, input.me);
	const localPlayer = withImpostorClassification(state.mod, input.me);
	const remotePlayer = withImpostorClassification(state.mod, input.other);
	const falling = (player: Player) =>
		state.mod === 'SUPER_NEW_ROLES' &&
		state.gameState === GameState.TASKS &&
		player.snrPushedFalling === true &&
		player.isDead &&
		!player.disconnected &&
		!player.isDummy;
	const localVoicePlayer = falling(localPlayer)
		? { ...localPlayer, ...localPlayer.snrPushOrigin, isDead: false }
		: localPlayer;
	const remoteVoicePlayer = falling(remotePlayer)
		? { ...remotePlayer, ...remotePlayer.snrPushOrigin, isDead: false }
		: remotePlayer;
	// NoS publishes the authoritative listener/speaker endpoints for every role.
	const micPosition = state.nosLocalMicPosition;
	const speaker = remoteVoicePlayer.nosPlayer;
	const me = ear
		? { ...localVoicePlayer, x: ear.x, y: ear.y }
		: useNosPositions && micPosition && Number.isFinite(micPosition.x) && Number.isFinite(micPosition.y)
			? { ...localVoicePlayer, ...micPosition }
			: localVoicePlayer;
	const other =
		!input.rokuroBodyOrigin &&
		useNosPositions &&
		speaker &&
		Number.isFinite(speaker.speakerPositionX) &&
		Number.isFinite(speaker.speakerPositionY)
			? {
					...remoteVoicePlayer,
					x: speaker.speakerPositionX,
					y: speaker.speakerPositionY,
				}
			: remoteVoicePlayer;

	const extraRange = me.isDead || ear ? 0 : portableMegaphoneExtraRange(state, other);
	const maxDistance = ear?.range ?? input.maxDistance + extraRange;
	const result: VoiceAudioResult = {
		gain: 0,
		panPosition: null,
		panMaxDistance: ear || extraRange > 0 ? maxDistance : null,
		muffle: null,
		reverb: null,
		radioEcho: false,
	};
	// UchuAddon v1.4.0 publishes 100 for a swallowed player's AddonData.
	const swallowedByGluttony =
		state.mod === 'NoS' &&
		state.gameState === GameState.TASKS &&
		state.nosAddonIds?.includes('UchuAddon') === true &&
		!remotePlayer.isDead &&
		speaker?.addonData === 100;
	const swallowVoiceMode = swallowedByGluttony ? (activeLobbySettings.nosGluttonySwallowVoice ?? 'mute') : 'normal';
	const applySwallowVoice = (audio: VoiceAudioResult): VoiceAudioResult => {
		if (swallowVoiceMode !== 'quiet' || audio.gain <= 0) return audio;
		return {
			...audio,
			gain: audio.gain * 0.1,
			muffle: { type: 'lowpass', frequency: 450, q: Math.SQRT1_2 },
		};
	};

	if (
		other.disconnected ||
		other.isDummy ||
		(state.mod === 'NoS' &&
			activeLobbySettings.nosFixerJammingVoiceBlock !== false &&
			(me.nosPlayer?.isJammed === true || other.nosPlayer?.isJammed === true))
	) {
		return result;
	}
	// NoS keeps the victim audible to its swallower and hides it from other listeners.
	// Preserve that range even for radio/megaphone; never blanket-mute the swallower.
	if (swallowVoiceMode === 'mute' && distance([other.x - me.x, other.y - me.y]) > maxDistance) return result;
	if (
		state.gameState === GameState.TASKS &&
		me.isImpostor &&
		((state.mod === 'SUPER_NEW_ROLES' &&
			activeLobbySettings.snrBuskerReviveHideVoice === true &&
			other.snrRole?.role.name === 'Busker' &&
			other.snrRole.buskerPseudocideActive === true) ||
			(state.mod === 'NoS' &&
				activeLobbySettings.nosBuskerReviveHideVoice === true &&
				other.nosRole?.roleName === 'busker' &&
				other.nosIsPseudocide === true))
	)
		return result;

	let panPos: [number, number] = [other.x - me.x, other.y - me.y];
	const roleLowpass =
		(!other.isDead && heroTransformFor(state, other.id)?.lowpass === true) ||
		(state.mod === 'NoS' &&
			activeLobbySettings.nosFixerJammingLowpass === true &&
			activeLobbySettings.nosFixerJammingVoiceBlock === false &&
			(me.nosPlayer?.isJammed === true || other.nosPlayer?.isJammed === true));
	const megaphone = chargingMegaphone(state, other);
	if (megaphone && !ear && !me.isDead && !activeLobbySettings.deadOnly) {
		const commsBlocked = activeLobbySettings.commsSabotage && state.comsSabotaged && !me.isImpostor;
		return applySwallowVoice({
			gain: commsBlocked ? 0 : megaphoneGain(megaphone.range, other.x - me.x, other.y - me.y),
			panPosition: settings.enableSpatialAudio ? panPos : [0, 0],
			panMaxDistance: megaphone.range,
			muffle: roleLowpass ? { type: 'lowpass', frequency: 1200, q: Math.SQRT1_2 } : false,
			reverb: false,
			radioEcho: false,
		});
	}
	let endGain = 0;
	let wallCheckEnabled = false;
	let skipDistanceCheck = false;
	let muffleEnabled = false;
	const meJackal = state.mod === 'SUPER_NEW_ROLES' && isSnrJackal(me.snrRole);
	const otherJackal = state.mod === 'SUPER_NEW_ROLES' && isSnrJackal(other.snrRole);
	const meSidekick = state.mod === 'SUPER_NEW_ROLES' && isSnrSidekick(me.snrRole);
	const otherSidekick = state.mod === 'SUPER_NEW_ROLES' && isSnrSidekick(other.snrRole);
	const meJackalTeam = meJackal || meSidekick;
	const otherJackalTeam = otherJackal || otherSidekick;
	const radioOnlyMode = activeLobbySettings.impostorRadioOnlyMode === true;
	const radioEnabled = activeLobbySettings.impostorRadioEnabled || radioOnlyMode;
	const activeRadioClientIds =
		input.impostorRadioClientIds ?? (impostorRadioClientId >= 0 ? [impostorRadioClientId] : []);
	const otherUsingRadio = activeRadioClientIds.includes(other.clientId);
	const receivingImpostorRadio =
		state.mod !== 'NoS' && !me.isDead && me.isImpostor && other.isImpostor && otherUsingRadio;
	const jackalRadioEnabled = activeLobbySettings.jackalRadioEnabled === true && !radioOnlyMode;
	const ghostReceivingRadio =
		state.mod !== 'NoS' &&
		me.isDead &&
		!other.isDead &&
		otherUsingRadio &&
		(other.isImpostor ? radioEnabled : jackalRadioEnabled);
	const receivingJackalRadio =
		!me.isDead &&
		meJackalTeam &&
		otherJackalTeam &&
		activeLobbySettings.jackalRadioEnabled === true &&
		!radioOnlyMode &&
		otherUsingRadio;
	const receivingNosJackalRadio =
		state.mod === 'NoS' &&
		activeLobbySettings.jackalRadioEnabled === true &&
		!radioOnlyMode &&
		otherUsingRadio &&
		input.nosJackalRadioHearable === true;
	const receivingNosImpostorRadio =
		state.mod === 'NoS' && radioEnabled && otherUsingRadio && input.nosImpostorRadioHearable === true;
	const canHearRadio =
		(receivingImpostorRadio && radioEnabled) ||
		ghostReceivingRadio ||
		receivingJackalRadio ||
		receivingNosJackalRadio ||
		receivingNosImpostorRadio;
	const snrVentConversation =
		meJackalTeam &&
		otherJackalTeam &&
		(meSidekick || otherSidekick ? activeLobbySettings.sidekickTalkInVents : activeLobbySettings.jackalTalkInVents);
	const snrNeutralKillerGhosts =
		state.mod === 'SUPER_NEW_ROLES' && activeLobbySettings.jackalHaunting && isSnrNeutralKiller(me.snrRole);
	const nosKillerGhosts =
		state.mod === 'NoS' &&
		activeLobbySettings.nosNeutralKillerHaunting &&
		me.nosPlayer?.isNeutral === true &&
		me.nosPlayer.isKiller === true &&
		me.nosPlayer.isImpostor === false;
	const canHearGhosts = resolveGhostHearing();
	function resolveGhostHearing(): boolean {
		if (state.mod === 'TOH4E')
			return canTohHearGhosts(activeLobbySettings, me.tohRole, me.vanillaIsImpostor ?? me.isImpostor);
		if (meJackal) return snrNeutralKillerGhosts;
		if (meSidekick) return activeLobbySettings.sidekickHaunting;
		return nosKillerGhosts || snrNeutralKillerGhosts || (me.isImpostor && activeLobbySettings.haunting);
	}
	const meetingFallback =
		state.map === MapType.AIRSHIP &&
		state.gameState === GameState.TASKS &&
		(state.airshipMeetingByOutfit ||
			state.debug?.airshipMeetingByOutfit ||
			(state.debug &&
				state.debug.meetingHudCachePtr !== 0 &&
				state.debug.meetingHudState >= 0 &&
				state.debug.meetingHudState < 4));

	switch (state.gameState) {
		case GameState.MENU:
			return result;

		case GameState.LOBBY:
			endGain = 1;
			break;

		case GameState.TASKS:
			endGain = 1;
			if (meetingFallback || (!me.isDead && input.airshipSpawnFallback)) {
				skipDistanceCheck = true;
				panPos = [0, 0];
			}

			if (activeLobbySettings.meetingGhostOnly || (radioOnlyMode && !me.isDead)) {
				endGain = 0;
			}
			if (!me.isDead && activeLobbySettings.commsSabotage && state.comsSabotaged && !me.isImpostor) {
				endGain = 0;
			}

			if (
				other.inVent &&
				!((meJackalTeam || otherJackalTeam) && me.inVent
					? snrVentConversation
					: activeLobbySettings.hearImpostorsInVents || (activeLobbySettings.impostersHearImpostersInvent && me.inVent))
			) {
				endGain = 0;
			}
			wallCheckEnabled = activeLobbySettings.wallsBlockAudio && !me.isDead && !ear;
			if (otherUsingRadio && !canHearRadio) {
				endGain = 0;
			} else if (canHearRadio) {
				endGain = 1;
				skipDistanceCheck = true;
				muffleEnabled = true;
				result.radioEcho = true;
				result.muffle = { type: 'highpass', frequency: 1000, q: 10 };
			}

			if (!me.isDead && other.isDead && canHearGhosts) {
				result.reverb = true;
				wallCheckEnabled = false;
				if (radioOnlyMode) endGain = 1;
				endGain *= settings.ghostVolumeAsImpostor / 100;
			} else if (other.isDead && !me.isDead) {
				endGain = 0;
			}
			if (
				!me.isDead &&
				meJackalTeam &&
				me.inVent &&
				!other.inVent &&
				!(meJackal ? activeLobbySettings.jackalHearOutsideVents : activeLobbySettings.sidekickHearOutsideVents)
			)
				endGain = 0;
			if (meetingFallback && !me.isDead && other.isDead) endGain = 0;
			break;

		case GameState.DISCUSSION: {
			panPos = [0, 0];
			endGain = 1;
			if (!me.isDead && other.isDead) {
				endGain = 0;
			}
			if (otherUsingRadio) endGain = canHearRadio ? 1 : 0;
			if (otherUsingRadio && canHearRadio) {
				muffleEnabled = true;
				result.radioEcho = true;
				result.muffle = { type: 'highpass', frequency: 1000, q: 10 };
			}
			break;
		}

		case GameState.UNKNOWN:
		default:
			endGain = 0;
			break;
	}

	if (state.lightRadiusChanged) {
		result.panMaxDistance = maxDistance;
	}

	if (!other.isDead || state.gameState !== GameState.TASKS || !canHearGhosts || me.isDead) {
		result.reverb = false;
	}
	if (falling(remotePlayer) && !meetingFallback) {
		result.reverb = activeLobbySettings.snrPushReverb !== false;
		result.reverbStrength = settings.snrPushReverbStrength ?? 100;
	}

	if (activeLobbySettings.deadOnly) {
		panPos = [0, 0];
		if (!me.isDead || !other.isDead) {
			endGain = 0;
		}
	}

	let isOnCamera = state.currentCamera !== CameraLocation.NONE;
	if (
		input.airshipSpawnFallback &&
		wallCheckEnabled &&
		poseCollide({ x: me.x, y: me.y }, { x: other.x, y: other.y }, state.map, state.closedDoors)
	)
		return result;
	if (!skipDistanceCheck && distance(panPos) > maxDistance) {
		if (ear || !activeLobbySettings.hearThroughCameras || state.gameState !== GameState.TASKS) {
			return result;
		}

		panPos = cameraPanPosition(state, other) ?? panPos;

		if (distance(panPos) > maxDistance) {
			return result;
		}
	} else {
		if (
			!skipDistanceCheck &&
			wallCheckEnabled &&
			poseCollide({ x: me.x, y: me.y }, { x: other.x, y: other.y }, state.map, state.closedDoors)
		) {
			return result;
		}
		isOnCamera = false;
	}

	const inVentMuffle = (me.inVent && !me.isDead) || (other.inVent && !other.isDead);
	if ((inVentMuffle || isOnCamera) && state.gameState === GameState.TASKS) {
		result.muffle = {
			type: 'lowpass',
			frequency: isOnCamera ? 2300 : 2000,
			q: isOnCamera ? -15 : 20,
		};
		if (endGain === 1) endGain = isOnCamera ? 0.8 : 0.5;
	} else if (!muffleEnabled) {
		result.muffle = false;
	}
	if (roleLowpass) {
		result.muffle = { type: 'lowpass', frequency: 1200, q: Math.SQRT1_2 };
	}

	if (!settings.enableSpatialAudio || skipDistanceCheck) {
		panPos = [0, 0];
	}

	result.panPosition = panPos;
	result.gain = endGain;
	return applySwallowVoice(result);
}
