import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { app } from 'electron';
import { NosReaderUnexpectedExitError } from './nosSnapshotTracker';
import { linuxProtonSession } from './linuxGame';

/** Resolve the NoS layout with a helper matching the game's architecture. */
export function resolveNosSnapshot(
	pid: number,
	command: 'layout' | 'palette' | 'roles' = 'layout',
	is64bit = false
): Promise<unknown> {
	const root = app.getAppPath().replace(/app\.asar$/, 'app.asar.unpacked');
	const executable = join(root, 'out', 'nos-reader', is64bit ? 'x64' : 'x86', 'TbclSnapshotReader.exe');
	if (!existsSync(executable)) return Promise.reject(new Error('NoS読み取りツールが見つかりません。'));
	return readMetadata(executable, [command, String(pid)], pid);
}

export async function resolveProtonNosSnapshot(
	pid: number,
	addonPid: number,
	command: 'layout' | 'palette'
): Promise<unknown> {
	const proton = linuxProtonSession(pid);
	const reader = join(process.resourcesPath, 'nos-reader', 'TbclSnapshotReader.exe');
	if (!proton || !existsSync(reader)) throw new Error('Proton の NoS 読み取りツールを起動できません。');
	const env: NodeJS.ProcessEnv = {
		...process.env,
		WINEPREFIX: proton.prefix,
		WINESERVER: proton.executable,
		WINEDEBUG: '-all',
	};
	delete env.LD_PRELOAD;
	const wine = join(dirname(proton.executable), 'wine');
	const metadata = await readMetadata(wine, [reader, command, String(addonPid)], addonPid, env);
	if (!('pid' in metadata) || metadata.pid !== addonPid) throw new Error('NoS読み取り対象が一致しません。');
	return { ...metadata, pid };
}

function readMetadata(executable: string, args: string[], pid: number, env?: NodeJS.ProcessEnv): Promise<object> {
	return new Promise((resolve, reject) => {
		execFile(
			executable,
			args,
			{ env, windowsHide: true, timeout: env ? 15000 : 45000, maxBuffer: 1024 * 1024 },
			(error, stdout) => {
				try {
					if (error && !stdout.trim())
						throw new NosReaderUnexpectedExitError('NoS読み取りツールが応答せず終了しました。');
					const response = JSON.parse(stdout);
					if (
						error ||
						response.status !== 'ok' ||
						response.pid !== pid ||
						!response.metadata ||
						typeof response.metadata !== 'object'
					)
						throw new Error(response.message || 'NoS読み取り位置の取得に失敗しました。');
					resolve(response.metadata);
				} catch (error) {
					reject(error);
				}
			}
		);
	});
}
