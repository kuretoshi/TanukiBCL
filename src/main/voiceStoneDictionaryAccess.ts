import { GameState, type AmongUsState } from '../common/AmongUsState';
import {
	roomStoneDictionary,
	validRoomStoneDictionary,
	type VoiceStoneRoomDictionary,
} from '../common/VoiceStoneDictionary';
import type { VoiceStoneDictionaryStore } from './voiceStoneDictionary';

export function dictionaryAccess(state?: AmongUsState): { shared: boolean; editable: boolean } {
	const shared = !!state && [GameState.LOBBY, GameState.TASKS, GameState.DISCUSSION].includes(state.gameState);
	return { shared, editable: !shared || state!.isHost };
}
export async function dictionaryView(
	store: VoiceStoneDictionaryStore,
	state?: AmongUsState,
	room?: VoiceStoneRoomDictionary
) {
	const access = dictionaryAccess(state);
	if (access.shared && validRoomStoneDictionary(room) && room.ready)
		return { ...roomStoneDictionary(room), ...access, ready: true, error: room.error ?? '' };
	if (access.shared && !access.editable)
		return {
			schema: 1,
			entries: [],
			...access,
			ready: false,
			error: 'ホストの辞書の同期を待っています。アドオンが対応版か確認してください。',
		};
	return {
		...(await store.load()),
		...access,
		ready: !access.shared,
		error: access.shared ? '保存した辞書は対応アドオンから部屋へ同期されます。' : '',
	};
}
