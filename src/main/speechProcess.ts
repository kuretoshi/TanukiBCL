import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export function localSpeechRoot(): string {
	const data =
		process.platform === 'linux'
			? process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share')
			: (process.env.LOCALAPPDATA ?? '');
	return join(data, 'TanukiBCL', 'Speech', 'sherpa-2.0.2');
}
const linuxNativePackage = 'runtime/node_modules/sherpa-onnx-linux-x64';
const linuxWorker = () => fileURLToPath(new URL('./steamDeckSpeechWorker.js', import.meta.url));
export function linuxSpeechReady(root: string) {
	return (
		process.arch === 'x64' &&
		[
			linuxWorker(),
			join(root, 'runtime/node_modules/sherpa-onnx-node/sherpa-onnx.js'),
			...['sherpa-onnx.node', 'libsherpa-onnx-c-api.so', 'libsherpa-onnx-cxx-api.so', 'libonnxruntime.so'].map((name) =>
				join(root, linuxNativePackage, name)
			),
		].every((path) => existsSync(path))
	);
}

export function spawnSpeech(root: string, model: string) {
	const linux = process.platform === 'linux';
	const env: NodeJS.ProcessEnv = { ...process.env };
	if (linux) {
		env.ELECTRON_RUN_AS_NODE = '1';
		env.LD_LIBRARY_PATH = [join(root, linuxNativePackage), env.LD_LIBRARY_PATH].filter(Boolean).join(delimiter);
		delete env.LD_PRELOAD;
	}
	return spawn(
		linux ? process.execPath : join(root, 'runtime/TanukiSpeechWorker.exe'),
		linux ? [linuxWorker(), root, model] : [model],
		{ env, windowsHide: true, stdio: 'pipe' }
	);
}
