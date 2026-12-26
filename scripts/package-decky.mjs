import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import JSZip from 'jszip';

const root = new URL('../', import.meta.url);
const plugin = new URL('steam-deck/decky/', root);
const manifestText = await readFile(new URL('plugin.json', plugin), 'utf8');
const manifest = JSON.parse(manifestText);
const packageText = await readFile(new URL('package.json', plugin), 'utf8');
const { version } = JSON.parse(packageText);
const releaseText = await readFile(new URL('steam-deck/release.json', root), 'utf8');
const release = JSON.parse(releaseText);
const app = JSON.parse(await readFile(new URL('package.json', root), 'utf8'));
if (
	release.version !== version ||
	version !== app.version ||
	!Number.isSafeInteger(release.revision) ||
	release.revision < 1
) {
	throw new Error('Decky, the app, and Steam Deck release metadata must use the same version.');
}

// Use Decky's existing Steam UI and React instances, as the Decky Rollup preset does.
const deckyModules = {
	'@decky/manifest': `export default ${JSON.stringify(manifest)}`,
	'@decky/ui':
		'export const { ButtonItem, DialogButton, DropdownItem, Focusable, PanelSection, PanelSectionRow, SliderField, TextField, ToggleField } = DFL; export const GamepadButton = DFL.GamepadButton ?? { OK: 1 }',
	react: 'export const { useCallback, useEffect, useRef, useState } = SP_REACT',
	'react/jsx-runtime': 'export const { jsx, jsxs, Fragment } = SP_JSX',
};
const { outputFiles } = await build({
	absWorkingDir: fileURLToPath(root),
	entryPoints: [fileURLToPath(new URL('index.tsx', plugin))],
	bundle: true,
	format: 'esm',
	jsx: 'automatic',
	write: false,
	plugins: [
		{
			name: 'decky-runtime',
			setup(builder) {
				builder.onResolve({ filter: /^(?:@decky\/(?:manifest|ui)|react(?:\/jsx-runtime)?)$/ }, ({ path }) => ({
					path,
					namespace: 'decky-runtime',
				}));
				builder.onLoad({ filter: /.*/, namespace: 'decky-runtime' }, ({ path }) => ({ contents: deckyModules[path] }));
			},
		},
	],
});

const zip = new JSZip();
const entry = zip.folder('tanukibcl-decky');
entry.file('dist/index.js', outputFiles[0].contents);
entry.file('plugin.json', manifestText);
entry.file('package.json', packageText);
entry.file('release.json', releaseText);
entry.file('main.py', await readFile(new URL('main.py', plugin)));
entry.file('py_modules/tanukibcl_update.py', await readFile(new URL('py_modules/tanukibcl_update.py', plugin)));
entry.file('LICENSE', await readFile(new URL('LICENSE', root)));
entry.file('LICENSE-decky-api', await readFile(new URL('node_modules/@decky/api/LICENSE', root)));

const outputDir = new URL('dist-steam-deck/', root);
const archive = new URL(`TanukiBCL-Decky-${version}.zip`, outputDir);
await mkdir(outputDir, { recursive: true });
await writeFile(archive, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
console.log(`Created ${fileURLToPath(archive)}`);
