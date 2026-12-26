import { createReadStream, existsSync, statSync } from 'node:fs';
import { link, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

const graph = 'sensevoice/model.int8.onnx';
const expected = 'd5db4d0fed6b3f127a069b8705a215d519e47c093b39493948d4278521b6a1be';
const files = [
	[graph, 'sensevoice/shared.onnx', 'c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51'],
	[
		'sensevoice/tokens.txt',
		'sensevoice/tokens.txt',
		'f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc',
	],
	['silero_vad.onnx', 'silero_vad.onnx', '9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6'],
];
async function digest(path: string) {
	const hash = createHash('sha256');
	for await (const bytes of createReadStream(path, { highWaterMark: 1024 * 1024 })) hash.update(bytes);
	return hash.digest('hex');
}
function payload() {
	const name = 'speech-ja/ja-v1.onnx.gz';
	if (!process.resourcesPath) return join(process.cwd(), 'resources', name);
	if (!process.defaultApp) return join(process.resourcesPath, name);
	return fileURLToPath(new URL('../../resources/speech-ja/ja-v1.onnx.gz', import.meta.url));
}

function linksMatch(root: string, dir: string) {
	return files.every(([src, dest]) => {
		const a = statSync(join(root, src), { bigint: true });
		const b = statSync(join(dir, dest), { bigint: true });
		return a.isFile() && a.dev === b.dev && a.ino === b.ino;
	});
}

async function installGraph(root: string, dir: string) {
	await mkdir(dirname(dir), { recursive: true });
	const stage = await mkdtemp(dir + '.');
	try {
		const bytes = gunzipSync(await readFile(payload()), { maxOutputLength: 2734187 });
		if (createHash('sha256').update(bytes).digest('hex') !== expected) throw new Error('Invalid speech graph');
		await mkdir(join(stage, 'sensevoice'));
		for (const [src, dest] of files) await link(join(root, src), join(stage, dest));
		await writeFile(join(stage, graph), bytes, { flag: 'wx' });
		await writeFile(join(stage, 'ready.json'), JSON.stringify({ model: files[0][2], graph: expected }));
		await rename(stage, dir).catch((e) => {
			if (!existsSync(dir)) throw e;
		});
	} finally {
		await rm(stage, { force: true, recursive: true });
	}
}

// Publish one complete, versioned graph for every client. No writes to the shared model.
export async function prepareJapaneseSpeech(root: string): Promise<string> {
	const dir = join(root, '..', '..', 'ObsCaptions', 'ja-v1');
	try {
		for (const [src, , sha] of files) if ((await digest(join(root, src))) !== sha) return root;
		if (!existsSync(dir)) await installGraph(root, dir);
		if (!linksMatch(root, dir) || statSync(join(dir, graph)).size !== 2734187) return root;
		return (await digest(join(dir, graph))) === expected ? dir : root;
	} catch {
		return root;
	}
}

let cached: { key: string; value: Promise<string> } | undefined;
export function japaneseSpeechRoot(root: string) {
	try {
		const key =
			root +
			files
				.map(([name]) => {
					const f = statSync(join(root, name), { bigint: true });
					return [f.dev, f.ino, f.size, f.mtimeNs].join('/');
				})
				.join(':');
		if (cached?.key !== key) cached = { key, value: prepareJapaneseSpeech(root) };
		return cached.value;
	} catch {
		return Promise.resolve(root);
	}
}
