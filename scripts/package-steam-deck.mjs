import { readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { create } from 'tar';

const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const releaseText = await readFile(new URL('../steam-deck/release.json', import.meta.url), 'utf8');
const release = JSON.parse(releaseText);
if (release.version !== version || !Number.isSafeInteger(release.revision) || release.revision < 1) {
	throw new Error('Steam Deck release metadata must match the app version and include a positive revision.');
}
const output = fileURLToPath(new URL('../dist-steam-deck/', import.meta.url));
const name = `TanukiBCL-SteamDeck-${version}`;
const archive = join(output, `${name}.tar.gz`);
const tempArchive = archive + '.tmp';
const programs = new Set(['TanukiBCL', 'TanukiBCL.bin', 'chrome_crashpad_handler', 'chrome-sandbox']);
const appDir = join(output, 'linux-unpacked');
const releaseDir = 'resources/steam-deck';
const inventoryPath = releaseDir + '/files.json';

async function listFiles(directory = '') {
	const entries = await readdir(join(appDir, directory), { withFileTypes: true });
	const paths = await Promise.all(
		entries.map((entry) => {
			const path = directory ? directory + '/' + entry.name : entry.name;
			if (entry.isDirectory()) return listFiles(path);
			if (entry.isFile()) return [path];
			throw new Error('Unexpected file type in Steam Deck build: ' + path);
		})
	);
	return paths.flat();
}

try {
	await writeFile(join(appDir, releaseDir, 'release.json'), releaseText);
	const files = new Set([...(await listFiles()), inventoryPath]);
	await writeFile(join(appDir, inventoryPath), JSON.stringify([...files].sort()));
	await create(
		{
			file: tempArchive,
			cwd: appDir,
			prefix: name,
			portable: true,
			gzip: true,
			// Windows doesn't retain the executable bits from Electron's Linux ZIP.
			onWriteEntry(entry) {
				if (entry.type === 'File' && programs.has(basename(entry.path))) entry.stat.mode |= 0o111;
			},
		},
		['.']
	);
	await rename(tempArchive, archive);
	console.log(`Created ${archive}`);
} finally {
	await rm(tempArchive, { force: true });
}
