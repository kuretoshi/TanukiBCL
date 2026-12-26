import fs from 'node:fs';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { cosmeticPath } from './cosmeticPaths';

export interface NosZipImage {
	archive: string;
	entry: string;
	offset: number;
	compressedSize: number;
	size: number;
	method: number;
}

/** Index addon ZIP entries without extracting or modifying the game folder. */
function entries(archive: string): Map<string, NosZipImage> {
	const handle = fs.openSync(archive, 'r');
	try {
		const size = fs.fstatSync(handle).size;
		if (size > 512 * 1024 * 1024) throw new Error('Addon too large');
		const tail = Buffer.alloc(Math.min(size, 65557));
		fs.readSync(handle, tail, 0, tail.length, size - tail.length);
		let end = tail.length - 22;
		while (end >= 0 && tail.readUInt32LE(end) !== 0x06054b50) end--;
		if (end < 0 || tail.readUInt16LE(end + 4) || tail.readUInt16LE(end + 6)) throw new Error('Unsupported ZIP');
		const length = tail.readUInt32LE(end + 12),
			offset = tail.readUInt32LE(end + 16);
		if (length > 16 * 1024 * 1024 || offset + length > size) throw new Error('Invalid ZIP directory');
		const directory = Buffer.alloc(length);
		fs.readSync(handle, directory, 0, length, offset);
		const result = new Map<string, NosZipImage>();
		for (let cursor = 0; cursor < length;) {
			if (directory.readUInt32LE(cursor) !== 0x02014b50) throw new Error('Invalid ZIP entry');
			const nameLength = directory.readUInt16LE(cursor + 28),
				extra = directory.readUInt16LE(cursor + 30),
				comment = directory.readUInt16LE(cursor + 32);
			const entry = directory.toString('utf8', cursor + 46, cursor + 46 + nameLength).replace(/\\/g, '/');
			if (!(directory.readUInt16LE(cursor + 8) & 1) && !entry.endsWith('/') && !entry.split('/').includes('..'))
				result.set(entry, {
					archive,
					entry,
					offset: directory.readUInt32LE(cursor + 42),
					compressedSize: directory.readUInt32LE(cursor + 20),
					size: directory.readUInt32LE(cursor + 24),
					method: directory.readUInt16LE(cursor + 10),
				});
			cursor += 46 + nameLength + extra + comment;
		}
		return result;
	} finally {
		fs.closeSync(handle);
	}
}

export function readNosZipImage(image: NosZipImage): Buffer {
	if (image.size > 16 * 1024 * 1024 || image.compressedSize > 16 * 1024 * 1024 || ![0, 8].includes(image.method))
		throw new Error('Invalid ZIP image');
	const handle = fs.openSync(image.archive, 'r');
	try {
		const header = Buffer.alloc(30);
		fs.readSync(handle, header, 0, 30, image.offset);
		if (header.readUInt32LE(0) !== 0x04034b50) throw new Error('Invalid ZIP header');
		const bytes = Buffer.alloc(image.compressedSize);
		const offset = image.offset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
		if (fs.readSync(handle, bytes, 0, bytes.length, offset) !== bytes.length) throw new Error('Incomplete ZIP image');
		const result = image.method === 0 ? bytes : inflateRawSync(bytes, { maxOutputLength: 16 * 1024 * 1024 });
		if (result.length !== image.size) throw new Error('Invalid ZIP image size');
		return result;
	} finally {
		fs.closeSync(handle);
	}
}

function registerContents(
	all: Map<string, NosZipImage>,
	name: string,
	entry: NosZipImage,
	result: Map<string, ReadonlyMap<string, NosZipImage>>
): void {
	const contents = JSON.parse(
		readNosZipImage(entry)
			.toString('utf8')
			.replace(/^\uFEFF/, '')
	);
	const root = name.slice(0, -'Contents.json'.length);
	for (const [category, prefix] of [
		['Hats', 'noshat_'],
		['Visors', 'nosvisor_'],
		['Skins', 'nosskin_'],
	]) {
		const costumes = contents[category] ?? contents[category.toLowerCase()];
		if (!Array.isArray(costumes)) continue;
		const directory = `${root}${category}/`.toLowerCase();
		// Every costume in a category shares this directory; scan it once.
		const images = new Map(
			[...all]
				.filter(([name]) => name.toLowerCase().startsWith(directory) && /\.png$/i.test(name))
				.map(([name, image]) => [name.slice(directory.length).toLowerCase(), image] as const)
		);
		for (const costume of costumes) {
			if (typeof costume.Author !== 'string' || typeof costume.Name !== 'string') continue;
			result.set(`${prefix}${costume.Author}_${costume.Name}`, images);
		}
	}
}

function indexArchive(
	gameDirectory: string,
	file: string,
	result: Map<string, ReadonlyMap<string, NosZipImage>>
): void {
	try {
		const archive = fs.realpathSync(file);
		if (path.relative(gameDirectory, archive).startsWith('..')) return;
		const all = entries(archive);
		for (const [name, entry] of all) {
			if (!/(^|\/)MoreCosmic\/Contents\.json$/i.test(name) || entry.size > 4 * 1024 * 1024) continue;
			registerContents(all, name, entry, result);
		}
	} catch {
		/* Ignore an unavailable or unsupported addon; folder cosmetics still work. */
	}
}

export function indexNosAddonImages(gameDirectory: string): Map<string, ReadonlyMap<string, NosZipImage>> {
	const result = new Map<string, ReadonlyMap<string, NosZipImage>>();
	const directory = cosmeticPath(gameDirectory, 'Addons');
	if (!directory) return result;
	for (const file of fs.readdirSync(directory)) {
		if (file.toLowerCase().endsWith('.zip')) indexArchive(gameDirectory, path.join(directory, file), result);
	}
	return result;
}

const addonIdsByFile = new Map<string, { signature: string; ids: readonly string[] }>();
let addonIdsDirectory = '';

function archiveSignature(archive: string): string {
	const stat = fs.statSync(archive, { bigint: true });
	return `${archive}:${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
}

/** Identify addons without rereading unchanged ZIP directories and metadata. */
export function readNosAddonIds(gameDirectory: string): string[] {
	const root = path.resolve(gameDirectory);
	if (root !== addonIdsDirectory) {
		addonIdsByFile.clear();
		addonIdsDirectory = root;
	}
	const result = new Set<string>();
	const seen = new Set<string>();
	try {
		const directory = cosmeticPath(root, 'Addons') ?? path.join(root, 'Addons');
		for (const file of fs.readdirSync(directory)) {
			if (!file.toLowerCase().endsWith('.zip')) continue;
			const archive = path.join(directory, file);
			seen.add(archive);
			for (const id of collectNosAddonIds(root, archive)) result.add(id);
		}
	} catch {
		/* The addon folder is optional. */
	}
	for (const file of addonIdsByFile.keys()) if (!seen.has(file)) addonIdsByFile.delete(file);
	return [...result].sort();
}

function collectNosAddonIds(gameDirectory: string, file: string): readonly string[] {
	try {
		const archive = fs.realpathSync(file);
		const relative = path.relative(gameDirectory, archive);
		if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Addon outside game');
		const signature = archiveSignature(archive);
		const cached = addonIdsByFile.get(file);
		if (cached?.signature === signature) return cached.ids;
		const result = new Set<string>();
		for (const [name, entry] of entries(archive)) {
			if ((!name.endsWith('/addon.meta') && name !== 'addon.meta') || entry.size > 65536) continue;
			// NoS metadata can contain non-JSON True/False literals.
			const text = readNosZipImage(entry).toString('utf8');
			const id = /"Id"\s*:\s*"([A-Za-z0-9_.-]{1,128})"/.exec(text)?.[1];
			if (id) result.add(id);
		}
		if (signature !== archiveSignature(archive)) throw new Error('Addon changed during read');
		const ids = [...result];
		addonIdsByFile.set(file, { signature, ids });
		return ids;
	} catch {
		addonIdsByFile.delete(file);
		return [];
	}
}
