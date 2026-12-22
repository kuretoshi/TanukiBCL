import { stoneTextPrefix, validStoneWord } from './VoiceStoneSpeech';

export interface VoiceStoneDictionaryEntry {
	word: string;
	readings: string[];
}
export interface VoiceStoneDictionary {
	schema: 1;
	entries: VoiceStoneDictionaryEntry[];
}
export const maximumDictionaryEntries = 100;
export const maximumDictionaryBytes = 8192;

function reading(value: unknown): string {
	if (typeof value !== 'string' || value.length > 128) throw new Error('読み方は32文字以内で入力してください。');
	const result = value.trim().normalize('NFKC');
	if (!/^[\p{L}\p{Nd}ー々]+$/u.test(result) || Array.from(result).length > 32)
		throw new Error('読み方は空白・記号を含めず、32文字以内で入力してください。');
	return result;
}

export function parseVoiceStoneDictionary(value: unknown): VoiceStoneDictionary {
	if (!value || typeof value !== 'object' || Array.isArray(value))
		throw new Error('登録辞書の形式が正しくありません。');
	const data = value as Record<string, unknown>;
	if (data.schema !== 1 || !Array.isArray(data.entries) || data.entries.length > maximumDictionaryEntries)
		throw new Error('登録辞書は100件までです。');
	const words = new Set<string>();
	const entries = data.entries.map((item: unknown): VoiceStoneDictionaryEntry => {
		if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('登録語の形式が正しくありません。');
		const entry = item as Record<string, unknown>;
		if (typeof entry.word !== 'string' || entry.word.length > 64)
			throw new Error('単語は12文字以内で入力してください。');
		const word = entry.word.trim().normalize('NFKC');
		if (!validStoneWord(word, 12)) throw new Error('単語は空白・記号を含めず、1〜12文字で入力してください。');
		const identity = word.toLowerCase();
		if (words.has(identity)) throw new Error('同じ単語がすでに登録されています。');
		words.add(identity);
		const aliases = entry.readings === undefined ? [] : entry.readings;
		if (!Array.isArray(aliases) || aliases.length > 3) throw new Error('別の表記・読み方は単語ごとに3件までです。');
		return { word, readings: [...new Set(aliases.map(reading))] };
	});
	const dictionary: VoiceStoneDictionary = { schema: 1, entries };
	if (new TextEncoder().encode(JSON.stringify(dictionary)).length > maximumDictionaryBytes)
		throw new Error('登録辞書の容量を超えています。読み方の登録数を減らしてください。');
	return dictionary;
}

export type RegisteredStoneWord = { matched: false } | { matched: true; word?: string };
const matchingText = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s/gu, '');

// A registered compound may span the lightweight tokenizer's boundaries.
// Leftmost match wins; at the same position prefer the longest spelling.
// A matched word exceeding the room limit must not fall back to a fragment.
export function registeredStoneWord(
	text: string,
	maximum: number,
	dictionary: VoiceStoneDictionary
): RegisteredStoneWord {
	if (typeof text !== 'string' || text.length > 4096) return { matched: false };
	const transcript = speechDictionaryKey(text);
	let best: { position: number; length: number; word: string } | undefined;
	for (const entry of dictionary.entries) {
		for (const spelling of [entry.word, ...entry.readings]) {
			const needle = speechDictionaryKey(spelling);
			const position = transcript.indexOf(needle);
			if (position < 0) continue;
			const length = Array.from(needle).length;
			if (!best || position < best.position || (position === best.position && length > best.length))
				best = { position, length, word: entry.word };
		}
	}
	return best
		? { matched: true, word: validStoneWord(best.word, maximum) ? best.word : undefined }
		: { matched: false };
}

export function registeredStoneTokens(
	tokens: unknown,
	final: boolean,
	maximum: number,
	dictionary: VoiceStoneDictionary
): RegisteredStoneWord {
	if (!final || !Array.isArray(tokens) || tokens.length > 64) return { matched: false };
	const words: string[] = [],
		runs: string[] = [];
	let run = '';
	for (const token of tokens) {
		const word = typeof token?.word === 'string' && token.word.length <= 64 ? token.word : '';
		words.push(word);
		const confident =
			word &&
			(token.conf === undefined ||
				(typeof token.conf === 'number' && Number.isFinite(token.conf) && token.conf >= 0.55));
		if (confident) run += word;
		else {
			runs.push(run);
			run = '';
		}
	}
	runs.push(run);
	const selected = registeredStoneWord(words.join(''), maximum, dictionary);
	if (!selected.matched || !selected.word) return selected;
	const word = selected.word;
	return {
		matched: true,
		word: runs.some((text) => {
			const match = registeredStoneWord(text, maximum, dictionary);
			return match.matched && match.word === word;
		})
			? word
			: undefined,
	};
}

export interface VoiceStoneRoomDictionary extends VoiceStoneDictionary {
	ready: boolean;
	revision: number;
	error?: string;
}
export const emptyStoneDictionary: VoiceStoneDictionary = { schema: 1, entries: [] };

/** Correct explicit readings in place; never select a later dictionary word instead of the sentence prefix. */
export function stoneDictionaryText(
	text: string,
	maximum: number,
	dictionary: VoiceStoneDictionary
): string | undefined {
	if (typeof text !== 'string' || text.length > 4096 || /[<>\p{Cc}\p{Cf}]/u.test(text)) return;
	const source = Array.from(text.normalize('NFKC').replace(/\s/gu, ''));
	const choices = dictionary.entries
		.flatMap((entry) =>
			[entry.word, ...entry.readings].map((alias) => ({
				from: speechDictionaryKey(alias),
				length: Array.from(alias.normalize('NFKC').replace(/\s/gu, '')).length,
				to: entry.word,
			}))
		)
		.sort((a, b) => b.length - a.length);
	let output = '';
	for (let offset = 0; offset < source.length;) {
		const match = choices.find(
			(choice) =>
				choice.from && speechDictionaryKey(source.slice(offset, offset + choice.length).join('')) === choice.from
		);
		output += match ? match.to : source[offset];
		offset += match ? match.length : 1;
		if (output.length > 4096) return;
	}
	return stoneTextPrefix(output, maximum);
}
export function validRoomStoneDictionary(value: unknown): value is VoiceStoneRoomDictionary {
	if (!value || typeof value !== 'object') return false;
	const d = value as VoiceStoneRoomDictionary;
	if (
		typeof d.ready !== 'boolean' ||
		!Number.isSafeInteger(d.revision) ||
		d.revision < 0 ||
		(d.error !== undefined && (typeof d.error !== 'string' || d.error.length > 256))
	)
		return false;
	try {
		parseVoiceStoneDictionary(d);
		return true;
	} catch {
		return false;
	}
}
export function roomStoneDictionary(value: unknown): VoiceStoneDictionary {
	return validRoomStoneDictionary(value) && value.ready ? parseVoiceStoneDictionary(value) : emptyStoneDictionary;
}

// The legacy schema/file name remains readable by existing room clients.
const speechDictionaryKey = (text: string): string =>
	matchingText(text).replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));

/** Resolve explicit dictionary spellings once, left to right; never cascade replacements. */
export function applySpeechDictionary(text: string, dictionary: VoiceStoneDictionary, reading = false): string {
	if (text.length > 4096) return '';
	const input = speechDictionaryKey(text);
	const choices = dictionary.entries
		.flatMap((entry) =>
			[entry.word, ...entry.readings].map((word) => ({
				from: speechDictionaryKey(word),
				to: speechDictionaryKey(reading ? (entry.readings[0] ?? entry.word) : entry.word),
			}))
		)
		.sort((a, b) => b.from.length - a.from.length);
	const starts = new Map<string, typeof choices>();
	for (const choice of choices) {
		if (!choice.from) continue;
		const first = choice.from[0];
		starts.set(first, [...(starts.get(first) ?? []), choice]);
	}
	let output = '';
	for (let offset = 0; offset < input.length;) {
		const match = starts.get(input[offset])?.find((choice) => input.startsWith(choice.from, offset));
		output += match ? match.to : input[offset];
		offset += match ? match.from.length : 1;
		if (output.length > 4096) return '';
	}
	return output;
}
