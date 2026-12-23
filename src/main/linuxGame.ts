import { readdirSync, readFileSync, readlinkSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, resolve } from 'node:path';
import type { ModuleObject } from 'memoryjs';

export function amongUsProtonLocalAppData(prefix?: string): string {
	const steam = process.env.STEAM_COMPAT_CLIENT_INSTALL_PATH || join(homedir(), '.local', 'share', 'Steam');
	return join(prefix ?? join(steam, 'steamapps/compatdata/945360/pfx'), 'drive_c/users/steamuser/AppData/Local');
}

function linuxParentPid(pid: number): number {
	const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
	return Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ', 2)[1]);
}

function winePrefix(pid: number): string | undefined {
	const value = readFileSync(`/proc/${pid}/environ`, 'utf8')
		.split('\0')
		.find((entry) => entry.startsWith('WINEPREFIX='))
		?.slice('WINEPREFIX='.length);
	return value && isAbsolute(value) ? resolve(value) : undefined;
}

export function linuxProtonSession(pid: number) {
	try {
		const prefix = winePrefix(pid);
		const parent = linuxParentPid(pid);
		if (!prefix || !Number.isInteger(parent) || parent <= 1) return;
		const uid = statSync(`/proc/${pid}`).uid;
		const children = readFileSync(`/proc/${parent}/task/${parent}/children`, 'utf8').trim().split(/\s+/);
		const servers = children.flatMap((child) => {
			const serverPid = Number(child);
			if (!Number.isInteger(serverPid) || serverPid <= 1 || serverPid === pid) return [];
			try {
				const directory = `/proc/${serverPid}`;
				const name = readFileSync(join(directory, 'comm'), 'utf8').trim();
				if (!/^wineserver(?:64)?$/.test(name) || statSync(directory).uid !== uid || winePrefix(serverPid) !== prefix)
					return [];
				return [{ serverPid, executable: readlinkSync(join(directory, 'exe')), prefix }];
			} catch {
				return [];
			}
		});
		if (servers.length === 1) return servers[0];
	} catch {
		// The game may have exited before the Proton session could be resolved.
	}
}

function processSockets(pid: number): Set<string> {
	const sockets = new Set<string>();
	try {
		const directory = `/proc/${pid}/fd`;
		for (const fd of readdirSync(directory)) {
			try {
				const inode = /^socket:\[(\d+)\]$/.exec(readlinkSync(join(directory, fd)))?.[1];
				if (inode) sockets.add(inode);
			} catch {
				// The descriptor may close while it is being enumerated.
			}
		}
	} catch {
		// The process may have exited.
	}
	return sockets;
}

export function linuxLoopbackListeners(pid: number, wineServerPid?: number): Set<number> {
	const ports = new Set<number>();
	const sockets = processSockets(pid);
	if (wineServerPid) for (const inode of processSockets(wineServerPid)) sockets.add(inode);
	try {
		for (const line of readFileSync(`/proc/${pid}/net/tcp`, 'utf8').split('\n').slice(1)) {
			const [, address, , state, , , , , , inode] = line.trim().split(/\s+/);
			if (state === '0A' && address?.startsWith('0100007F:') && sockets.has(inode)) {
				ports.add(Number.parseInt(address.slice(9), 16));
			}
		}
	} catch {
		// The process may have exited.
	}
	return ports;
}

export function isLinuxProcessDescendant(pid: number, ancestor: number): boolean {
	try {
		while (pid > 1 && pid !== ancestor) {
			const parent = linuxParentPid(pid);
			if (!Number.isInteger(parent) || pid === parent) return false;
			pid = parent;
		}
		return pid === ancestor;
	} catch {
		return false;
	}
}

export function findLinuxGameAssembly(pid: number, maps: string): ModuleObject | null {
	for (const line of maps.split('\n')) {
		const match = /^([a-f\d]+)-([a-f\d]+) r\S+\s+0+\s+\S+\s+\d+\s+(\/.*\/GameAssembly\.dll)$/i.exec(line);
		if (!match) continue;
		const modBaseAddr = Number.parseInt(match[1], 16);
		return {
			modBaseAddr,
			modBaseSize: Number.parseInt(match[2], 16) - modBaseAddr,
			szExePath: match[3],
			szModule: basename(match[3]),
			th32ProcessID: pid,
		};
	}
	return null;
}

type GameCodeSection = { rva: number; bytes: Buffer };

export function readLinuxGameCode(read: (rva: number, length: number) => Buffer): GameCodeSection[] {
	const dos = read(0, 64);
	const headerRva = dos.readUInt32LE(0x3c);
	if (dos.toString('ascii', 0, 2) !== 'MZ' || headerRva < 64 || headerRva > 0x10000) {
		throw new Error('Cannot read GameAssembly.dll. Start Among Us through the Steam launch option.');
	}
	const header = read(headerRva, 24);
	const sectionCount = header.readUInt16LE(6);
	if (header.readUInt32LE(0) !== 0x4550 || sectionCount === 0 || sectionCount > 96) {
		throw new Error('Invalid GameAssembly.dll PE header');
	}
	const sections = read(headerRva + 24 + header.readUInt16LE(20), sectionCount * 40);
	const code: GameCodeSection[] = [];
	let totalBytes = 0;
	for (let offset = 0; offset < sections.length; offset += 40) {
		const size = Math.min(sections.readUInt32LE(offset + 8), sections.readUInt32LE(offset + 16));
		const rva = sections.readUInt32LE(offset + 12);
		const executable = (sections.readUInt32LE(offset + 36) & 0x20000000) !== 0;
		if (!executable || size === 0) continue;
		totalBytes += size;
		if (rva === 0 || totalBytes > 128 * 1024 * 1024) throw new Error('Invalid GameAssembly.dll code section');
		code.push({ rva, bytes: read(rva, size) });
	}
	if (code.length === 0) throw new Error('GameAssembly.dll has no executable section');
	return code.sort((a, b) => a.rva - b.rva);
}

export function findLinuxGamePattern(code: GameCodeSection[], signature: string, skip: number): number | undefined {
	const tokens = signature.trim().toLowerCase().split(/\s+/);
	if (tokens.some((token) => !/^(?:[a-f\d]{2}|\?\??)$/.test(token))) return;
	const normalized = tokens.map((token) => (token === '?' ? '??' : token)).join(' ');
	const anchors = [...normalized.matchAll(/[a-f\d]{2}(?: [a-f\d]{2})*/g)];
	const longest = anchors.sort((a, b) => b[0].length - a[0].length)[0];
	if (!longest) return;
	const anchor = Buffer.from(longest[0].replaceAll(' ', ''), 'hex');
	const anchorOffset = longest.index / 3;
	const pattern = tokens.map((token) => (token.startsWith('?') ? null : Number.parseInt(token, 16)));

	for (const { rva, bytes } of code) {
		let match = bytes.indexOf(anchor, anchorOffset);
		while (match >= 0) {
			const start = match - anchorOffset;
			if (start + pattern.length > bytes.length) break;
			if (pattern.every((byte, i) => byte === null || bytes[start + i] === byte) && skip-- === 0) {
				return rva + start;
			}
			match = bytes.indexOf(anchor, match + 1);
		}
	}
}
