import { GameState, type AmongUsState } from '../../common/AmongUsState';
import type { ISettings } from '../../common/ISettings';
import type { ObsVoiceState } from '../../common/ObsOverlay';
import {
	activeStreamKitUrl,
	canShowDiscordAvatar,
	discordPlayerKey,
	type StreamKitSnapshot,
} from '../../common/StreamKit';

interface Thumbnail {
	key: string;
	image?: string;
	retryAt?: number;
}

// A Discord CDN URL contains the user's ID. Only relay re-encoded pixels to OBS.
async function makeThumbnail(src: string): Promise<string> {
	const image = new Image();
	image.crossOrigin = 'anonymous';
	image.referrerPolicy = 'no-referrer';
	image.src = src;
	await image.decode();
	const canvas = document.createElement('canvas');
	canvas.width = canvas.height = 128;
	const context = canvas.getContext('2d');
	if (!context) throw new Error('Cannot render OBS thumbnail');
	context.drawImage(image, 0, 0, canvas.width, canvas.height);
	const data = canvas.toDataURL('image/webp', 0.86);
	if (!data.startsWith('data:image/webp;base64,') || data.length > 20000) throw new Error('Invalid OBS thumbnail');
	return data;
}

export class ObsDiscordAvatars {
	private snapshot?: StreamKitSnapshot;
	private thumbnails = new Map<string, Thumbnail>();
	private lastKeys = '';
	private sentAt = 0;

	constructor(private readonly encode = makeThumbnail) {}

	setSnapshot(snapshot?: StreamKitSnapshot): void {
		this.snapshot = snapshot;
		const current = new Set(Object.values(snapshot?.avatars ?? {}));
		for (const src of this.thumbnails.keys()) {
			if (!current.has(src)) this.thumbnails.delete(src);
		}
		if (!snapshot) this.lastKeys = '';
	}

	private thumbnail(src: string): Thumbnail {
		const cached = this.thumbnails.get(src);
		if (cached && (!cached.retryAt || cached.retryAt > Date.now())) return cached;
		const entry: Thumbnail = { key: crypto.randomUUID() };
		this.thumbnails.set(src, entry);
		void this.encode(src).then(
			(image) => {
				entry.image = image;
			},
			() => {
				entry.retryAt = Date.now() + 30000;
			}
		);
		return entry;
	}

	// Voice frames carry short-lived image keys. Replay the pixels periodically for late-joining OBS sources.
	attach(frame: ObsVoiceState, state: AmongUsState, settings: ISettings): Record<string, string> | undefined {
		const snapshot = this.snapshot;
		if (
			!settings.obsDiscordEnabled ||
			!snapshot ||
			snapshot.status !== 'ready' ||
			snapshot.url !== activeStreamKitUrl(settings)
		) {
			this.lastKeys = '';
			return;
		}
		const images: Record<string, string> = {};
		if (state.camouflaged || state.mixupSabotaged) frame.overlayState.hideNames = true;
		state.players.forEach((player, index) => {
			const target = frame.overlayState.players[index];
			if (!player.isLocal && player.shiftedColor !== -1 && state.gameState !== GameState.DISCUSSION) {
				target.hideVoice = true;
			}
			if (!target.isLocal && (!target.connected || (frame.localIsAlive && frame.otherDead[target.clientId]))) return;
			const id = settings.discordUserIds?.[discordPlayerKey(player)];
			const src = id && snapshot.avatars[id];
			if (!src || !canShowDiscordAvatar(state, player)) return;
			const thumbnail = this.thumbnail(src);
			if (!thumbnail.image) return;
			target.discordAvatarKey = thumbnail.key;
			images[thumbnail.key] = thumbnail.image;
		});
		const keys = Object.keys(images).sort().join(',');
		if (!keys) {
			this.lastKeys = '';
			return;
		}
		frame.discordPrimary = !!settings.streamKitDiscordPrimary;
		const signature = settings.obsSecret + ':' + keys;
		if (signature === this.lastKeys && Date.now() - this.sentAt < 5000) return;
		this.lastKeys = signature;
		this.sentAt = Date.now();
		return images;
	}
}
