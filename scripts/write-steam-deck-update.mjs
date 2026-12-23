import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const release = JSON.parse(await readFile(new URL('steam-deck/release.json', root), 'utf8'));
const { version } = release;
const assets = {};

for (const [name, file] of [
	['app', `TanukiBCL-SteamDeck-${version}.tar.gz`],
	['plugin', `TanukiBCL-Decky-${version}.zip`],
]) {
	const hash = createHash('sha256');
	let size = 0;
	for await (const chunk of createReadStream(new URL(`dist-steam-deck/${file}`, root))) {
		size += chunk.length;
		hash.update(chunk);
	}
	assets[name] = { size, sha256: hash.digest('hex') };
}

await writeFile(new URL('steam-deck/update.json', root), JSON.stringify({ ...release, assets }, null, 2) + '\n');
