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
export function shouldRecogniseSpeech(
	local: boolean,
	host: boolean,
	platform?: SpeechPlatform,
	delegated = false
): boolean {
	if (local) return host || !delegated;
	return host && (platform === 'web' || platform === 'mobile' || (platform === 'desktop' && delegated));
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
	const spelling = forbiddenSpelling(text);
	const normal = expandLongVowels(spelling);
	return words.some((word) => {
		const forbidden = forbiddenSpelling(word);
		// In そのうた, the preceding の would otherwise turn the initial う into お.
		return forbidden.length >= 2 && (spelling.includes(forbidden) || normal.includes(expandLongVowels(forbidden)));
	});
}
function forbiddenSpelling(text: string): string {
	// Keep standalone NG equivalent to its reading without matching the end of "song".
	return normaliseSpeech(text).replace(/(^|[^a-z])ng(?=$|[^a-z])/g, '$1えぬじー');
}
function expandLongVowels(reading: string): string {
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
// TopMaker alone sends these three fixed spellings. A custom hero has at most two.
// SenseVoice often turns the shout into numerals or kanji. Never correct a partial clip.
const topShotFinal =
	/^(?:(?:ご[ーう]?|go|5|五|号)しゅ[ーう]?と|(?:ご|5|五|合|豪|剛|う|うぉ|ぉ)州ゅ?ー?と|5しゅ途|(?:りお|[利理][お王]|うぉー)しゅーと)$/;
export function heardTransformation(
	text: unknown,
	words: readonly string[],
	final = true,
	dictionary: VoiceStoneDictionary = emptyStoneDictionary
): boolean {
	if (typeof text !== 'string' || text.length > 4096) return false;
	const topShot =
		words.length === 3 && words[0] === 'GOシュート' && words[1] === 'ゴーシュート' && words[2] === 'Go shoot';
	text = applySpeechDictionary(text, dictionary);
	words = words.map((word) => applySpeechDictionary(word, dictionary));
	if (words.length === 0) return heardHenshin(text, final);
	if (typeof text !== 'string' || text.length > 4096) return false;
	if (words[0] === '変身' && heardHenshin(text, final)) return true;
	const normal = normaliseSpeech(text);
	if (topShot && final && topShotFinal.test(normal)) return true;
	if (words.some((word) => normaliseSpeech(word).length >= 2 && normal.includes(normaliseSpeech(word)))) return true;
	// Observed SenseVoice substitution; keep this exact, final-only and scoped
	// to the configured hero trigger, just like the default 変身/返信 correction.
	return final && normal === '乗着' && words.some((word) => ['蒸着', 'じょうちゃく'].includes(normaliseSpeech(word)));
}
