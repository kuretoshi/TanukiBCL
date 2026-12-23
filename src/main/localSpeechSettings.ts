import { ipcMain } from 'electron';
import type { AmongUsState } from '../common/AmongUsState';
import { hasTanukiAddon } from '../common/tanukiAddon';
import { localSpeechStatus, setLocalSpeech } from './localStoneSpeech';
import { voiceStoneDictionary } from './voiceStoneDictionary';
import { dictionaryAccess, dictionaryView } from './voiceStoneDictionaryAccess';
import { nosAddonLink } from './nosAddonLink';

export type SpeechDictionaryContext = { pid: number; state?: AmongUsState };

function activeDictionaryRoom(state?: AmongUsState): AmongUsState | undefined {
	return process.platform === 'linux' && !hasTanukiAddon(state) ? undefined : state;
}

export function getSpeechDictionary({ pid, state }: SpeechDictionaryContext) {
	return dictionaryView(voiceStoneDictionary, activeDictionaryRoom(state), nosAddonLink.current(pid)?.stoneDictionary);
}

export async function saveSpeechDictionary({ state }: SpeechDictionaryContext, value: unknown) {
	const access = dictionaryAccess(activeDictionaryRoom(state));
	if (!access.editable) throw new Error('部屋の辞書を編集できるのはホストだけです。');
	return { ...(await voiceStoneDictionary.save(value)), ...access, ready: true, error: '' };
}

export function registerLocalSpeechIpc(trusted: (id: number) => boolean, context: () => SpeechDictionaryContext): void {
	ipcMain.handle('VOICE_STONE_LOCAL_STATUS', (e) => (trusted(e.sender.id) ? localSpeechStatus(true) : null));
	ipcMain.handle('VOICE_STONE_LOCAL_SET', (e, enabled: unknown) => trusted(e.sender.id) && setLocalSpeech(enabled));
	ipcMain.handle('VOICE_STONE_DICTIONARY_GET', (e) => {
		if (!trusted(e.sender.id)) throw new Error('設定画面から操作してください。');
		return getSpeechDictionary(context());
	});
	ipcMain.handle('VOICE_STONE_DICTIONARY_SET', (e, value: unknown) => {
		if (!trusted(e.sender.id)) throw new Error('設定画面から操作してください。');
		return saveSpeechDictionary(context(), value);
	});
}
