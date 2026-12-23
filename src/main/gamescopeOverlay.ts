import { execFile, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { BrowserWindow } from 'electron';
import { IpcOverlayMessages } from '../common/ipc-messages';
import { isSteamDeckControlsWindow } from './steamDeckControls';

export function watchGamescopeOverlay(window: BrowserWindow): void {
	const xid = window.getNativeWindowHandle().readUInt32LE(0).toString();
	const property = 'GAMESCOPE_EXTERNAL_OVERLAY';
	execFile('xprop', ['-id', xid, '-f', property, '32c', '-set', property, '1'], { timeout: 3000 }, (error) => {
		if (window.isDestroyed()) return;
		if (error) {
			console.warn('Could not register the Gamescope overlay:', error.message);
			return;
		}

		const watcher = spawn(
			'stdbuf',
			['-oL', 'xprop', '-root', '-spy', 'GAMESCOPE_FOCUSED_APP', 'GAMESCOPE_FOCUSED_WINDOW'],
			{ stdio: ['ignore', 'pipe', 'ignore'] }
		);
		const lines = createInterface({ input: watcher.stdout });
		let focusedApp = '';
		let focusedWindow = '';
		let showAvatars = true;
		lines.on('line', (line) => {
			if (window.isDestroyed()) return;
			if (line.startsWith('GAMESCOPE_FOCUSED_APP')) focusedApp = line.split('=')[1]?.trim() ?? '';
			if (line.startsWith('GAMESCOPE_FOCUSED_WINDOW')) focusedWindow = line.split('=')[1]?.trim() ?? '';
			if (focusedApp !== '945360') {
				window.hide();
				return;
			}
			const inGame = !isSteamDeckControlsWindow(focusedWindow);
			if (showAvatars !== inGame) {
				showAvatars = inGame;
				window.webContents.send(IpcOverlayMessages.STEAM_DECK_OVERLAY_VISIBLE, inGame);
			}
			window.showInactive();
		});
		watcher.once('error', (error) => console.warn('Could not watch Gamescope focus:', error.message));
		watcher.once('close', () => {
			if (!window.isDestroyed()) window.hide();
		});
		window.once('closed', () => {
			lines.close();
			watcher.kill();
		});
	});
}
