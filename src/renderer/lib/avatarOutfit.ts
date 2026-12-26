import type { Player } from '../../common/AmongUsState';
import type { ModsType } from '../../common/Mods';
import { findNosColorIndex } from '../../common/NosSnapshot';
import { cosmeticType, getCosmetic, getHatDementions } from './cosmetics';

export function avatarOutfit(player: Player, mod: ModsType, playerColors: string[][]) {
	const normalizeHatId = (hatId: string | undefined) => (hatId === 'hat_NoHat' ? '' : hatId || '');
	const normalizeSkinId = (skinId: string | undefined) => (skinId === 'skin_None' ? '' : skinId || '');
	const normalizeVisorId = (visorId: string | undefined) => (visorId === 'visor_EmptyVisor' ? '' : visorId || '');
	const hasDisplayOutfit = player.currentOutfit > 0 && player.currentOutfit <= 10;
	const nosColor = mod === 'NoS' ? findNosColorIndex(player.nosPlayer, playerColors) : -1;
	const displayColor =
		nosColor >= 0
			? nosColor
			: hasDisplayOutfit && player.appearanceColorId >= 0
				? player.appearanceColorId
				: player.colorId;
	const displayHat = normalizeHatId(
		mod === 'NoS' && player.nosPlayer?.hat
			? player.nosPlayer.hat.name
			: hasDisplayOutfit || player.appearanceHatId?.startsWith('Modded_')
				? player.appearanceHatId
				: player.hatId
	);
	const displaySkin = normalizeSkinId(
		mod === 'NoS' && player.nosPlayer?.skin
			? player.nosPlayer.skin.name
			: hasDisplayOutfit || player.appearanceSkinId?.startsWith('Modded_')
				? player.appearanceSkinId
				: player.skinId
	);
	const displayVisor = normalizeVisorId(
		mod === 'NoS' && player.nosPlayer?.visor
			? player.nosPlayer.visor.name
			: hasDisplayOutfit || player.appearanceVisorId?.startsWith('Modded_')
				? player.appearanceVisorId
				: player.visorId
	);
	const displayHat2 = normalizeHatId(player.snrHat2Id);
	const displayVisor2 = normalizeVisorId(player.snrVisor2Id);
	return { displayColor, displayHat, displaySkin, displayVisor, displayHat2, displayVisor2 };
}

export interface AvatarSprites {
	hat: string;
	hat2: string;
	skin: string;
	visor: string;
	visor2: string;
	isAlive: boolean;
	color: number;
	nosCosmetics?: Player['nosCosmetics'];
	mod: ModsType;
}

export function avatarSprites(
	{ color, hat, hat2, skin, visor, visor2, isAlive, mod, nosCosmetics }: AvatarSprites,
	hatsLoaded: number
) {
	return {
		base: getCosmetic(color, isAlive, cosmeticType.base),
		hat_front:
			nosCosmetics?.hat ??
			(!hatsLoaded && mod !== 'SUPER_NEW_ROLES' ? '' : getCosmetic(color, isAlive, cosmeticType.hat, hat, mod)),
		hat_back:
			nosCosmetics?.hatBack ??
			(!hatsLoaded && mod !== 'SUPER_NEW_ROLES' ? '' : getCosmetic(color, isAlive, cosmeticType.hat_back, hat, mod)),
		skin:
			nosCosmetics?.skin ??
			(!hatsLoaded && mod !== 'SUPER_NEW_ROLES' ? '' : getCosmetic(color, isAlive, cosmeticType.skin, skin, mod)),
		visor:
			nosCosmetics?.visor ??
			(!hatsLoaded && mod !== 'SUPER_NEW_ROLES' ? '' : getCosmetic(color, isAlive, cosmeticType.visor, visor, mod)),
		hat2_front:
			!hatsLoaded && mod !== 'SUPER_NEW_ROLES' ? '' : getCosmetic(color, isAlive, cosmeticType.hat, hat2, mod),
		hat2_back:
			!hatsLoaded && mod !== 'SUPER_NEW_ROLES' ? '' : getCosmetic(color, isAlive, cosmeticType.hat_back, hat2, mod),
		visor2:
			!hatsLoaded && mod !== 'SUPER_NEW_ROLES' ? '' : getCosmetic(color, isAlive, cosmeticType.visor, visor2, mod),
		dementions: {
			hat: nosCosmetics?.hat
				? { top: '-52%', width: '140%', left: '-18px' }
				: getHatDementions(hat, mod, cosmeticType.hat),
			hatBack: nosCosmetics?.hatBack
				? { top: '-52%', width: '140%', left: '-18px' }
				: getHatDementions(hat, mod, cosmeticType.hat_back),
			hat2: getHatDementions(hat2, mod, cosmeticType.hat),
			hat2Back: getHatDementions(hat2, mod, cosmeticType.hat_back),
			visor: nosCosmetics?.visor
				? { top: '-52%', width: '140%', left: '-18px' }
				: getHatDementions(visor, mod, cosmeticType.visor),
			visor2: getHatDementions(visor2, mod, cosmeticType.visor),
			skin: nosCosmetics?.skin
				? { top: '-52%', width: '140%', left: '-18px' }
				: getHatDementions(skin, mod, cosmeticType.skin),
		},
	};
}
