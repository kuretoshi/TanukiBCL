import { mkdir, open, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
	maximumDictionaryBytes,
	parseVoiceStoneDictionary,
	type VoiceStoneDictionary,
} from '../common/VoiceStoneDictionary';
import { amongUsProtonLocalAppData } from './linuxGame';

async function readDictionaryBytes(path: string): Promise<Buffer> {
	const file = await open(path, 'r');
	try {
		const buffer = Buffer.alloc(maximumDictionaryBytes + 1);
		let length = 0;
		while (length < buffer.length) {
			const read = await file.read(buffer, length, buffer.length - length);
			if (!read.bytesRead) break;
			length += read.bytesRead;
		}
		if (length > maximumDictionaryBytes) throw new Error('登録辞書の容量を超えています。');
		return buffer.subarray(0, length);
	} finally {
		await file.close();
	}
}

export class VoiceStoneDictionaryStore {
	constructor(private directory: string) {}
	private get path() {
		if (!this.directory) throw new Error('この環境では登録辞書を保存できません。');
		return join(this.directory, 'VoiceStoneDictionary.json');
	}
	async load(): Promise<VoiceStoneDictionary> {
		try {
			const bytes = await readDictionaryBytes(this.path);
			return parseVoiceStoneDictionary(JSON.parse(bytes.toString('utf8')));
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { schema: 1, entries: [] };
			throw new Error('登録辞書を読み込めません。内容を確認してください。');
		}
	}
	async save(value: unknown): Promise<VoiceStoneDictionary> {
		const dictionary = parseVoiceStoneDictionary(value);
		const destination = this.path;
		await mkdir(this.directory, { recursive: true });
		const temporary = join(this.directory, `VoiceStoneDictionary-${randomUUID()}.tmp`);
		try {
			await writeFile(temporary, JSON.stringify(dictionary), { encoding: 'utf8', flag: 'wx' });
			await rename(temporary, destination);
		} finally {
			await unlink(temporary).catch(() => {});
		}
		return dictionary;
	}
}

function dictionaryDirectory(): string {
	if (process.platform === 'linux') {
		// NoS uses the regular Among Us prefix. SNR has its own prefix.
		return join(amongUsProtonLocalAppData(), 'TanukiBCL');
	}
	return process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'TanukiBCL') : '';
}

export const voiceStoneDictionary = new VoiceStoneDictionaryStore(dictionaryDirectory());
