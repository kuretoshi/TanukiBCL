import { callable } from '@decky/api';
import { ButtonItem, PanelSectionRow } from '@decky/ui';
import { useEffect, useState } from 'react';

type Version = { version: string; revision: number };
type Update = {
	app: Version | null;
	plugin: Version;
	appFound: boolean;
	appRunning: boolean;
	release: Version | null;
	phase: 'idle' | 'checking' | 'downloading' | 'installing' | 'installed' | 'error';
	progress?: number;
	error?: string;
};

// This is the Decky Loader installer used by its plugin store.
declare const DeckyBackend: {
	call(
		method: 'utilities/install_plugin',
		url: string,
		name: string,
		version: string,
		hash: string,
		type: 2
	): Promise<void>;
};

const getStatus = callable<[], Update>('get_update_status');
const checkForUpdates = callable<[], Update>('check_for_updates');
const updateApp = callable<[], Update>('update_app');
const preparePlugin = callable<[], { url: string; version: string; sha256: string } | null>('prepare_plugin_update');

function newer(candidate: Version, installed: Version | null) {
	if (!installed) return true;
	const current = [...installed.version.split('.').map(Number), installed.revision];
	const next = [...candidate.version.split('.').map(Number), candidate.revision];
	const difference = next.findIndex((value, index) => value !== current[index]);
	return difference !== -1 && next[difference] > current[difference];
}

function label(build: Version | null) {
	return build ? `${build.version}（改訂 ${build.revision}）` : '旧形式';
}

export default function AppUpdate({ visible }: { visible: boolean }) {
	const [state, setState] = useState<Update>();
	const [error, setError] = useState('');
	const [pending, setPending] = useState(false);

	useEffect(() => {
		if (!visible) return;
		let disposed = false;
		let timer: ReturnType<typeof setTimeout>;
		async function poll() {
			const result = await getStatus().catch(() => null);
			if (disposed) return;
			if (result) setState(result);
			else setError('アップデートの状態を取得できませんでした。');
			timer = setTimeout(poll, 650);
		}
		void poll();
		return () => {
			disposed = true;
			clearTimeout(timer);
		};
	}, [visible]);

	async function act(action: () => Promise<Update | void>) {
		if (pending) return;
		setPending(true);
		setError('');
		try {
			const result = await action();
			if (result) setState(result);
		} catch {
			setError('アップデートの操作を完了できませんでした。');
		} finally {
			setPending(false);
		}
	}

	async function updatePlugin() {
		const asset = await preparePlugin();
		if (!asset) throw new Error('Could not prepare the plugin update');
		await DeckyBackend.call('utilities/install_plugin', asset.url, 'タヌキのベタクル', asset.version, asset.sha256, 2);
	}

	const release = state?.release;
	const appUpdate = !!(state && release && state.appFound && newer(release, state.app));
	const pluginUpdate = !!(state && release && newer(release, state.plugin));
	const busy = pending || state?.phase === 'checking' || state?.phase === 'downloading' || state?.phase === 'installing';
	const status =
		error ||
		state?.error ||
		(state?.phase === 'checking' ? 'アップデートを確認中…'
			: state?.phase === 'downloading' ? `本体をダウンロード中… ${state.progress ?? 0}%`
			: state?.phase === 'installing' ? '本体をインストール中…'
			: state?.phase === 'installed' ? '本体を更新しました。'
			: release && (appUpdate || pluginUpdate) ? `公開版 ${label(release)} を利用できます。`
			: release && state.appFound ? 'アップデートはありません。'
			: '');

	return (
		<>
			{state && (
				<PanelSectionRow>
					<div>
						<div>本体 {state.appFound ? label(state.app) : 'インストール先の登録が必要'}</div>
						<div>Decky {label(state.plugin)}</div>
						{!state.appFound && <div>本体を一度起動して、終了すると更新できるようになります。</div>}
					</div>
				</PanelSectionRow>
			)}
			<PanelSectionRow>
				<ButtonItem layout="below" disabled={busy} onClick={() => void act(checkForUpdates)}>
					アップデートを確認
				</ButtonItem>
			</PanelSectionRow>
			{status && <PanelSectionRow><div aria-live="polite">{status}</div></PanelSectionRow>}
			{appUpdate && (
				<PanelSectionRow>
					<ButtonItem layout="below" disabled={busy || state.appRunning} onClick={() => void act(updateApp)}>
						本体をアップデート
					</ButtonItem>
					{state.appRunning && <div>Among Us とベタクルを終了すると更新できます。</div>}
				</PanelSectionRow>
			)}
			{pluginUpdate && (
				<PanelSectionRow>
					<ButtonItem layout="below" disabled={busy} onClick={() => void act(updatePlugin)}>
						Deckyプラグインをアップデート
					</ButtonItem>
				</PanelSectionRow>
			)}
		</>
	);
}
