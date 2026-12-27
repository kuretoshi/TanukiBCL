import { callable, definePlugin, useQuickAccessVisible } from '@decky/api';
import {
	ButtonItem,
	DialogButton,
	DropdownItem,
	Focusable,
	GamepadButton,
	PanelSection,
	PanelSectionRow,
	SliderField,
	TextField,
	ToggleField,
} from '@decky/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { LobbyInput, SteamDeckLobby } from '../../src/common/steamDeckLobby';
import { defaultVoiceServerUrl, normalizeVoiceServerUrl } from '../../src/common/voiceServerUrl';
import AppUpdate from './AppUpdate';
import LobbyEditor from './LobbyEditor';
import LobbySettings from './LobbySettings';
import SpeechDictionary from './SpeechDictionary';

const positions = [
	{ data: 'left', label: '左' },
	{ data: 'right', label: '右' },
	{ data: 'top', label: '上' },
	{ data: 'bottom_left', label: '左下' },
	{ data: 'left1', label: '左（小）' },
	{ data: 'right1', label: '右（小）' },
	{ data: 'hidden', label: '非表示' },
];

type PlayerVolume = { id: number; clientId: number; name: string; volume: number; muted: boolean };

type State = {
	ready: boolean;
	muted: boolean;
	deafened: boolean;
	speakerMuted?: boolean;
	lobby?: SteamDeckLobby;
	connected: boolean;
	radioAvailable?: boolean;
	masterVolume: number;
	overlayPosition: string;
	compactOverlay: boolean;
	voiceEffectStrength?: number;
	snrPushReverbStrength?: number;
	lobbyVoiceEffect?: { enabled: boolean; editable: boolean };
	serverURL?: string;
	serverURLs?: string[];
	players?: PlayerVolume[];
	speechDictionary?: boolean;
	sharedSpeech?: { available: boolean; enabled: boolean; modelAvailable: boolean; error: string };
};

type Control =
	| [action: 'state' | 'refresh' | 'mute']
	| [action: 'volume' | 'voice-effect-strength' | 'snr-reverb-strength', value: number]
	| [action: 'lobby-set', edit: [session: string, key: string, value: LobbyInput]]
	| [action: 'player-volume', id: number, volume: number]
	| [action: 'player-mute', id: number, muted: boolean]
	| [action: 'position' | 'server', value: string]
	| [action: 'compact' | 'lobby-voice-effect' | 'shared-speech' | 'impostor-radio' | 'speaker-mute', value: boolean];

const controls = callable<Control, { ok: boolean; state?: State } | null>('controls');

function Content() {
	const [state, setState] = useState<State | null>();
	const [settingsOpen, setSettingsOpen] = useState(false);
	const [lobbyOpen, setLobbyOpen] = useState(false);
	const [lobbyFresh, setLobbyFresh] = useState(false);
	const [updateOpen, setUpdateOpen] = useState(false);
	const [playersOpen, setPlayersOpen] = useState(false);
	const [effectsOpen, setEffectsOpen] = useState(false);
	const [dictionaryOpen, setDictionaryOpen] = useState(false);
	const [positionsOpen, setPositionsOpen] = useState(false);
	const [actionError, setActionError] = useState('');
	const [customServer, setCustomServer] = useState('');
	const [savingServer, setSavingServer] = useState(false);
	const [radioHeld, setRadioHeld] = useState(false);
	const visible = useQuickAccessVisible();
	const revision = useRef(0);
	const settledRevision = useRef(0);
	const pendingAction = useRef(Promise.resolve<unknown>(undefined));

	useEffect(() => {
		if (!visible) {
			// Wait for a fresh response before showing a code from a previous quick access session.
			setLobbyFresh(false);
			return;
		}
		let disposed = false;
		let timer: ReturnType<typeof setTimeout>;
		async function poll() {
			const lastRevision = revision.current;
			const response = await controls('state').catch(() => null);
			if (disposed) return;
			if (lastRevision === revision.current && lastRevision === settledRevision.current) {
				setState(response?.state ?? null);
				setLobbyFresh(true);
			}
			timer = setTimeout(poll, 650);
		}
		void poll();
		return () => {
			disposed = true;
			clearTimeout(timer);
		};
	}, [visible]);

	const act = useCallback(async (...command: Control): Promise<boolean> => {
		const request = ++revision.current;
		setActionError('');
		const next = pendingAction.current.then(() => controls(...command)).catch(() => null);
		pendingAction.current = next;
		const result = await next;
		settledRevision.current = request;
		if (request === revision.current) {
			if (result?.state) setState(result.state);
			if (!result?.ok) setActionError('操作できませんでした');
		}
		return !!result?.ok;
	}, []);

	useEffect(() => {
		if (!visible) setRadioHeld(false);
		if (!visible || !radioHeld) return;

		let stopped = false;
		let timeout: ReturnType<typeof setTimeout>;
		async function renew() {
			const accepted = await act('impostor-radio', true);
			if (stopped) return;
			if (accepted) timeout = setTimeout(renew, 350);
			else setRadioHeld(false);
		}
		void renew();
		return () => {
			stopped = true;
			clearTimeout(timeout);
			void act('impostor-radio', false);
		};
	}, [act, visible, radioHeld]);

	const customServerUrl = normalizeVoiceServerUrl(customServer);
	async function saveCustomServer() {
		if (!customServerUrl || savingServer) return;
		setSavingServer(true);
		try {
			if (await act('server', customServerUrl)) setCustomServer('');
		} finally {
			setSavingServer(false);
		}
	}

	const muted = state?.muted || state?.deafened;
	const lobby = visible && lobbyFresh ? state?.lobby : undefined;
	const editSession = lobby?.editSession;
	const status =
		state === undefined
			? 'ベタクルに接続中'
			: !state
				? 'Among Us を起動すると操作できます'
				: !state.ready
					? '音声の準備中'
					: state.connected
						? 'ボイスサーバーに接続済み'
						: 'ボイスサーバー未接続';

	return (
		<PanelSection>
			<PanelSectionRow>
				<div aria-live="polite">{actionError || status}</div>
			</PanelSectionRow>
			{state && state.speakerMuted === undefined && (
				<PanelSectionRow>ロビー情報とスピーカーミュートを使うには、ベタクル本体も更新してください。</PanelSectionRow>
			)}
			{lobby && (
				<PanelSectionRow>
					<div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%' }}>
						<span>ロビーコード</span>
						{lobby.code ? (
							<strong style={{ fontSize: 20, letterSpacing: '0.12em' }}>{lobby.code}</strong>
						) : (
							<span>{lobby.inLobby ? '非表示' : '未参加'}</span>
						)}
					</div>
				</PanelSectionRow>
			)}
			<PanelSectionRow>
				<ButtonItem layout="below" disabled={!state?.ready} onClick={() => void act('refresh')}>
					更新
				</ButtonItem>
			</PanelSectionRow>
			<PanelSectionRow>
				<ButtonItem layout="below" disabled={!state?.ready} onClick={() => void act('mute')}>
					{state?.deafened ? '通話ミュート解除' : muted ? 'マイクミュート解除' : 'マイクミュート'}
				</ButtonItem>
			</PanelSectionRow>
			{state?.speakerMuted !== undefined && (
				<PanelSectionRow>
					<ButtonItem
						layout="below"
						disabled={!state.ready || state.deafened}
						onClick={() => void act('speaker-mute', !state.speakerMuted)}
					>
						{state.deafened ? '通話ミュート中' : state.speakerMuted ? 'スピーカーミュート解除' : 'スピーカーミュート'}
					</ButtonItem>
				</PanelSectionRow>
			)}
			{(state?.radioAvailable || radioHeld) && (
				<PanelSectionRow>
					<div onPointerLeave={() => setRadioHeld(false)}>
						<DialogButton
							onOKActionDescription="押して話す"
							onButtonDown={(event) => {
								if (event.detail.button === GamepadButton.OK) setRadioHeld(true);
							}}
							onButtonUp={(event) => {
								if (event.detail.button === GamepadButton.OK) setRadioHeld(false);
							}}
							onGamepadBlur={() => setRadioHeld(false)}
							onPointerDown={(event) => {
								if (event.button === 0) setRadioHeld(true);
							}}
							onPointerUp={() => setRadioHeld(false)}
							onPointerCancel={() => setRadioHeld(false)}
						>
							{radioHeld ? 'インポスターラジオ送信中' : 'インポスターラジオ（長押し）'}
						</DialogButton>
					</div>
				</PanelSectionRow>
			)}
			{lobby && (
				<PanelSectionRow>
					<ButtonItem layout="below" onClick={() => setLobbyOpen((open) => !open)}>
						{lobbyOpen ? 'ロビー設定を閉じる' : editSession ? 'ロビー設定を編集' : 'ロビー設定'}
					</ButtonItem>
				</PanelSectionRow>
			)}
			{lobbyOpen &&
				lobby &&
				(editSession ? (
					<LobbyEditor
						key={editSession}
						lobby={lobby}
						save={(key, value) => act('lobby-set', [editSession, key, value])}
					/>
				) : (
					<LobbySettings lobby={lobby} />
				))}
			<PanelSectionRow>
				<ButtonItem layout="below" disabled={!state?.players} onClick={() => setPlayersOpen((open) => !open)}>
					{playersOpen ? 'プレイヤー別音量を閉じる' : 'プレイヤー別音量'}
				</ButtonItem>
			</PanelSectionRow>
			{playersOpen && state?.players?.length === 0 && (
				<PanelSectionRow>同じロビーのプレイヤーがここに表示されます。</PanelSectionRow>
			)}
			{playersOpen &&
				state?.players?.map((player) => (
					<PanelSectionRow key={player.clientId}>
						<div role="group" aria-label={player.name}>
							<SliderField
								label={<span style={{ overflowWrap: 'anywhere' }}>{player.name}</span>}
								layout="below"
								value={player.volume}
								valueSuffix="%"
								min={0}
								max={200}
								step={1}
								minimumDpadGranularity={5}
								showValue
								disabled={player.muted}
								onChange={(volume) => void act('player-volume', player.id, Math.round(volume))}
							/>
							<ToggleField
								label="プレイヤーをミュート"
								checked={player.muted}
								onChange={(muted) => void act('player-mute', player.id, muted)}
							/>
						</div>
					</PanelSectionRow>
				))}
			<PanelSectionRow>
				<ButtonItem layout="below" onClick={() => setSettingsOpen((open) => !open)}>
					{settingsOpen ? '設定を閉じる' : '設定'}
				</ButtonItem>
			</PanelSectionRow>
			{settingsOpen && (
				<PanelSectionRow>
					<ButtonItem layout="below" onClick={() => setUpdateOpen((open) => !open)}>
						{updateOpen ? 'アプリのアップデートを閉じる' : 'アプリのアップデート'}
					</ButtonItem>
				</PanelSectionRow>
			)}
			{settingsOpen && updateOpen && <AppUpdate visible={visible} />}
			{settingsOpen && state && (
				<>
					<PanelSectionRow>
						<SliderField
							label="再生音量"
							value={state.masterVolume}
							valueSuffix="%"
							min={0}
							max={200}
							step={1}
							showValue
							onChange={(volume) => void act('volume', Math.round(volume))}
						/>
					</PanelSectionRow>
					{state.voiceEffectStrength !== undefined && (
						<PanelSectionRow>
							<ButtonItem layout="below" onClick={() => setEffectsOpen((open) => !open)}>
								{effectsOpen ? 'ボイスエフェクト設定を閉じる' : 'ボイスエフェクト設定'}
							</ButtonItem>
						</PanelSectionRow>
					)}
					{effectsOpen && state.voiceEffectStrength !== undefined && (
						<>
							<PanelSectionRow>
								<SliderField
									label="ボイスエフェクトの強さ"
									layout="below"
									value={state.voiceEffectStrength}
									valueSuffix="%"
									min={0}
									max={100}
									step={1}
									minimumDpadGranularity={5}
									showValue
									onChange={(strength) => void act('voice-effect-strength', Math.round(strength))}
								/>
							</PanelSectionRow>
							<PanelSectionRow>
								<SliderField
									label="SNRの突き落とし時の残響の強さ"
									layout="below"
									value={state.snrPushReverbStrength ?? 100}
									valueSuffix="%"
									min={0}
									max={100}
									step={1}
									minimumDpadGranularity={5}
									showValue
									onChange={(strength) => void act('snr-reverb-strength', Math.round(strength))}
								/>
							</PanelSectionRow>
							{state.lobbyVoiceEffect && (
								<PanelSectionRow>
									<ToggleField
										label="ロビーのボイスエフェクトを有効化"
										layout="below"
										checked={state.lobbyVoiceEffect.enabled}
										disabled={!state.lobbyVoiceEffect.editable}
										onChange={(enabled) => void act('lobby-voice-effect', enabled)}
									/>
								</PanelSectionRow>
							)}
						</>
					)}
					{state.sharedSpeech && (
						<PanelSectionRow>
							<ToggleField
								label="共有モデルで認識する"
								description={
									state.sharedSpeech.error ||
									(state.sharedSpeech.available
										? state.sharedSpeech.enabled
											? 'SenseVoice（日本語）を使用'
											: '軽量モデル（Vosk）を使用'
										: state.sharedSpeech.modelAvailable
											? '共有モデルの実行環境を利用できません'
											: '共有モデル未導入。対応ホストに任せ、引き受けがない場合はこの端末でVoskを使います。')
								}
								layout="below"
								checked={state.sharedSpeech.enabled}
								disabled={!state.sharedSpeech.available}
								onChange={(enabled) => void act('shared-speech', enabled)}
							/>
						</PanelSectionRow>
					)}
					{state.speechDictionary && (
						<PanelSectionRow>
							<ButtonItem layout="below" onClick={() => setDictionaryOpen((open) => !open)}>
								{dictionaryOpen ? '音声認識の辞書を閉じる' : '音声認識の辞書'}
							</ButtonItem>
						</PanelSectionRow>
					)}
					{state.speechDictionary && dictionaryOpen && <SpeechDictionary />}
					<PanelSectionRow>
						<ButtonItem layout="below" onClick={() => setPositionsOpen((open) => !open)}>
							通話表示の位置（{positions.find(({ data }) => data === state.overlayPosition)?.label ?? '選択'}）
						</ButtonItem>
					</PanelSectionRow>
					{positionsOpen && (
						<PanelSectionRow>
							<Focusable
								role="group"
								aria-label="通話表示の位置"
								style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8 }}
							>
								{positions.map(({ data, label }) => (
									<DialogButton
										key={data}
										style={{ margin: 0, minWidth: 0, padding: '8px' }}
										onClick={() => void act('position', data)}
									>
										{label}
										{state.overlayPosition === data && <span aria-label="選択中"> ✓</span>}
									</DialogButton>
								))}
							</Focusable>
						</PanelSectionRow>
					)}
					<PanelSectionRow>
						<ToggleField
							label="話しているときだけ表示"
							checked={state.compactOverlay}
							onChange={(compact) => void act('compact', compact)}
						/>
					</PanelSectionRow>
				</>
			)}
			{settingsOpen && state?.serverURLs && (
				<>
					<PanelSectionRow>
						<DropdownItem
							label="ボイスサーバー"
							rgOptions={state.serverURLs.map((url) => ({
								data: url,
								label: url === defaultVoiceServerUrl ? '既定のサーバー' : url,
							}))}
							selectedOption={state.serverURL}
							disabled={savingServer}
							onChange={(option) => void act('server', option.data)}
						/>
					</PanelSectionRow>
					<PanelSectionRow>
						<TextField
							label="カスタムサーバーURL"
							placeholder="https://voice.example.com"
							value={customServer}
							disabled={savingServer}
							bShowClearAction
							spellCheck={false}
							onChange={(event) => setCustomServer(event.target.value)}
						/>
					</PanelSectionRow>
					{customServer.trim() && !customServerUrl && (
						<PanelSectionRow>
							<div role="status">http:// または https:// で始まるサーバーのURLを入力してください。</div>
						</PanelSectionRow>
					)}
					<PanelSectionRow>
						<ButtonItem
							layout="below"
							disabled={!customServerUrl || savingServer}
							onClick={() => void saveCustomServer()}
						>
							保存して接続
						</ButtonItem>
					</PanelSectionRow>
				</>
			)}
		</PanelSection>
	);
}

export default definePlugin(() => ({
	name: 'タヌキのベタクル',
	titleView: <span>タヌキのベタクル</span>,
	content: <Content />,
	icon: <span aria-hidden="true">🎙</span>,
}));
