import React from 'react';
import { Box, Button, TextField, Typography } from '@mui/material';
import { ipcRenderer } from '../../lib/electron-bridge';
import { SettingsSection } from '../SettingsControls';
import {
	parseVoiceStoneDictionary,
	type VoiceStoneDictionary,
	type VoiceStoneDictionaryEntry,
} from '../../../common/VoiceStoneDictionary';

export default function VoiceStoneDictionarySettings(): React.ReactElement {
	const [dictionary, setDictionary] = React.useState<VoiceStoneDictionary>();
	const [editable, setEditable] = React.useState(false);
	const [shared, setShared] = React.useState(false);
	const [word, setWord] = React.useState('');
	const [readings, setReadings] = React.useState('');
	const [editing, setEditing] = React.useState<string>();
	const [busy, setBusy] = React.useState(false);
	const [message, setMessage] = React.useState('');
	const [error, setError] = React.useState('');
	const load = React.useCallback(async () => {
		try {
			const value = (await ipcRenderer.invoke('VOICE_STONE_DICTIONARY_GET')) as {
				editable?: boolean;
				shared?: boolean;
				error?: string;
			};
			setDictionary(parseVoiceStoneDictionary(value));
			setEditable(value.editable === true);
			setShared(value.shared === true);
			setError(value.error ?? '');
		} catch {
			setError('登録辞書を読み込めませんでした。再確認してください。');
		}
	}, []);
	React.useEffect(() => {
		void load();
	}, [load]);
	React.useEffect(() => {
		if (editable) return;
		const timer = setInterval(() => void load(), 3000);
		return () => clearInterval(timer);
	}, [load, editable]);
	const reset = () => {
		setWord('');
		setReadings('');
		setEditing(undefined);
	};
	async function save(entries: VoiceStoneDictionaryEntry[]): Promise<void> {
		setBusy(true);
		setError('');
		setMessage('');
		try {
			const next = parseVoiceStoneDictionary({ schema: 1, entries });
			setDictionary(parseVoiceStoneDictionary(await ipcRenderer.invoke('VOICE_STONE_DICTIONARY_SET', next)));
			reset();
			setMessage('保存しました。ホストから同期された後の音声認識で使用します。');
		} catch (reason) {
			setError(reason instanceof Error ? reason.message : '登録辞書を保存できませんでした。');
		} finally {
			setBusy(false);
		}
	}
	const submit = () => {
		if (!dictionary || busy || !editable) return;
		const entry = {
			word,
			readings: readings
				.split(/\r?\n/)
				.map((v) => v.trim())
				.filter(Boolean),
		};
		const next =
			editing === undefined
				? [...dictionary.entries, entry]
				: dictionary.entries.map((old) => (old.word === editing ? entry : old));
		void save(next);
	};
	return (
		<SettingsSection title="音声認識の登録辞書">
			<Box sx={{ p: 2, display: 'flex', flexDirection: 'column', gap: 1.5 }}>
				<Typography variant="body2" color="text.secondary" sx={{ lineHeight: 1.7 }}>
					登録した単語名と読み方を、変身・NGワード・音声認証・ボイスストーンの判定に共通で使用します。ボイスストーンは文章を補正した後、先頭から部屋の設定文字数分を採用します。
				</Typography>
				<Typography variant="body2">
					{shared
						? editable
							? 'ホストとして部屋の辞書を編集しています。'
							: 'ホストから共有された辞書です（閲覧のみ）。'
						: '次にホストになる部屋の辞書を準備できます。'}
				</Typography>
				<Box
					component="form"
					onSubmit={(event: React.FormEvent) => {
						event.preventDefault();
						submit();
					}}
					sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}
				>
					<TextField
						label="単語名"
						value={word}
						onChange={(e) => setWord(e.target.value)}
						disabled={busy || !dictionary || !editable}
						slotProps={{ htmlInput: { maxLength: 24 } }}
						helperText="1〜12文字。空白・記号は使用できません。"
						fullWidth
					/>
					<TextField
						label="読み方"
						value={readings}
						onChange={(e) => setReadings(e.target.value)}
						disabled={busy || !dictionary || !editable}
						multiline
						minRows={1}
						maxRows={3}
						fullWidth
						helperText="例：しょうゆ。別の読み方があるときは改行で区切ります（任意・3件まで）。"
					/>
					<Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
						<Button type="submit" variant="contained" disabled={busy || !dictionary || !editable || !word.trim()}>
							{editing === undefined ? '登録' : '変更を保存'}
						</Button>
						{editing !== undefined && (
							<Button disabled={busy} onClick={reset}>
								編集を取り消す
							</Button>
						)}
						<Button disabled={busy} onClick={() => void load()}>
							再読み込み
						</Button>
					</Box>
				</Box>
				{message && (
					<Typography role="status" variant="body2">
						{message}
					</Typography>
				)}
				{error && (
					<Typography role="alert" variant="body2" color="error">
						{error}
					</Typography>
				)}
				<Typography variant="caption" color="text.secondary">
					{dictionary?.entries.length ?? 0} / 100語
				</Typography>
				<Box sx={{ maxHeight: 320, overflowY: 'auto' }}>
					{dictionary?.entries.map((entry) => (
						<Box
							key={entry.word}
							sx={{
								py: 1,
								display: 'flex',
								alignItems: 'center',
								gap: 1,
								borderBottom: '1px solid',
								borderColor: 'divider',
							}}
						>
							<Box sx={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
								<Typography variant="body2" sx={{ fontWeight: 600 }}>
									{entry.word}
								</Typography>
								{entry.readings.length > 0 && (
									<Typography variant="caption" color="text.secondary">
										{entry.readings.join('、')}
									</Typography>
								)}
							</Box>
							<Button
								size="small"
								disabled={busy || !editable}
								onClick={() => {
									setEditing(entry.word);
									setWord(entry.word);
									setReadings(entry.readings.join('\n'));
									setMessage('');
									setError('');
								}}
							>
								編集
							</Button>
							<Button
								size="small"
								color="error"
								disabled={busy || !editable || editing !== undefined}
								onClick={() => void save(dictionary.entries.filter((old) => old.word !== entry.word))}
							>
								削除
							</Button>
						</Box>
					))}
				</Box>
				<Typography variant="caption" color="text.secondary" sx={{ lineHeight: 1.7 }}>
					ホストが登録した辞書を部屋全員で共有します。参加者は閲覧のみできます。登録しても音声認識の全文自体は変わりません。
				</Typography>
			</Box>
		</SettingsSection>
	);
}
