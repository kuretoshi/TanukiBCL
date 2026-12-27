import { GamePlatform } from './GamePlatform';
import type { VoiceEffectTunings } from './VoiceEffectTuning';
import type { RokuroVoiceSettings } from './RokuroVoice';

export type AppPlayerLayout = 'standard' | 'aliveAboveGhosts';
export type NosGluttonySwallowVoice = 'normal' | 'quiet' | 'mute';

export interface ISettings {
	rokuroVoice?: Partial<RokuroVoiceSettings>;
	alwaysOnTop: boolean;
	language: string;
	microphone: string;
	speaker: string;
	pushToTalkMode: number;
	serverURL: string;
	serverURLs: string[];
	pushToTalkShortcut: string;
	deafenShortcut: string;
	muteShortcut: string;
	impostorRadioShortcut: string;
	jackalRadioShortcut?: string;
	hideCode: boolean;
	appPlayerLayout: AppPlayerLayout;
	natFix: boolean;
	compactOverlay: boolean;
	overlayPosition: string;
	enableOverlay: boolean;
	meetingOverlay: boolean;
	streamKitEnabled: boolean;
	streamKitDiscordPrimary: boolean;
	streamKitUrl: string;
	discordUserIds: Record<string, string>;

	myLobbySettings: ILobbySettings;
	deckRadioOnlyBackup?: Partial<ILobbySettings>;
	ghostVolumeAsImpostor: number;
	crewVolumeAsGhost: number;
	masterVolume: number;
	microphoneGain: number;
	microphoneGainEnabled: boolean;
	voiceEffectStrength: number;
	voiceEffectTunings: VoiceEffectTunings;
	snrPushReverbStrength: number;
	snrJumboVoiceEffectStrength: number;
	nosSizeVoiceEffectStrength: number;
	nosRokurokubiVoiceEffectStrength: number;
	nosBerserkerVoiceEffectStrength: number;
	nosCitrusVoiceEffectStrength: number;
	nosRainbowStarEchoStrength: number;
	nosVoiceJammingEffectStrength: number;
	nosMegaphoneEffectStrength: number;
	nosBibiriEchoStrength: number;
	micSensitivity: number;
	micSensitivityEnabled: boolean;
	mobileHost: boolean;
	hardware_acceleration: boolean;
	echoCancellation: boolean;
	noiseSuppression: boolean;
	autoGainControl: boolean;
	oldSampleDebug: boolean;

	enableSpatialAudio: boolean;
	oldSampleDebug: boolean;
	playerConfigMap: playerConfigMap;
	obsOverlay: boolean;
	obsDiscordEnabled: boolean;
	obsSecret: string | undefined;
	obsCaptions: boolean;
	obsCaptionPeers: boolean;
	obsCaptionMaxSpeakers: number;
	obsCaptionShowNames: boolean;
	obsCaptionPlayerColors: boolean;
	obsCaptionTextColor: string;
	obsCaptionFontFamily: string;
	obsCaptionFontSize: number;
	obsCaptionOutlineColor: 'white' | 'black';
	obsCaptionOutlineCount: number;
	obsCaptionOutlineColors: string[];
	obsCaptionOutlineWidths: number[];
	obsCaptionUrl?: string;

	launchPlatform: GamePlatform | string;
	customPlatforms: GamePlatformMap;
}

export interface ILobbySettings {
	maxDistance: number;
	visionHearing: boolean;
	haunting: boolean;
	snrJumboVoice: boolean;
	snrPushReverb: boolean;
	snrBuskerReviveHideVoice: boolean;
	snrJumboVoiceEffectStrength: number;
	jackalHaunting: boolean;
	jackalHearOutsideVents: boolean;
	jackalTalkInVents: boolean;
	jackalRadioEnabled: boolean;
	sidekickHaunting: boolean;
	sidekickHearOutsideVents: boolean;
	sidekickTalkInVents: boolean;
	nosNeutralKillerHaunting: boolean;
	nosBuskerReviveHideVoice: boolean;
	/** Legacy wire setting; published NoS voice positions are always used. */
	nosVoicePositions: boolean;
	nosGluttonySwallowVoice: NosGluttonySwallowVoice;
	nosSizeVoiceEffect: boolean;
	nosSizeVoiceEffectStrength: number;
	nosBerserkerVoiceEffect: boolean;
	nosBerserkerVoiceEffectStrength: number;
	nosRokurokubiVoiceEffect: boolean;
	nosRokurokubiVoiceEffectStrength: number;
	nosCitrusVoiceEffect: boolean;
	nosCitrusVoiceEffectStrength: number;
	nosRainbowStarEcho: boolean;
	nosRainbowStarEchoStrength: number;
	nosVoiceJammingEffectStrength: number;
	nosMegaphoneEffectStrength: number;
	nosBibiriEchoStrength: number;
	nosFixerJammingVoiceBlock: boolean;
	nosFixerJammingLowpass: boolean;
	tohNeutralKillerHaunting: boolean;
	tohGhostRoles?: Record<string, boolean>;
	hearImpostorsInVents: boolean;
	impostersHearImpostersInvent: boolean;
	impostorRadioEnabled: boolean;
	impostorRadioOnlyMode: boolean;
	commsSabotage: boolean;
	voiceEffectEnabled: boolean;
	deadOnly: boolean;
	meetingGhostOnly: boolean;
	hearThroughCameras: boolean;
	wallsBlockAudio: boolean;
	publicLobby_on: boolean;
	publicLobby_title: string;
	publicLobby_language: string;
}

export interface SocketConfig {
	volume: number;
	isMuted: boolean;
}

export interface playerConfigMap {
	[socketId: number]: SocketConfig;
}
