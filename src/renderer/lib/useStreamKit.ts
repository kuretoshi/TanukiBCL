import { useEffect, useState } from 'react';
import type { Player } from '../../common/AmongUsState';
import type { ISettings } from '../../common/ISettings';
import { IpcMessages, IpcRendererMessages } from '../../common/ipc-messages';
import { activeStreamKitUrl, discordPlayerKey, isDiscordId, type StreamKitSnapshot } from '../../common/StreamKit';
import { ipcRenderer, platform } from './electron-bridge';

export function useStreamKit(settings: ISettings, players: Player[] | null) {
	const [snapshot, setSnapshot] = useState<StreamKitSnapshot>();
	const url = platform !== 'win32' ? '' : activeStreamKitUrl(settings);
	const ids = url
		? (players ?? [])
				.filter((player) => !player.isDummy && !player.disconnected)
				.map((player) => settings.discordUserIds?.[discordPlayerKey(player)])
				.filter(isDiscordId)
				.sort()
				.join(',')
		: '';

	useEffect(() => {
		if (!url || !ids) return;
		const receive = (_: unknown, next: StreamKitSnapshot) => {
			if (next.url === url) setSnapshot(next);
		};
		ipcRenderer.on(IpcRendererMessages.STREAMKIT_AVATARS, receive);
		ipcRenderer.send(IpcMessages.WATCH_STREAMKIT, url, ids.split(','));
		return () => ipcRenderer.off(IpcRendererMessages.STREAMKIT_AVATARS, receive);
	}, [url, ids]);

	// Keep the same connection while players join and leave the lobby.
	const active = !!url && !!ids;
	useEffect(() => {
		setSnapshot(undefined);
		if (!active) return;
		return () => ipcRenderer.send(IpcMessages.WATCH_STREAMKIT, '', []);
	}, [active, url]);

	return active && snapshot?.url === url ? snapshot : undefined;
}
