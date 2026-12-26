import { hasVisibleAppearanceChanged, type AmongUsState, type Player } from './AmongUsState';
import type { ISettings } from './ISettings';

export interface StreamKitSnapshot {
	url: string;
	status: 'waiting' | 'ready' | 'error';
	avatars: Record<string, string>;
}

// Discord snowflakes cannot be safely represented by JavaScript numbers.
export function isDiscordId(value: unknown): value is string {
	return typeof value === 'string' && /^[1-9]\d{14,19}$/.test(value) && BigInt(value) <= 18446744073709551615n;
}

export function streamKitVoiceUrl(value: unknown): string {
	if (typeof value !== 'string' || value.length > 4096) return '';
	try {
		const url = new URL(value.trim());
		const match = /^\/overlay\/voice\/(\d+)\/(\d+)\/?$/.exec(url.pathname);
		if (
			url.origin !== 'https://streamkit.discord.com' ||
			url.username ||
			url.password ||
			!match ||
			!isDiscordId(match[1]) ||
			!isDiscordId(match[2])
		)
			return '';
		// Discard widget presentation settings, especially Discord's "speaking only" filter.
		return `https://streamkit.discord.com/overlay/voice/${match[1]}/${match[2]}`;
	} catch {
		return '';
	}
}

export function activeStreamKitUrl(settings: ISettings): string {
	return settings.streamKitEnabled &&
		(settings.enableOverlay || (settings.obsOverlay && settings.obsDiscordEnabled)) &&
		settings.overlayPosition !== 'hidden'
		? streamKitVoiceUrl(settings.streamKitUrl)
		: '';
}

export function discordPlayerKey(player: Player): string {
	if (player.isLocal) return 'self';
	return `${player.playerUid ? 'uid' : 'name'}-${player.playerConfigId}`;
}

export function canShowDiscordAvatar(state: AmongUsState, player: Player): boolean {
	return (
		!state.camouflaged &&
		!state.mixupSabotaged &&
		!player.isDummy &&
		!player.disconnected &&
		player.shiftedColor === -1 &&
		!hasVisibleAppearanceChanged(player) &&
		(!player.appearanceName || player.appearanceName === player.name)
	);
}

// Only the widget's built-in avatar paths may be loaded in the local overlay.
export function discordAvatarUrl(id: string, value: unknown): string {
	if (!isDiscordId(id) || typeof value !== 'string' || value.length > 512) return '';
	try {
		const url = new URL(value);
		if (url.username || url.password) return '';
		const cdn = 'https://cdn.discordapp.com';
		if (url.origin === cdn && /^\/embed\/avatars\/[0-5]\.png$/.test(url.pathname)) return cdn + url.pathname;
		// StreamKit falls back to an API image path when Discord supplies no CDN host.
		const path =
			url.origin === cdn
				? url.pathname
				: ['https://discord.com', 'https://discordapp.com'].includes(url.origin)
					? url.pathname.replace(/^\/api\/(?:v\d+\/)?users\/(\d+)\/avatars\//, '/avatars/$1/')
					: '';
		const avatar = /^\/avatars\/(\d+)\/((?:a_)?[a-f0-9]{32})\.(?:jpg|jpeg|png|webp|gif)$/.exec(path);
		return avatar?.[1] === id ? `${cdn}/avatars/${id}/${avatar[2]}.png?size=128` : '';
	} catch {
		return '';
	}
}
