import { GameState, type AmongUsState, type Player } from '../../common/AmongUsState';
import { isLiteRuntime } from '../../common/appVariant';
import type { ObsOutfit, ObsVoiceState, OutfitSlot } from '../../common/ObsOverlay';
import { avatarOutfit, avatarSprites, type AvatarSprites } from '../lib/avatarOutfit';
import { getHatsSnapshot, initializeHats, type HatDementions } from '../lib/cosmetics';
import { getNosAvatar } from '../lib/nosAvatar';

const maxImage = 96000;
const maxBatch = 128000;
const maxConcurrent = 4;
const replayMs = 10000;

type Layer = { src: string; placement?: HatDementions };
type Layers = Partial<Record<OutfitSlot, Layer>>;
type Asset = { key: string; image?: string; retryAt?: number; sentAt?: number };

// Re-encode only images selected by the local avatar renderer. No paths or game files leave the client.
async function loadSprite(source: string): Promise<string> {
	const url = source.startsWith('nos-body:') ? await getNosAvatar(true, source.slice(9).split('|')[0], source.split('|')[1] || undefined) : source;
	const response = await fetch(url, { signal: AbortSignal.timeout(6000) });
	if (!response.ok) throw new Error('Costume image unavailable');
	const bitmap = await createImageBitmap(await response.blob());
	try {
		const scale = Math.min(1, 384 / Math.max(bitmap.width, bitmap.height));
		const canvas = document.createElement('canvas');
		canvas.width = Math.max(1, Math.round(bitmap.width * scale));
		canvas.height = Math.max(1, Math.round(bitmap.height * scale));
		const context = canvas.getContext('2d');
		if (!context) throw new Error('Canvas unavailable');
		context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
		const png = canvas.toDataURL('image/png');
		if (png.length <= maxImage) return png;
		const webp = canvas.toDataURL('image/webp', 0.91);
		if (webp.length > maxImage) throw new Error('Costume image too large');
		return webp;
	} finally {
		bitmap.close();
	}
}

function layersFor(props: AvatarSprites, revision: number, nosColor?: string): Layers {
	const sprites = avatarSprites(props, revision);
	const layers: Layers = {};
	const add = (slot: OutfitSlot, src?: string, placement?: HatDementions) => {
		if (src) layers[slot] = { src, placement };
	};
	add('hatBack', sprites.hat_back, sprites.dementions.hatBack);
	add('hat2Back', sprites.hat2_back, sprites.dementions.hat2Back);
	add('base', nosColor ? 'nos-body:' + nosColor : sprites.base);
	add('skin', sprites.skin, sprites.dementions.skin);
	add('bodyMask', props.nosCosmetics?.bodyMask);
	add('hat2', sprites.hat2_front, sprites.dementions.hat2);
	add('visor2', sprites.visor2, sprites.dementions.visor2);
	add('hat', sprites.hat_front, sprites.dementions.hat);
	add('visor', sprites.visor, sprites.dementions.visor);
	return layers;
}

export class ObsOutfits {
	private session = '';
	private cache = new Map<string, Asset>();
	private resolved = new Map<number, { signature: string; layers: Layers }>();
	private loading = 0;
	private sentAt = 0;

	constructor(private readonly load = loadSprite) {}

	reset(): void {
		this.session = '';
		this.cache.clear();
		this.resolved.clear();
		this.sentAt = 0;
	}

	private resolve(player: Player, state: AmongUsState, palette: string[][], nosColor?: string): Layers | undefined {
		const nos = state.mod === 'NoS' ? player.nosCosmetics : undefined;
		const outfit = avatarOutfit(player, state.mod, palette);
		if (
			!nos &&
			!outfit.displayHat2 &&
			!outfit.displayVisor2 &&
			![outfit.displayHat, outfit.displaySkin, outfit.displayVisor].some((id) => id.startsWith('Modded_'))
		)
			return;
		const revision = getHatsSnapshot();
		const signature = JSON.stringify([outfit, nos, nosColor, revision]);
		const previous = this.resolved.get(player.clientId);
		if (previous?.signature === signature) return previous.layers;
		const layers = layersFor(
			{
				mod: state.mod,
				isAlive: true,
				color: outfit.displayColor,
				hat: outfit.displayHat,
				hat2: outfit.displayHat2,
				skin: outfit.displaySkin,
				visor: outfit.displayVisor,
				visor2: outfit.displayVisor2,
				nosCosmetics: nos,
			},
			revision,
			nosColor
		);
		this.resolved.set(player.clientId, { signature, layers });
		return layers;
	}

	private asset(src: string, now: number): Asset | undefined {
		const previous = this.cache.get(src);
		if (previous && (!previous.retryAt || previous.retryAt > now)) return previous;
		if (this.loading >= maxConcurrent) return;
		const entry: Asset = { key: crypto.randomUUID() };
		this.cache.set(src, entry);
		this.loading++;
		// A late completion only updates the entry it started on, never a replacement or a new lobby.
		void this.load(src)
			.then(
				(image) => {
					entry.image = image;
				},
				() => {
					entry.retryAt = Date.now() + 30000;
				}
			)
			.finally(() => {
				this.loading--;
			});
		return entry;
	}

	attach(
		frame: ObsVoiceState,
		state: AmongUsState,
		palette: string[][],
		target: string
	): Record<string, string> | undefined {
		if (
			(state.mod !== 'NoS' && state.mod !== 'SUPER_NEW_ROLES') ||
			isLiteRuntime() ||
			state.gameState === GameState.MENU ||
			state.gameState === GameState.UNKNOWN
		) {
			if (this.session) this.reset();
			return;
		}
		const session = [target, state.lobbyCode, state.mod].join('|');
		if (session !== this.session) {
			this.reset();
			this.session = session;
			initializeHats();
		}
		const now = Date.now();
		const active = new Set<string>();
		const visible = new Set<number>();
		const pending = new Set<Asset>();
		state.players.forEach((player, index) => {
			const row = frame.overlayState.players[index];
			if (
				player.disconnected ||
				player.isDummy ||
				(!row.connected && !row.isLocal) ||
				(frame.otherDead[row.clientId] && !(row.isLocal && !row.isDead)) ||
				state.camouflaged ||
				state.mixupSabotaged
			)
				return;
			const layers = this.resolve(player, state, palette, row.nosColor && player.nosAppearanceShadow ? row.nosColor + '|' + player.nosAppearanceShadow : row.nosColor);
			if (!layers) return;
			visible.add(player.clientId);
			const outfit: ObsOutfit = {};
			for (const slot of Object.keys(layers) as OutfitSlot[]) {
				const layer = layers[slot]!;
				active.add(layer.src);
				const asset = this.asset(layer.src, now);
				if (!asset?.image) continue;
				outfit[slot] = { key: asset.key, ...layer.placement };
				if (!asset.sentAt || now - asset.sentAt >= replayMs) pending.add(asset);
			}
			if (Object.keys(outfit).length) row.outfit = outfit;
		});
		for (const key of this.resolved.keys()) if (!visible.has(key)) this.resolved.delete(key);
		for (const src of this.cache.keys()) if (!active.has(src)) this.cache.delete(src);
		if (!pending.size || now - this.sentAt < 100) return;
		// Bound upload size, prioritizing new outfits over periodic refreshes for late joiners.
		const images: Record<string, string> = {};
		let remaining = maxBatch;
		for (const asset of [...pending].sort((a, b) => (a.sentAt ?? 0) - (b.sentAt ?? 0))) {
			if (asset.image!.length > remaining) continue;
			images[asset.key] = asset.image!;
			remaining -= asset.image!.length;
			asset.sentAt = now;
		}
		this.sentAt = now;
		return images;
	}
}
