import { BrowserWindow } from 'electron';

export function createSpeechDictionaryWindow(
	preload: string,
	load: (window: BrowserWindow, view: string) => void,
	closed: () => void
): BrowserWindow {
	const window = new BrowserWindow({
		title: '音声認識の登録辞書',
		width: 640,
		height: 760,
		minWidth: 480,
		minHeight: 520,
		backgroundColor: '#25232a',
		show: false,
		autoHideMenuBar: true,
		webPreferences: { preload, contextIsolation: true, nodeIntegration: false, sandbox: false },
	});
	window.once('ready-to-show', () => window.show());
	window.on('closed', closed);
	load(window, 'speech-dictionary');
	return window;
}
