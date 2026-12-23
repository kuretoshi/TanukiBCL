/** The shared speech worker accepts mono, signed 16-bit PCM at 16 kHz. */
export function encodeCaptionWav(pcm: Int16Array): Uint8Array {
	const buffer = new ArrayBuffer(44 + pcm.length * 2);
	const view = new DataView(buffer);
	const tag = (offset: number, text: string) => {
		for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
	};
	tag(0, 'RIFF');
	view.setUint32(4, buffer.byteLength - 8, true);
	tag(8, 'WAVEfmt ');
	view.setUint32(16, 16, true);
	view.setUint16(20, 1, true);
	view.setUint16(22, 1, true);
	view.setUint32(24, 16_000, true);
	view.setUint32(28, 32_000, true);
	view.setUint16(32, 2, true);
	view.setUint16(34, 16, true);
	tag(36, 'data');
	view.setUint32(40, pcm.length * 2, true);
	new Int16Array(buffer, 44).set(pcm);
	return new Uint8Array(buffer);
}
