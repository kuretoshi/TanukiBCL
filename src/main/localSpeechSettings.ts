import { ipcMain } from 'electron';
import type { AmongUsState } from '../common/AmongUsState';
import { localSpeechStatus, setLocalSpeech } from './localStoneSpeech';
import { voiceStoneDictionary } from './voiceStoneDictionary';
import { dictionaryAccess, dictionaryView } from './voiceStoneDictionaryAccess';
import { nosAddonLink } from './nosAddonLink';
export function registerLocalSpeechIpc(
	trusted: (id: number) => boolean,
	context: () => { pid: number; state?: AmongUsState }
): void {
	ipcMain.handle('VOICE_STONE_LOCAL_STATUS', (e) => (trusted(e.sender.id) ? localSpeechStatus(true) : null));
	ipcMain.handle('VOICE_STONE_LOCAL_SET', (e, enabled: unknown) => trusted(e.sender.id) && setLocalSpeech(enabled));
	ipcMain.handle('VOICE_STONE_DICTIONARY_GET', (e) => {
		if (!trusted(e.sender.id)) throw new Error('設定画面から操作してください。');
		const { pid, state } = context();
		return dictionaryView(voiceStoneDictionary, state, nosAddonLink.current(pid)?.stoneDictionary);
	});
	ipcMain.handle('VOICE_STONE_DICTIONARY_SET', async (e, value: unknown) => {
		if (!trusted(e.sender.id)) throw new Error('設定画面から操作してください。');
		const access = dictionaryAccess(context().state);
		if (!access.editable) throw new Error('部屋の辞書を編集できるのはホストだけです。');
		return { ...(await voiceStoneDictionary.save(value)), ...access, ready: true, error: '' };
	});
}
