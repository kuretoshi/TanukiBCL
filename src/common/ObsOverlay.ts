import { GameState, ClientBoolMap } from './AmongUsState';

export type OutfitSlot = 'hatBack' | 'hat2Back' | 'base' | 'skin' | 'bodyMask' | 'hat2' | 'visor2' | 'hat' | 'visor';
export type ObsOutfit = Partial<Record<OutfitSlot, { key: string; top?: string; width?: string; left?: string }>>;

export interface OverlayState {
	gameState: GameState;
	players: overlayPlayer[];
	hideNames?: boolean;
}

export interface overlayPlayer {
	id: number;
	clientId: number;
	inVent: boolean;
	isDead: boolean;
	name: string;
	colorId?: number;
	hatId: string;
	skinId: string;
	skinSource?: string;
	bodyMaskSource?: string;
	visorId: string;
	petId: number;
	disconnected: boolean;
	isLocal: boolean;
	bugged: boolean;
	connected: boolean;
	realColor: string[];
	nosColor?: string;
	shiftedColor?: number;
	discordAvatarKey?: string;
	outfit?: ObsOutfit;
	hideVoice?: boolean;
}

export interface ObsVoiceState {
	snrMeeting?: import('./SnrMeeting').SnrMeeting;
	assetSession?: string;
	discordPrimary?: boolean;
	discordImages?: Record<string, string>;
	outfitImages?: Record<string, string>;
	overlayState: OverlayState;
	otherTalking: ClientBoolMap;
	cloneTalking?: ClientBoolMap;
	otherDead: ClientBoolMap;
	localTalking: boolean;
	localIsAlive: boolean;
	mod: string;
	oldMeetingHud: boolean;
}
