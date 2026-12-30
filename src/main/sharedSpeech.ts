import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import { japaneseSpeechRoot } from './japaneseSpeech';
import { spawnSpeech } from './speechProcess';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { encodeCaptionWav } from '../common/ObsCaptionAudio';
import type { ObsCaptionStatus } from '../common/ObsCaptions';

const workerName = 'runtime/TanukiSpeechWorker.exe';
const requiredFiles = [
	workerName,
	'runtime/sherpa-onnx-c-api.dll',
	'runtime/onnxruntime.dll',
	'sensevoice/model.int8.onnx',
	'sensevoice/tokens.txt',
	'silero_vad.onnx',
];

export function sharedSpeechRoot(): string | undefined {
	if (
		process.platform === 'win32' &&
		(process.arch === 'x64' || process.env.PROCESSOR_ARCHITEW6432 === 'AMD64') &&
		process.env.LOCALAPPDATA
	) {
		return join(process.env.LOCALAPPDATA, 'TanukiBCL', 'Speech', 'sherpa-2.0.2');
	}
}

export function sharedSpeechState(root: string | undefined): ObsCaptionStatus['state'] {
	if (!root) return 'unsupported';
	if (!requiredFiles.every((file) => existsSync(join(root, file)))) return 'model_missing';
	const windows = process.env.SystemRoot ?? process.env.WINDIR;
	const system = process.arch === 'ia32' ? 'Sysnative' : 'System32';
	const dlls = ['msvcp140.dll', 'msvcp140_1.dll', 'vcruntime140.dll', 'vcruntime140_1.dll'];
	if (
		!dlls.every((dll) => existsSync(join(root, 'runtime', dll)) || (windows && existsSync(join(windows, system, dll))))
	) {
		return 'runtime_missing';
	}
	return 'ready';
}

interface PendingSpeech {
	id: string;
	timer: ReturnType<typeof setTimeout>;
	resolve: (text?: string) => void;
}

/** Line protocol used by the TanukiBCL shared SenseVoice/Silero worker. */
export class SharedSpeechWorker {
	private child?: ChildProcessWithoutNullStreams;
	private pending?: PendingSpeech;
	private idle?: ReturnType<typeof setTimeout>;
	private warming?: Promise<string | undefined>;
	private keepReady = false;
	private sequence = 0;
	private retryAt = 0;
	private useBase = false;
	private adapted = false;
	failed = false;

	constructor(private readonly root: string) {}

	prepare(): void {
		this.keepReady = true;
		clearTimeout(this.idle);
		if (this.child || this.warming || Date.now() < this.retryAt) return;
		// A short test tone with VAD disabled makes the lazy worker load SenseVoice before speech arrives.
		const tone = new Int16Array(1600);
		for (let i = 0; i < tone.length; i++) tone[i] = i % 80 < 40 ? 512 : -512;
		const warming = this.request(Buffer.from(encodeCaptionWav(tone)), false);
		this.warming = warming;
		void warming.then(() => {
			if (this.warming === warming) this.warming = undefined;
		});
	}

	private generation = 0;
	private start(model: string): ChildProcessWithoutNullStreams {
		this.adapted = model !== this.root;
		const child = spawnSpeech(this.root, model);
		this.child = child;
		child.stderr.resume();
		child.on('error', () => this.fail(child));
		child.on('exit', () => this.fail(child));
		child.stdin.on('error', () => this.fail(child));
		createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', (line) => this.receive(child, line));
		return child;
	}

	private receive(child: ChildProcessWithoutNullStreams, line: string): void {
		if (child !== this.child || !this.pending) return;
		let response: { id?: string; text?: unknown; error?: unknown };
		try {
			response = JSON.parse(line);
		} catch {
			return;
		}
		if (response?.id !== this.pending.id) return;
		if (response.error || typeof response.text !== 'string' || response.text.length > 4096) {
			this.fail(child);
			return;
		}
		this.failed = false;
		this.finish(response.text.trim());
		if (!this.keepReady) this.idle = setTimeout(() => this.close(), 30_000);
	}

	private finish(text?: string): void {
		if (!this.pending) return;
		clearTimeout(this.pending.timer);
		this.pending.resolve(text);
		this.pending = undefined;
	}

	private fail(child: ChildProcessWithoutNullStreams): void {
		if (child !== this.child) return;
		this.stop();
		if (this.adapted) {
			// Fall back on the next utterance if the local runtime cannot load the graph.
			this.useBase = true;
			return;
		}
		this.failed = true;
		this.retryAt = Date.now() + 5000;
	}

	async transcribe(wav: unknown): Promise<string | undefined> {
		if (typeof wav !== 'string' || wav.length > 426_728) return;
		const bytes = Buffer.from(wav, 'base64');
		if (
			bytes.length < 3244 ||
			bytes.length > 320_044 ||
			bytes.length % 2 !== 0 ||
			bytes.toString('ascii', 0, 4) !== 'RIFF' ||
			bytes.toString('ascii', 8, 16) !== 'WAVEfmt ' ||
			bytes.readUInt32LE(24) !== 16_000 ||
			bytes.toString('ascii', 36, 40) !== 'data' ||
			bytes.readUInt32LE(40) !== bytes.length - 44
		)
			return;
		if (this.warming) {
			const generation = this.generation;
			await this.warming;
			if (generation !== this.generation) return;
		}
		if (this.pending || Date.now() < this.retryAt) return;
		return this.request(bytes, true);
	}

	private async request(bytes: Buffer, vad: boolean): Promise<string | undefined> {
		clearTimeout(this.idle);
		const generation = this.generation;
		const model = this.child || this.useBase ? this.root : await japaneseSpeechRoot(this.root);
		if (this.generation !== generation || this.pending) return;
		const child = this.child ?? this.start(model);
		const id = String(++this.sequence);
		return new Promise((resolve) => {
			this.pending = { id, resolve, timer: setTimeout(() => this.fail(child), 18_000) };
			const request = { id, maximum: 12, wav: bytes.toString('base64'), vad, captions: true };
			child.stdin.write(JSON.stringify(request) + '\n', (error) => {
				if (error) this.fail(child);
			});
		});
	}

	private stop(): void {
		this.generation++;
		clearTimeout(this.idle);
		this.warming = undefined;
		const child = this.child;
		this.child = undefined;
		child?.kill();
		this.finish();
	}

	close(): void {
		this.stop();
		this.keepReady = false;
		this.failed = false;
		this.retryAt = 0;
	}
}
