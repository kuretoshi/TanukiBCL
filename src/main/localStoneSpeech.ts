import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { validStoneWord } from '../common/VoiceStoneSpeech';
import { validStoneWav } from './voiceStoneAudio';
import { vcRuntimeInstalled } from './vcRuntime';
import type { SharedSpeechStatus } from '../common/SharedSpeechSetup';
import { stoneDictionaryText, type VoiceStoneDictionary, emptyStoneDictionary } from '../common/VoiceStoneDictionary';

export function localSpeechRoot(): string {
	const data =
		process.platform === 'linux'
			? process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share')
			: (process.env.LOCALAPPDATA ?? '');
	return join(data, 'TanukiBCL', 'Speech', 'sherpa-2.0.2');
}
const linuxNativePackage = 'runtime/node_modules/sherpa-onnx-linux-x64';
const linuxWorker = () => fileURLToPath(new URL('./steamDeckSpeechWorker.js', import.meta.url));
let error = '';
let linuxWorkerFailed = false;
export function localSpeechStatus(refreshRuntime = false): SharedSpeechStatus {
	const root = localSpeechRoot();
	const linux = process.platform === 'linux';
	const runtimeInstalled = linux
		? process.arch === 'x64' &&
			[
				linuxWorker(),
				join(root, 'runtime/node_modules/sherpa-onnx-node/sherpa-onnx.js'),
				...['sherpa-onnx.node', 'libsherpa-onnx-c-api.so', 'libsherpa-onnx-cxx-api.so', 'libonnxruntime.so'].map(
					(name) => join(root, linuxNativePackage, name)
				),
			].every((path) => existsSync(path))
		: vcRuntimeInstalled(join(root, 'runtime'), refreshRuntime);
	const modelAvailable =
		(linux || !!process.env.LOCALAPPDATA) &&
		[
			...(linux ? [] : ['runtime/TanukiSpeechWorker.exe', 'runtime/sherpa-onnx-c-api.dll', 'runtime/onnxruntime.dll']),
			'sensevoice/model.int8.onnx',
			'sensevoice/tokens.txt',
			'silero_vad.onnx',
		].every((p) => existsSync(join(root, p)));
	const available = modelAvailable && runtimeInstalled;
	let enabled = true;
	try {
		enabled = JSON.parse(readFileSync(join(root, 'preferences.json'), 'utf8')).enabled !== false;
	} catch {
		/* Use the shared model by default when its files are available. */
	}
	return { runtimeInstalled, modelAvailable, available, enabled: available && enabled && !linuxWorkerFailed, error };
}
export function setLocalSpeech(enabled: unknown): boolean {
	if (typeof enabled !== 'boolean' || !localSpeechStatus().available) return false;
	const preference = join(localSpeechRoot(), 'preferences.json');
	const temporary = `${preference}.${randomUUID()}.tmp`;
	try {
		writeFileSync(temporary, JSON.stringify({ enabled }), { flag: 'wx' });
		renameSync(temporary, preference);
	} catch {
		try {
			unlinkSync(temporary);
		} catch {
			/* The temporary file may not have been created. */
		}
		error = '共有モデルの設定を保存できませんでした。';
		return false;
	}
	if (!enabled) localStoneWorker.close();
	linuxWorkerFailed = false;
	error = '';
	return true;
}
export interface StoneTranscription {
	text: string;
	word?: string;
}
interface SpeechResult {
	text?: string;
	word?: string;
}
class LocalStoneWorker {
	private child?: ChildProcessWithoutNullStreams;
	private buffer = '';
	private lastUsed = 0;
	private pending = new Map<
		string,
		{
			resolve: (result?: SpeechResult) => void;
			timer: ReturnType<typeof setTimeout>;
			maximum: number;
			dictionary: VoiceStoneDictionary;
		}
	>();
	private start(): void {
		if (this.child) return;
		const root = localSpeechRoot();
		const linux = process.platform === 'linux';
		const env: NodeJS.ProcessEnv = { ...process.env };
		if (linux) {
			env.ELECTRON_RUN_AS_NODE = '1';
			env.LD_LIBRARY_PATH = [join(root, linuxNativePackage), env.LD_LIBRARY_PATH].filter(Boolean).join(delimiter);
			delete env.LD_PRELOAD;
		}
		const child = spawn(
			linux ? process.execPath : join(root, 'runtime/TanukiSpeechWorker.exe'),
			linux ? [linuxWorker(), root] : [root],
			{ env, windowsHide: true, stdio: 'pipe' }
		);
		this.child = child;
		child.stderr.resume(); // No transcripts/audio are logged.
		child.stdout.setEncoding('utf8');
		child.stdout.on('data', (data: string) => this.receive(child, data));
		const failed = () => {
			if (linux && child === this.child) {
				linuxWorkerFailed = true;
				error = '共有モデルを起動できませんでした。軽量モデルで認識します。';
			}
			this.stop(child);
		};
		child.stdin.on('error', failed);
		child.on('error', failed);
		child.on('exit', failed);
	}
	private receive(child: ChildProcessWithoutNullStreams, data: string): void {
		if (child !== this.child) return;
		this.buffer += data;
		if (Buffer.byteLength(this.buffer) > 32768) {
			this.stop(child);
			return;
		}
		let end: number;
		while ((end = this.buffer.indexOf('\n')) >= 0) {
			const line = this.buffer.slice(0, end);
			this.buffer = this.buffer.slice(end + 1);
			this.accept(line);
		}
	}
	private accept(line: string): void {
		try {
			const result = JSON.parse(line),
				request = this.pending.get(result.id);
			if (!request) return;
			clearTimeout(request.timer);
			this.pending.delete(result.id);
			error = result.error ? '高精度ローカル認識に失敗しました。モデルを確認してください。' : '';
			if (process.platform === 'linux' && result.error === 'inference') {
				linuxWorkerFailed = true;
				error = '共有モデルの認識に失敗しました。軽量モデルで認識します。';
				this.close();
			}
			const word =
				typeof result.text === 'string' && !result.error
					? stoneDictionaryText(result.text, request.maximum, request.dictionary)
					: undefined;
			request.resolve({
				text: typeof result.text === 'string' && result.text.length <= 4096 && !result.error ? result.text : undefined,
				word: validStoneWord(word, request.maximum) ? word : undefined,
			});
		} catch {
			/* Ignore native library diagnostic lines. */
		}
	}
	transcribeText(wav: Uint8Array, signal: AbortSignal): Promise<string | undefined> {
		return this.transcribe(wav, 12, signal, true);
	}
	async transcribe(wav: Uint8Array, maximum: number, signal: AbortSignal, text = false): Promise<string | undefined> {
		const result = await this.request(wav, maximum, signal);
		return text ? result?.text : result?.word;
	}
	async transcribeStone(
		wav: Uint8Array,
		maximum: number,
		signal: AbortSignal,
		dictionary: VoiceStoneDictionary = emptyStoneDictionary
	): Promise<StoneTranscription | undefined> {
		const result = await this.request(wav, maximum, signal, dictionary);
		return result?.text === undefined ? undefined : { text: result.text, word: result.word };
	}
	private async request(
		wav: Uint8Array,
		maximum: number,
		signal: AbortSignal,
		dictionary: VoiceStoneDictionary = emptyStoneDictionary
	): Promise<SpeechResult | undefined> {
		if (!localSpeechStatus().enabled || !validStoneWav(wav) || signal.aborted || this.pending.size >= 4) return;
		if (signal.aborted || this.pending.size >= 4) return;
		this.lastUsed = Date.now();
		this.start();
		const child = this.child!,
			id = randomUUID();
		return new Promise((resolve) => {
			const finish = (result?: SpeechResult) => {
				signal.removeEventListener('abort', cancel);
				resolve(result);
			};
			const cancel = () => {
				const p = this.pending.get(id);
				if (p) clearTimeout(p.timer);
				this.pending.delete(id);
				if (this.pending.size === 0) this.stop(child);
				finish();
			};
			const timer = setTimeout(() => {
				error = '高精度ローカル認識が時間内に完了しませんでした。';
				this.stop(child);
			}, 18000);
			this.pending.set(id, { resolve: finish, timer, maximum, dictionary });
			signal.addEventListener('abort', cancel, { once: true });
			child.stdin.write(JSON.stringify({ id, maximum, wav: Buffer.from(wav).toString('base64') }) + '\n', (err) => {
				if (err) this.stop(child);
			});
		});
	}
	private stop(child: ChildProcessWithoutNullStreams): void {
		if (child !== this.child) return;
		this.child = undefined;
		this.buffer = '';
		child.kill();
		for (const p of this.pending.values()) {
			clearTimeout(p.timer);
			p.resolve();
		}
		this.pending.clear();
	}
	idle(): void {
		if (this.pending.size === 0 && Date.now() - this.lastUsed > 30000) this.close();
	}
	close(): void {
		if (this.child) this.stop(this.child);
	}
}
export const localStoneWorker = new LocalStoneWorker();
