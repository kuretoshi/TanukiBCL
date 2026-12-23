export const defaultVoiceServerUrl = 'https://bettercrewl.ink';
export const maxVoiceServerUrlLength = 512;

export function normalizeVoiceServerUrl(input: string): string | undefined {
	const value = input.trim();
	if (value.length > maxVoiceServerUrlLength || !/^https?:\/\/[^\s/\\?#@]+\/?$/iu.test(value)) {
		return undefined;
	}
	try {
		const url = new URL(value);
		if (url.hostname === 'discord.gg' || url.origin.length > maxVoiceServerUrlLength) return undefined;
		return url.origin;
	} catch {
		return undefined;
	}
}
