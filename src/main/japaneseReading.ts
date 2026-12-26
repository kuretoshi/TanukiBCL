import { applySpeechDictionary, emptyStoneDictionary, type VoiceStoneDictionary } from '../common/VoiceStoneDictionary';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { normaliseSpeech, heardForbiddenWord } from '../common/HeroSpeech';

let pending = 0;
const waiting: Array<() => void> = [];
/** Offline readings only. Recognized sentences are never cached, logged or written to disk. */
export async function matchForbiddenSpeech(
	text: unknown,
	words: readonly string[],
	dictionary: VoiceStoneDictionary = emptyStoneDictionary
): Promise<boolean> {
	if (typeof text !== 'string' || text.length > 4096 || words.length < 1 || words.length > 3) return false;
	// A compound or a contextual IME reading can conceal an exact hit in the original sentence.
	if (heardForbiddenWord(text, words, true)) return true;
	const texts = [text, ...words].map((value) =>
		normaliseSpeech(dictionary.entries.length ? applySpeechDictionary(value, dictionary, true) : value)
	);
	if (dictionary.entries.length && heardForbiddenWord(texts[0], texts.slice(1), true)) return true;
	if (!texts.some((t) => /[\p{Script=Han}々〆]/u.test(t))) return false;
	if (process.platform !== 'win32') return false;
	if (pending < 4) pending++;
	else {
		if (waiting.length >= 24) return false;
		await new Promise<void>((resolve) => waiting.push(resolve));
	}
	try {
		const { app } = await import('electron');
		const root = app.getAppPath().replace(/app\.asar$/, 'app.asar.unpacked');
		const executable = join(
			root,
			'out',
			'nos-reader',
			process.arch === 'ia32' ? 'x86' : 'x64',
			'TbclSnapshotReader.exe'
		);
		const readings = await new Promise<string[] | undefined>((resolve) => {
			const child = spawn(executable, ['japanese-reading'], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
			let output = '';
			const timer = setTimeout(() => {
				child.kill();
				resolve(undefined);
			}, 3000);
			child.on('error', () => {
				clearTimeout(timer);
				resolve(undefined);
			});
			child.stdin.on('error', () => {});
			child.stdout.setEncoding('utf8');
			child.stdout.on('data', (chunk: string) => {
				output += chunk;
				if (output.length > 32768) child.kill();
			});
			child.on('close', (code) => {
				clearTimeout(timer);
				try {
					const value: unknown = JSON.parse(output);
					resolve(
						code === 0 &&
							Array.isArray(value) &&
							value.length === texts.length &&
							value.every((t) => typeof t === 'string' && t.length <= 8192)
							? value
							: undefined
					);
				} catch {
					resolve(undefined);
				}
			});
			child.stdin.end(JSON.stringify(texts));
		});
		return (
			!!readings &&
			heardForbiddenWord(
				readings[0],
				readings.slice(1).filter((t) => !/[\p{Script=Han}々〆]/u.test(t)),
				true
			)
		);
	} catch {
		return false;
	} finally {
		const next = waiting.shift();
		if (next) next();
		else pending--;
	}
}
