import { validStoneWord } from '../../common/VoiceStoneSpeech';

export type VoiceStoneRecognitionEngine = 'vosk' | 'sensevoice';
export interface VoiceStoneRecognitionSnapshot {
	engine: VoiceStoneRecognitionEngine;
	phase: 'listening' | 'processing' | 'result' | 'error';
	text: string;
	word?: string;
}

// The main window keeps only its own latest request in memory. This store is
// deliberately separate from game/voice state sent to peers and overlays.
export function createVoiceStoneRecognition() {
	let key = '';
	let snapshot: VoiceStoneRecognitionSnapshot | undefined;
	const listeners = new Set<() => void>();
	const identity = (session: string, player: number, request: number) => `${session}|${player}|${request}`;
	function publish(next: VoiceStoneRecognitionSnapshot | undefined) {
		if (
			snapshot === next ||
			(snapshot &&
				next &&
				snapshot.engine === next.engine &&
				snapshot.phase === next.phase &&
				snapshot.text === next.text &&
				snapshot.word === next.word)
		)
			return;
		snapshot = next && Object.freeze(next);
		for (const listener of listeners) listener();
	}
	function current(session: string, player: number, request: number, engine: VoiceStoneRecognitionEngine) {
		return snapshot?.engine === engine && key === identity(session, player, request);
	}
	return {
		subscribe(listener: () => void): () => void {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		getSnapshot: () => snapshot,
		begin(session: string, player: number, request: number, engine: VoiceStoneRecognitionEngine) {
			if (current(session, player, request, engine)) return;
			key = identity(session, player, request);
			publish({ engine, phase: 'listening', text: '' });
		},
		processing(session: string, player: number, request: number) {
			if (snapshot && key === identity(session, player, request)) publish({ ...snapshot, phase: 'processing' });
		},
		result(
			session: string,
			player: number,
			request: number,
			engine: VoiceStoneRecognitionEngine,
			text: string,
			word?: string,
			append = false
		) {
			if (!current(session, player, request, engine) || typeof text !== 'string' || text.length > 4096) return;
			const fullText = append && snapshot.text ? `${snapshot.text} ${text}`.trim() : text;
			if (fullText.length > 4096) return;
			publish({ engine, phase: 'result', text: fullText, word: validStoneWord(word, 12) ? word : undefined });
		},
		fail(session: string, player: number, request: number, engine: VoiceStoneRecognitionEngine) {
			if (current(session, player, request, engine)) publish({ engine, phase: 'error', text: '' });
		},
		endListening() {
			if (snapshot?.phase === 'listening') publish({ ...snapshot, phase: 'result' });
		},
		clear() {
			key = '';
			publish(undefined);
		},
	};
}

export const voiceStoneRecognition = createVoiceStoneRecognition();
