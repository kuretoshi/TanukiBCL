import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { app } from 'electron';
import { linuxProtonSession } from './linuxGame';
import { protonCosmeticResult } from './snrSecondaryCosmetics';

const pending = new Map<number, Promise<unknown>>();

export async function readProtonSnrCosmetics(pid: number): Promise<unknown> {
	const session = linuxProtonSession(pid);
	const reader = join(process.resourcesPath, 'snr-reader', 'SnrRoleReader.exe');
	if (!session || !existsSync(reader)) return;
	const env: NodeJS.ProcessEnv = {
		...process.env,
		WINEPREFIX: session.prefix,
		WINESERVER: session.executable,
		WINEDEBUG: '-all',
	};
	delete env.LD_PRELOAD;
	const wine = join(dirname(session.executable), 'wine');
	return new Promise((resolve) => {
		execFile(
			wine,
			[reader, '--proton-cosmetics'],
			{ env, windowsHide: true, timeout: 15000, maxBuffer: 1024 * 1024 },
			(error, stdout) => {
				try {
					resolve(error ? undefined : protonCosmeticResult(JSON.parse(stdout), pid));
				} catch {
					resolve(undefined);
				}
			}
		);
	});
}

export function readSnrRoles(pid: number, is64bit = false): Promise<unknown> {
	const existing = pending.get(pid);
	if (existing) return existing;
	const request = captureSnrRoles(pid, is64bit).finally(() => pending.delete(pid));
	pending.set(pid, request);
	return request;
}

async function captureSnrRoles(pid: number, is64bit: boolean): Promise<unknown> {
	const root = app.getAppPath().replace(/app\.asar$/, 'app.asar.unpacked');
	const executable = join(root, 'out', 'debug-reader', ...(is64bit ? ['x64'] : []), 'SnrRoleReader.exe');
	if (!existsSync(executable))
		return {
			status: 'error',
			message: 'SNR読み取りツールが未ビルドです。scripts/build-snr-reader.ps1を実行してください。',
		};
	return new Promise((resolve) => {
		execFile(
			executable,
			[String(pid)],
			{ windowsHide: true, timeout: 45000, maxBuffer: 1024 * 1024 },
			(error, stdout) => {
				try {
					const result = JSON.parse(stdout);
					if (result.status === 'error') resolve(result);
					else if (!error && result.status === 'ok' && result.pid === pid && Array.isArray(result.players))
						resolve(result);
					else resolve({ status: 'error', message: '取得結果を検証できませんでした。' });
				} catch {
					resolve({
						status: 'error',
						message: error?.killed ? '取得がタイムアウトしました。' : 'SNR役職情報の取得に失敗しました。',
					});
				}
			}
		);
	});
}
