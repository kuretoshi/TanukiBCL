import { ButtonItem, DropdownItem, PanelSectionRow, SliderField, TextField, ToggleField } from '@decky/ui';
import { useState } from 'react';
import { lobbyLanguages } from '../../src/common/lobbyLanguages';
import type { LobbyEdit, LobbyInput, SteamDeckLobby } from '../../src/common/steamDeckLobby';

type Save = (key: string, value: LobbyInput) => Promise<boolean>;

const languageNames = new Intl.DisplayNames(['ja'], { type: 'language' });
const languages = lobbyLanguages.map((data) => ({
	data,
	label: languageNames.of(data.replace('_', '-')) ?? data,
}));
const swallowModes = [
	{ data: 'mute', label: '消音' },
	{ data: 'quiet', label: '小声' },
	{ data: 'normal', label: '通常' },
];
const warnings: Partial<Record<LobbyEdit['key'], string>> = {
	publicLobby_on: '他のベタクル利用者にこのロビーが公開されます。',
	deadOnly: '生存者の通話が無効になります。',
	meetingGhostOnly: '生存者は会議とロビーでのみ通話できます。',
	impostorRadioOnlyMode: '会議とロビー以外ではインポスターのラジオだけが使えます。一部の設定が固定されます。',
};

function TitleField({ title, save }: { title: string; save: Save }) {
	const [draft, setDraft] = useState<string>();
	return (
		<>
			<PanelSectionRow>
				<TextField
					label="公開ロビーのタイトル"
					value={draft ?? title}
					bShowClearAction
					onChange={(event) => setDraft(event.target.value.slice(0, 128))}
				/>
			</PanelSectionRow>
			{draft !== undefined && draft !== title && (
				<PanelSectionRow>
					<ButtonItem
						layout="below"
						onClick={async () => {
							if (await save('publicLobby_title', draft)) setDraft(undefined);
						}}
					>
						タイトルを保存
					</ButtonItem>
				</PanelSectionRow>
			)}
		</>
	);
}

function Field({ label, field, save }: { label: string; field: LobbyEdit; save: Save }) {
	const [confirm, setConfirm] = useState(false);
	const { key, value, locked } = field;
	const warning = warnings[key];
	if (key === 'publicLobby_title') return <TitleField title={String(value)} save={save} />;
	if (confirm && warning && !value && !locked) {
		return (
			<>
				<PanelSectionRow>
					<div role="alert">{warning}</div>
				</PanelSectionRow>
				<PanelSectionRow>
					<ButtonItem layout="below" onClick={() => setConfirm(false)}>
						キャンセル
					</ButtonItem>
				</PanelSectionRow>
				<PanelSectionRow>
					<ButtonItem
						layout="below"
						onClick={() => {
							setConfirm(false);
							void save(key, true);
						}}
					>
						{key === 'publicLobby_on' ? 'ロビーを公開する' : label + 'を有効にする'}
					</ButtonItem>
				</PanelSectionRow>
			</>
		);
	}
	return (
		<PanelSectionRow>
			{typeof value === 'boolean' ? (
				<ToggleField
					label={label}
					checked={value}
					disabled={locked}
					onChange={(checked) => {
						if (checked && warning) setConfirm(true);
						else void save(key, checked);
					}}
				/>
			) : typeof value === 'number' ? (
				<SliderField
					label={label + '　' + value}
					layout="below"
					min={10}
					max={100}
					step={1}
					minimumDpadGranularity={1}
					value={Math.round(value * 10)}
					disabled={locked}
					showValue={false}
					onChange={(position) => void save(key, Math.round(position) / 10)}
				/>
			) : (
				<DropdownItem
					label={label}
					rgOptions={key === 'publicLobby_language' ? languages : swallowModes}
					selectedOption={value}
					onChange={(option) => void save(key, option.data)}
				/>
			)}
		</PanelSectionRow>
	);
}

export default function LobbyEditor({ lobby, save }: { lobby: SteamDeckLobby; save: Save }) {
	const [open, setOpen] = useState(lobby.groups[0]?.title);
	const [error, setError] = useState('');
	const submit: Save = async (key, value) => {
		const ok = await save(key, value);
		setError(ok ? '' : '変更を保存できませんでした。ロビーの状態を確認してください。');
		return ok;
	};
	return (
		<>
			<PanelSectionRow>
				<div aria-live="polite">
					<strong>ホスト（自分）</strong>
					<div>変更は自分の設定に保存され、参加者に反映されます。</div>
					{lobby.groups.some((group) => group.rows.some((row) => row.edit?.locked)) && (
						<div>ラジオ専用モード中は一部の設定が固定されます。</div>
					)}
					{error && <div role="alert">{error}</div>}
				</div>
			</PanelSectionRow>
			{lobby.groups.map(({ title, rows }) => (
				<Section key={title} title={title} open={open === title} onClick={() => setOpen(open === title ? '' : title)}>
					{rows.map(({ label, edit }) => edit && <Field key={edit.key} label={label} field={edit} save={submit} />)}
					{title === 'TOH4E' && (
						<>
							<PanelSectionRow>幽霊の声が聞こえる役職</PanelSectionRow>
							{!lobby.roleGroups?.some((group) => group.roles.length) && (
								<PanelSectionRow>対象の役職一覧を受信待ちです。</PanelSectionRow>
							)}
							{lobby.roleGroups?.map(
								({ label, roles }) =>
									roles.length > 0 && (
										<div key={label}>
											<PanelSectionRow>{label}</PanelSectionRow>
											{roles.map((role) => (
												<PanelSectionRow key={role.key}>
													<ToggleField
														label={role.label}
														checked={role.checked}
														onChange={(on) => void submit('role:' + role.key, on)}
													/>
												</PanelSectionRow>
											))}
										</div>
									)
							)}
						</>
					)}
				</Section>
			))}
		</>
	);
}

function Section({
	title,
	open,
	onClick,
	children,
}: {
	title: string;
	open: boolean;
	onClick: () => void;
	children: React.ReactNode;
}) {
	return (
		<>
			<PanelSectionRow>
				<ButtonItem layout="below" onClick={onClick}>
					{open ? '▾ ' : '▸ '}
					{title}
				</ButtonItem>
			</PanelSectionRow>
			{open && children}
		</>
	);
}
