import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = new URL('../', import.meta.url);
const required = process.argv.includes('--required');
const needsAssets = ['vosk.js', 'model-ja.tar.gz'].some(
	(name) => !existsSync(new URL(`src/renderer/public/speech/${name}`, root))
);
if (needsAssets && (process.platform === 'win32' || required)) {
	const result = spawnSync(
		process.platform === 'win32' ? 'powershell.exe' : 'pwsh',
		['-NoProfile', '-File', fileURLToPath(new URL('scripts/prepare-hero-speech.ps1', root))],
		{ stdio: 'inherit', windowsHide: true }
	);
	if (result.error) console.error('Could not start speech asset preparation:', result.error.message);
	if (result.status !== 0) process.exit(result.status ?? 1);
}
