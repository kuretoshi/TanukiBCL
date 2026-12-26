import { session, WebContentsView, type WebContents } from 'electron';
import { IpcMessages, IpcRendererMessages } from '../common/ipc-messages';
import type { ISettings } from '../common/ISettings';
import { activeStreamKitUrl, discordAvatarUrl, isDiscordId, type StreamKitSnapshot } from '../common/StreamKit';

let widgetSession: Electron.Session | undefined;

function getWidgetSession() {
	if (widgetSession) return widgetSession;
	const partition = session.fromPartition('streamkit-voice');
	// The official widget talks to the local Discord client. It needs no camera, mic or desktop access.
	const allow = (permission: string, origin: string) =>
		['loopback-network', 'local-network-access'].includes(permission) &&
		URL.canParse(origin) &&
		new URL(origin).origin === 'https://streamkit.discord.com';
	partition.setPermissionCheckHandler((_, permission, origin) => allow(permission, origin));
	partition.setPermissionRequestHandler((_, permission, respond, details) =>
		respond(details.isMainFrame && allow(permission, details.requestingUrl))
	);
	partition.on('will-download', (event) => event.preventDefault());
	widgetSession = partition;
	return partition;
}

// Never attach remote content to the game window or give it the application's preload.
function createWidget(): WebContentsView {
	const view = new WebContentsView({
		webPreferences: {
			session: getWidgetSession(),
			sandbox: true,
			contextIsolation: true,
			nodeIntegration: false,
			disableDialogs: true,
		},
	});
	view.webContents.setAudioMuted(true);
	view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
	view.webContents.on('will-navigate', (event) => event.preventDefault());
	view.webContents.on('will-redirect', (event) => event.preventDefault());
	return view;
}

async function readAvatars(contents: WebContents, ids: string[]): Promise<StreamKitSnapshot['avatars'] | null> {
	// Read only the configured users' image elements, independently of Discord mute and speaking classes.
	const images: (string | null)[] | null = await contents.executeJavaScriptInIsolatedWorld(1001, [
		{
			code: `document.querySelector('.voice_states [data-userid]') ?
			${JSON.stringify(ids)}.map(id => document.querySelector('[data-userid="' + id + '"] img.voice_avatar')?.src ?? null)
			: null`,
		},
	]);
	if (!images) return null;
	const avatars: Record<string, string> = {};
	ids.forEach((id, index) => {
		const src = discordAvatarUrl(id, images[index]);
		if (src) avatars[id] = src;
	});
	return avatars;
}

// The settings preview and overlay share one widget, even when both windows are open.
export class StreamKitSource {
	private subscribers = new Map<WebContents, string[]>();
	private view?: WebContentsView;
	private timer?: ReturnType<typeof setTimeout>;
	private url = '';
	private lastSnapshot = '';

	constructor(private readonly getSettings: () => ISettings) {}

	attach(target: WebContents): void {
		const unsubscribe = () => {
			this.subscribers.delete(target);
			if (!this.subscribers.size) this.stop();
		};
		target.once('destroyed', unsubscribe);
		target.on('did-start-loading', unsubscribe);
		target.on('render-process-gone', unsubscribe);
		target.ipc.on(IpcMessages.WATCH_STREAMKIT, (event, source: unknown, requested: unknown) => {
			if (event.senderFrame !== target.mainFrame) return;
			if (!source || !Array.isArray(requested)) return unsubscribe();
			const settings = this.getSettings();
			const url = activeStreamKitUrl(settings);
			// A delayed settings/overlay update must not reopen the previous channel.
			if (!url || source !== url) return unsubscribe();
			const registered = new Set(Object.values(settings.discordUserIds));
			const ids = requested
				.slice(0, 100)
				.filter(isDiscordId)
				.filter((id) => registered.has(id));
			if (!ids.length) return unsubscribe();
			if (this.url !== url) {
				this.stop();
				this.subscribers.clear();
				this.url = url;
			}
			this.subscribers.set(target, ids);
			this.lastSnapshot = '';
			if (!this.view && !this.timer) void this.refresh();
		});
	}

	private stop(): void {
		clearTimeout(this.timer);
		this.timer = undefined;
		const contents = this.view?.webContents;
		this.view = undefined;
		this.url = '';
		this.lastSnapshot = '';
		if (contents && !contents.isDestroyed()) contents.close();
	}

	private publish(status: StreamKitSnapshot['status'], avatars: Record<string, string> = {}): void {
		const snapshot: StreamKitSnapshot = { url: this.url, status, avatars };
		const signature = JSON.stringify(snapshot);
		if (signature === this.lastSnapshot) return;
		this.lastSnapshot = signature;
		for (const target of this.subscribers.keys()) {
			if (!target.isDestroyed()) target.send(IpcRendererMessages.STREAMKIT_AVATARS, snapshot);
		}
	}

	private async refresh(): Promise<void> {
		let view = this.view;
		try {
			if (!view) {
				view = this.view = createWidget();
				await view.webContents.loadURL(this.url + '?limit_speaking=false&hide_names=true');
				if (this.view !== view) return;
			}
			const ids = [...new Set([...this.subscribers.values()].flat())];
			const avatars = await readAvatars(view.webContents, ids);
			if (this.view !== view) return;
			this.publish(avatars ? 'ready' : 'waiting', avatars ?? {});
			this.timer = setTimeout(() => void this.refresh(), 2000);
		} catch {
			if (this.view !== view) return;
			this.publish('error');
			this.view = undefined;
			if (view && !view.webContents.isDestroyed()) view.webContents.close();
			this.timer = setTimeout(() => void this.refresh(), 15000);
		}
	}
}
