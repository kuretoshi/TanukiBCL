import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { build } from 'esbuild';
import { mkdtemp, readFile, writeFile, rm, unlink, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
const dir = await mkdtemp(join(tmpdir(), 'tanuki-local-speech-'));
const root = join(process.env.LOCALAPPDATA, 'TanukiBCL/Speech/sherpa-2.0.2');
const preference = join(root, 'preferences.json');
let previous;
try {
	previous = await readFile(preference);
} catch {}
let worker;
let changedPreference = false;
function wavePcm(buffer) {
	let at = 12;
	while (at + 8 <= buffer.length) {
		const size = buffer.readUInt32LE(at + 4);
		if (buffer.toString('ascii', at, at + 4) === 'data') return buffer.subarray(at + 8, at + 8 + size);
		at += 8 + size + (size % 2);
	}
	throw Error('WAV');
}
try {
	const result = await build({
		entryPoints: ['src/main/localStoneSpeech.ts', 'src/common/VoiceStoneAudio.ts', 'src/common/HeroSpeech.ts'],
		outdir: dir,
		bundle: true,
		platform: 'node',
		format: 'esm',
		write: false,
	});
	for (const file of result.outputFiles) {
		await mkdir(dirname(file.path), { recursive: true });
		await writeFile(file.path.replace(/\.js$/, '.mjs'), file.contents);
	}
	const { localSpeechStatus, setLocalSpeech, localStoneWorker } = await import(
		pathToFileURL(join(dir, 'main/localStoneSpeech.mjs'))
	).catch(async () => {
		const file = result.outputFiles.find((f) => f.path.includes('localStoneSpeech'));
		const target = join(dir, 'worker.mjs');
		await writeFile(target, file.contents);
		return import(pathToFileURL(target));
	});
	worker = localStoneWorker;
	assert(localSpeechStatus().available);
	if (!previous) assert(localSpeechStatus().enabled, 'Prepared shared model is the default');
	if (!localSpeechStatus().enabled) {
		assert(setLocalSpeech(true));
		changedPreference = true;
	}
	const audio = await readFile(join(root, '../evaluation/Microsoft_Haruka_Desktop-0.wav'));
	const pcm = wavePcm(audio);
	const common = result.outputFiles.find((f) => f.path.includes('VoiceStoneAudio'));
	const commonPath = join(dir, 'common.mjs');
	await writeFile(commonPath, common.contents);
	const { StonePcm } = await import(pathToFileURL(commonPath));
	const capture = new StonePcm();
	capture.append(
		Float32Array.from({ length: pcm.length / 2 }, (_, i) => pcm.readInt16LE(i * 2) / 32768),
		16000
	);
	const policyFile = result.outputFiles.find((f) => f.path.includes('HeroSpeech'));
	const policyPath = join(dir, 'policy.mjs');
	await writeFile(policyPath, policyFile.contents);
	const { heardTransformation, heardForbiddenWord } = await import(pathToFileURL(policyPath));
	let pid;
	assert.equal(worker.isWarm, false);
	for (const [file, kind, words] of [
		['Microsoft_Haruka_Desktop-5.wav', 'ng', ['インポスター']],
		['Microsoft_Haruka_Desktop-6.wav', 'hero', ['変身']],
		['Microsoft_Haruka_Desktop-3.wav', 'ng', ['タスク']],
	]) {
		const raw = wavePcm(await readFile(join(root, '../evaluation', file))),
			capture = new StonePcm();
		capture.append(
			Float32Array.from({ length: raw.length / 2 }, (_, i) => raw.readInt16LE(i * 2) / 32768),
			16000
		);
		const pending = worker.transcribeText(capture.wav(), AbortSignal.timeout(18000));
		worker.idle();
		const transcript = await pending;
		assert.equal(worker.isWarm, true);
		pid ??= worker.child.pid;
		assert.equal(worker.child.pid, pid);
		assert(
			kind === 'hero' ? heardTransformation(transcript, words, true) : heardForbiddenWord(transcript, words, true),
			`shared ${kind} recognition: ${file}: ${JSON.stringify(transcript)}`
		);
	}
	assert.equal(await worker.transcribe(capture.wav(), 8, AbortSignal.timeout(18000)), 'インポスター');
	assert.deepEqual(
		await Promise.all(Array.from({ length: 4 }, () => worker.transcribe(capture.wav(), 8, AbortSignal.timeout(18000)))),
		Array(4).fill('インポスター')
	);
	assert.equal(worker.child.pid, pid, 'One native worker serves concurrent role requests');
	if (process.env.BCL_EXPECT_OBS_JA === '1') {
		// Held-out caption example. The base model can transcribe ベント as 弁ン当 here.
		if (worker.child.spawnargs.at(-1) === root) {
			const hash = createHash('sha256');
			for await (const bytes of createReadStream(join(root, 'sensevoice/model.int8.onnx'))) hash.update(bytes);
			assert.equal(hash.digest('hex'), '4d6896718ca71263daeaaa3f62b3b3191652df73c4498df789a5e7c2066cd462');
		} else assert.equal(worker.child.spawnargs.at(-1), join(root, '../../ObsCaptions/ja-v1'));
		const request = { voice: 'Microsoft Sayaka', rate: 1, text: '今の人はベントに入りましたか' };
		const input = JSON.stringify(request).replace(/[^\x00-\x7f]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
		const audio = execFileSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', 'scripts/obs-ja/synthesize.ps1'], {
			input: input + '\n', encoding: 'utf8', windowsHide: true,
		});
		const raw = Buffer.concat([Buffer.alloc(6400), Buffer.from(audio.trim(), 'base64'), Buffer.alloc(16000)]);
		const phrase = new StonePcm();
		phrase.append(Float32Array.from({ length: raw.length / 2 }, (_, i) => raw.readInt16LE(i * 2) / 32768), 16000);
		const transcript = await worker.transcribeText(phrase.wav(), AbortSignal.timeout(18000));
		assert(heardForbiddenWord(transcript, ['ベント'], true), 'Japanese caption adaptation preserves the NG word inside a sentence');
		assert(!heardForbiddenWord(transcript, ['タスク'], true));
	}
	assert.equal(worker.child.pid, pid, 'Stone, hero and NG share the same native model instance');
	const abort = new AbortController();
	abort.abort();
	assert.equal(await worker.transcribe(capture.wav(), 8, abort.signal), undefined);
	console.log(
		'PASS Electron local SenseVoice: existing shared model, Japanese compound, WAV bounds, cancellation and native process cleanup'
	);
} finally {
	worker?.close();
	if (changedPreference) {
		if (previous) await writeFile(preference, previous);
		else await unlink(preference).catch(() => {});
	}
	await rm(dir, { recursive: true, force: true });
}
