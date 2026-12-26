import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { execFileSync } from 'node:child_process';
import { dirname } from 'node:path';
import { build } from 'esbuild';

const children = [],
	requests = [];
let writes = 0;
globalThis.__stoneDetails = {
	spawn(_exe, args) {
		const child = new EventEmitter();
		child.stdout = Object.assign(new EventEmitter(), { setEncoding() {} });
		child.stderr = { resume() {} };
		child.stdin = Object.assign(new EventEmitter(), {
			write(line, callback) {
				requests.push(JSON.parse(line));
				callback?.();
			},
		});
		child.kill = () => {};
		child.model = args.at(-1);
		children.push(child);
		return child;
	},
	write() {
		writes++;
	},
};
const baseline = process.argv.includes('--baseline');
let worker;
try {
	const result = await build({
		entryPoints: ['src/main/localStoneSpeech.ts'],
		bundle: true,
		platform: 'node',
		format: 'esm',
		write: false,
		plugins: [
			{
				name: 'isolated-native-worker',
				setup(b) {
					b.onResolve({ filter: /^node:child_process$/ }, () => ({ path: 'spawn', namespace: 'fixture' }));
					b.onResolve({ filter: /^\.\/japaneseSpeech$/ }, () => ({ path: 'model', namespace: 'fixture' }));
					b.onLoad({ filter: /^model$/, namespace: 'fixture' }, () => ({
						contents: 'export const japaneseSpeechRoot = async () => "fixture-ja-v1"',
					}));
					b.onResolve({ filter: /^node:fs$/ }, () => ({ path: 'fs', namespace: 'fixture' }));
					b.onResolve({ filter: /^\.\/vcRuntime$/ }, () => ({ path: 'runtime', namespace: 'fixture' }));
					b.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({
						contents:
							path === 'spawn'
								? 'export const spawn=(...a)=>globalThis.__stoneDetails.spawn(...a)'
								: path === 'fs'
									? 'export const renameSync=()=>globalThis.__stoneDetails.write(),unlinkSync=()=>globalThis.__stoneDetails.write(),existsSync=()=>true,readFileSync=()=>"{\\"enabled\\":true}",writeFileSync=(...a)=>globalThis.__stoneDetails.write(...a)'
									: 'export const vcRuntimeInstalled=()=>true',
					}));
					if (baseline)
						b.onLoad({ filter: /localStoneSpeech\.ts$/ }, ({ path }) => ({
							contents: execFileSync(
								'git',
								[
									'-c',
									`safe.directory=${process.cwd().replaceAll('\\', '/')}`,
									'show',
									'HEAD:src/main/localStoneSpeech.ts',
								],
								{ encoding: 'utf8' }
							),
							loader: 'ts',
							resolveDir: dirname(path),
						}));
				},
			},
		],
	});
	({ localStoneWorker: worker } = await import(
		`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].contents).toString('base64')}`
	));
	assert.equal(
		typeof worker.transcribeStone,
		'function',
		'The worker must return transcript and adopted word together'
	);
	const wav = Buffer.alloc(3244);
	wav.write('RIFF');
	wav.writeUInt32LE(3236, 4);
	wav.write('WAVEfmt ', 8);
	wav.writeUInt32LE(16, 16);
	wav.writeUInt16LE(1, 20);
	wav.writeUInt16LE(1, 22);
	wav.writeUInt32LE(16000, 24);
	wav.writeUInt32LE(32000, 28);
	wav.writeUInt16LE(2, 32);
	wav.writeUInt16LE(16, 34);
	wav.write('data', 36);
	wav.writeUInt32LE(3200, 40);
	async function respond(call, response) {
		const before = requests.length;
		const pending = call();
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(requests.length, before + 1, 'Exactly one native inference request per call');
		const line = JSON.stringify({ id: requests.at(-1).id, ...response }) + '\n';
		children.at(-1).stdout.emit('data', line.slice(0, 9));
		children.at(-1).stdout.emit('data', line.slice(9));
		return pending;
	}
	const signal = () => AbortSignal.timeout(18000);
	const stopped = worker.transcribeText(wav, signal());
	worker.close();
	assert.equal(await stopped, undefined, 'Explicit shutdown still cancels model preparation');
	assert.equal(requests.length, 0);
	// The renderer polls the bridge while the asynchronous model check is still running.
	const opening = worker.transcribeText(wav, signal());
	worker.idle();
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(requests.length, 1, 'An idle poll during preparation cannot drop the first utterance');
	assert.equal(worker.isWarm, false);
	children[0].stdout.emit('data', JSON.stringify({ id: requests[0].id, text: '' }) + '\n');
	assert.equal(await opening, '');
	assert.equal(worker.isWarm, false, 'Silence may only load VAD, not the recognizer');
	assert.deepEqual(
		await respond(() => worker.transcribeStone(wav, 8, signal()), {
			text: 'インポスターがいました',
			word: 'インポスター',
		}),
		{ text: 'インポスターがいました', word: 'インポスターがい' }
	);
	assert.equal(worker.isWarm, true, 'The first transcript confirms model startup');
	assert.deepEqual(await respond(() => worker.transcribeStone(wav, 8, signal()), { text: 'えー、あの' }), {
		text: 'えー、あの',
		word: 'えーあの',
	});
	assert.deepEqual(
		await respond(() => worker.transcribeStone(wav, 1, signal()), { text: 'インポスター', word: 'インポスター' }),
		{ text: 'インポスター', word: 'イ' },
		'The room limit truncates the complete transcript'
	);
	assert.equal(
		await respond(() => worker.transcribe(wav, 8, signal()), { word: '猫' }),
		undefined,
		'A missing transcript cannot fall back to a worker-selected later word'
	);
	assert.equal(
		await respond(() => worker.transcribeText(wav, signal()), { text: '猫がいました', word: '猫' }),
		'猫がいました'
	);
	assert.equal(
		await respond(() => worker.transcribe(wav, 8, signal(), true), { text: '猫がいました', word: '猫' }),
		'猫がいました'
	);
	assert.equal(
		await respond(() => worker.transcribeStone(wav, 8, signal()), { text: 'x'.repeat(4097), word: '猫' }),
		undefined
	);
	assert.equal(
		await respond(() => worker.transcribeStone(wav, 8, signal()), { text: '猫', word: '猫', error: 'failed' }),
		undefined
	);
	assert.equal(children.length, 1, 'Details and legacy methods reuse one native model process');
	assert.equal(worker.isWarm, false, 'A replacement worker starts cold');
	assert.equal(children[0].model, 'fixture-ja-v1', 'Role recognition uses the trained model');
	assert.equal(await respond(() => worker.transcribeText(wav, signal()), { text: '変身' }), '変身');
	assert.equal(children.length, 2);
	assert.match(children[1].model, /sherpa-2\.0\.2$/, 'A worker error falls back to the original model');
	const before = requests.length;
	assert.equal(await worker.transcribeStone(wav, 8, AbortSignal.abort()), undefined);
	assert.equal(await worker.transcribeStone(new Uint8Array(), 8, signal()), undefined);
	assert.equal(requests.length, before, 'Cancelled and invalid WAV requests never reach the model');
	const controller = new AbortController();
	const cancelled = worker.transcribeStone(wav, 8, controller.signal);
	controller.abort();
	assert.equal(await cancelled, undefined, 'Cancellation releases the pending detailed result');
	assert.equal(writes, 0, 'Recognition never persists audio or transcripts');
	console.log(
		'PASS stone details: one inference/full transcript/validated word; legacy APIs, bounds, cancellation and no persistence'
	);
} finally {
	worker?.close();
	delete globalThis.__stoneDetails;
}
