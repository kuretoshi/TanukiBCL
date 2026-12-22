import {
	applySpeechDictionary,
	emptyStoneDictionary,
	type VoiceStoneDictionary,
	type VoiceStoneRoomDictionary,
} from './VoiceStoneDictionary';
export interface HeroSpeechPlayer {
	playerId: number;
	kind: 'hero' | 'ng' | 'stone';
	request: number;
	expires: number;
	words: string[];
	maxCharacters?: number;
	recognizer?: 'local' | 'local-neural';
	recordUntil?: number;
	recordStarted?: number;
}
export type SpeechPlatform = 'desktop' | 'web' | 'mobile';
export function shouldRecogniseSpeech(local: boolean, host: boolean, platform?: SpeechPlatform): boolean {
	return local || (host && (platform === 'web' || platform === 'mobile'));
}
export function normaliseSpeech(text: string): string {
	return text
		.normalize('NFKC')
		.toLocaleLowerCase('ja')
		.replace(/[\s、。！!？?・]/g, '')
		.replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
}
export function heardForbiddenWord(text: unknown, words: readonly string[], final: boolean): boolean {
	if (!final || typeof text !== 'string' || text.length > 4096) return false;
	const normal = normaliseForbiddenSpeech(text);
	return words.some((word) => {
		const forbidden = normaliseForbiddenSpeech(word);
		return forbidden.length >= 2 && normal.includes(forbidden);
	});
}
function normaliseForbiddenSpeech(text: string): string {
	// SenseVoice can spell the same name as ジイル or ジール. Expand only
	// kana prolonged marks, without fuzzy substitutions or changing hero words.
	const groups = [
		'ぁあかがさざただなはばぱまゃやらゎわゕ',
		'ぃいきぎしじちぢにひびぴみりゐ',
		'ぅうくぐすずつづぬふぶぷむゅゆるゔ',
		'ぇえけげせぜてでねへべぺめれゑゖ',
		'ぉおこごそぞとどのほぼぽもょよろを',
	];
	let result = '';
	// IME leaves this initialism as Latin letters. Keep its spoken reading
	// equivalent, without rewriting letters inside English words such as song.
	const reading = normaliseSpeech(text).replace(/(^|[^a-z])ng(?=$|[^a-z])/g, '$1えぬじー');
	for (const c of reading) {
		const previous = result.at(-1);
		const vowel = (c === 'ー' || c === 'う') && previous ? groups.findIndex((group) => group.includes(previous)) : -1;
		result += c === 'ー' && vowel >= 0 ? 'あいうえお'[vowel] : c === 'う' && vowel === 4 ? 'お' : c;
	}
	return result;
}
export interface HeroSpeechState {
	stoneDictionary?: VoiceStoneRoomDictionary;
	localNeuralConfigured?: boolean;
	pid: number;
	session: string;
	players: HeroSpeechPlayer[];
}
export function heardHenshin(text: unknown, final = true): boolean {
	if (typeof text !== 'string' || text.length > 4096) return false;
	const normalized = text.normalize('NFKC').replace(/[\s、。！!？?・]/g, '');
	return (
		normalized.includes('変身') ||
		normalized.includes('へんしん') ||
		normalized.includes('ヘンシン') ||
		(final && ['返信', '変信', '返身'].includes(normalized))
	);
}
export function heardTransformation(
	text: unknown,
	words: readonly string[],
	final = true,
	dictionary: VoiceStoneDictionary = emptyStoneDictionary
): boolean {
	if (typeof text !== 'string' || text.length > 4096) return false;
	text = applySpeechDictionary(text, dictionary);
	words = words.map((word) => applySpeechDictionary(word, dictionary));
	if (words.length === 0) return heardHenshin(text, final);
	if (typeof text !== 'string' || text.length > 4096) return false;
	if (words[0] === '変身' && heardHenshin(text, final)) return true;
	const normal = normaliseSpeech(text);
	if (words.some((word) => normaliseSpeech(word).length >= 2 && normal.includes(normaliseSpeech(word)))) return true;
	// Observed SenseVoice substitution; keep this exact, final-only and scoped
	// to the configured hero trigger, just like the default 変身/返信 correction.
	return final && normal === '乗着' && words.some((word) => ['蒸着', 'じょうちゃく'].includes(normaliseSpeech(word)));
}
