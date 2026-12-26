import { existsSync, readdirSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep, win32 } from 'node:path';

// Wine resolves Windows paths case-insensitively. Node on SteamOS does not.
// Keep the common, exact spelling fast and preserve the actual on-disk names.
export function cosmeticPath(root: string, ...parts: string[]): string | undefined {
	if (!parts.length || parts.some((part) => !part || part === '.' || part === '..' || /[\\/:\x00]/.test(part))) return;
	const exact = join(root, ...parts);
	if (existsSync(exact)) return exact;
	try {
		let directory = root;
		for (const part of parts) {
			let candidate = join(directory, part);
			if (!existsSync(candidate)) {
				const lower = part.normalize().toLowerCase();
				const matches = readdirSync(directory).filter((name) => name.normalize().toLowerCase() === lower);
				if (matches.length !== 1) return;
				candidate = join(directory, matches[0]);
			}
			directory = candidate;
		}
		return directory;
	} catch {
		return;
	}
}

export function nosLocalImage(root: string, base: string, address: string): string | undefined {
	if (!address || win32.isAbsolute(address) || /(^|[\\/])\.\.([\\/]|$)/.test(address)) return;
	// LoadedContents.json contains e.g. Z:\home\deck\...\BepInEx\MoreCosmic\hats\.
	// Only the MoreCosmic subtree belongs to the selected game copy.
	const windows = /^[a-z]:[\\/]/i.test(base);
	const cosmic = windows && /[\\/]BepInEx[\\/]MoreCosmic(?:[\\/]|$)/i.exec(base);
	if (windows && !cosmic && sep === '/') return;
	const local = cosmic ? base.slice(cosmic.index + 1) : base;
	const dir = relative(root, resolve(root, local.replace(/[\\/]/g, sep)));
	if (dir.startsWith('..') || isAbsolute(dir)) return;
	return cosmeticPath(root, ...[dir, address].flatMap((s) => s.split(/[\\/]+/).filter(Boolean)));
}
