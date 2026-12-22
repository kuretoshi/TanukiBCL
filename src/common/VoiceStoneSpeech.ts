// The room limit is a prefix length, independent of tokenizer word boundaries.
export function validStoneWord(value: unknown, maximum: number): value is string {
	return (
		typeof value === 'string' &&
		Number.isInteger(maximum) &&
		maximum >= 1 &&
		maximum <= 12 &&
		value.length <= 64 &&
		value === value.normalize('NFKC') &&
		Array.from(value).length >= 1 &&
		Array.from(value).length <= maximum &&
		/^[\p{L}\p{Nd}ー々]+$/u.test(value)
	);
}
export function recognisedStoneWord(tokens: unknown, final: boolean, maximum: number): string | undefined {
	const text = recognisedStoneTranscript(tokens, final);
	return text === undefined ? undefined : stoneTextPrefix(text, maximum);
}
export function recognisedStoneTranscript(tokens: unknown, final: boolean): string | undefined {
	if (!final || !Array.isArray(tokens) || tokens.length > 64) return;
	let text = '';
	for (const token of tokens) {
		if (!token || typeof token.word !== 'string' || token.word.length > 64) return;
		if (
			token.conf !== undefined &&
			(typeof token.conf !== 'number' || !Number.isFinite(token.conf) || token.conf < 0.55)
		)
			break;
		text += token.word;
	}
	return text || undefined;
}
export function stoneTextPrefix(text: unknown, maximum: number): string | undefined {
	if (typeof text !== 'string' || text.length > 4096 || !Number.isInteger(maximum) || maximum < 1 || maximum > 12)
		return;
	const normalized = text.normalize('NFKC');
	if (/[<>\p{Cc}\p{Cf}]/u.test(normalized)) return;
	const letters = normalized.replace(/[\s、。,.!！?？・:：;；…「」『』（）()【】[\]"']/gu, '');
	if (!/^[\p{L}\p{Nd}ー々]+$/u.test(letters)) return;
	const prefix = Array.from(letters).slice(0, maximum).join('');
	return validStoneWord(prefix, maximum) ? prefix : undefined;
}
