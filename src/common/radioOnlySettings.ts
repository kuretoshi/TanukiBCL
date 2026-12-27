import type { ILobbySettings } from './ISettings';

export const RADIO_ONLY_FORCED_SETTINGS: Partial<ILobbySettings> = {
	impostorRadioOnlyMode: true,
	impostorRadioEnabled: true,
	meetingGhostOnly: true,
	deadOnly: false,
	wallsBlockAudio: false,
	visionHearing: false,
	voiceEffectEnabled: false,
	hearImpostorsInVents: false,
	impostersHearImpostersInvent: false,
	commsSabotage: false,
	hearThroughCameras: false,
	snrJumboVoice: false,
	snrPushReverb: true,
	jackalHearOutsideVents: false,
	jackalTalkInVents: false,
	jackalRadioEnabled: false,
	sidekickHearOutsideVents: false,
	sidekickTalkInVents: false,
};
export const RADIO_ONLY_BACKUP_KEYS = Object.keys(RADIO_ONLY_FORCED_SETTINGS).filter(
	(key) => key !== 'impostorRadioOnlyMode'
) as (keyof ILobbySettings)[];
