import { callable } from '@decky/api';
import { ButtonItem, PanelSectionRow, TextField } from '@decky/ui';
import { useCallback, useEffect, useState } from 'react';

type Entry = { word: string; readings: string[] };
type Dictionary = { entries: Entry[]; editable: boolean; shared: boolean; error: string };
type Reply = { ok: true; dictionary: Dictionary } | { ok: false; error: string } | null;

const request = callable<[entries?: Entry[]], Reply>('speech_dictionary');

export default function SpeechDictionary() {
	const [dictionary, setDictionary] = useState<Dictionary>();
	const [editing, setEditing] = useState<string>();
	const [word, setWord] = useState('');
	const [readings, setReadings] = useState('');
	const [busy, setBusy] = useState(true);
	const [error, setError] = useState('');
	const [saved, setSaved] = useState(false);

	const reload = useCallback(async () => {
		setBusy(true);
		setSaved(false);
		const reply = await request().catch(() => null);
		if (reply?.ok === true) {
			setDictionary(reply.dictionary);
			setEditing(undefined);
			setWord('');
			setReadings('');
			setError('');
		} else {
			setError(reply?.error || '辞書を読み込めませんでした。');
		}
		setBusy(false);
	}, []);

	useEffect(() => {
		void reload();
	}, [reload]);

	async function save(entries: Entry[]) {
		if (busy || !dictionary?.editable) return;
		setBusy(true);
		setSaved(false);
		setError('');
		const reply = await request(entries).catch(() => null);
		if (reply?.ok === true) {
			setDictionary(reply.dictionary);
			setEditing(undefined);
			setWord('');
			setReadings('');
			setSaved(true);
		} else {
			setError(reply?.error || '辞書を保存できませんでした。');
		}
		setBusy(false);
	}

	function register() {
		if (!dictionary || !word.trim()) return;
		const entry = {
			word,
			readings: readings
				.split(/[、,]/)
				.map((reading) => reading.trim())
				.filter(Boolean),
		};
		const entries = editing
			? dictionary.entries.map((item) => (item.word === editing ? entry : item))
			: [...dictionary.entries, entry];
		void save(entries);
	}

	const editable = dictionary?.editable;
	return (
		<>
			{dictionary?.shared && !editable && <PanelSectionRow>ホストの辞書を閲覧中</PanelSectionRow>}
			{editable && (
				<>
					<PanelSectionRow>
						<TextField label="単語名" value={word} disabled={busy} onChange={(event) => setWord(event.target.value)} />
					</PanelSectionRow>
					<PanelSectionRow>
						<TextField
							label="読み方（任意）"
							placeholder="複数の読み方は読点で区切る"
							value={readings}
							disabled={busy}
							onChange={(event) => setReadings(event.target.value)}
						/>
					</PanelSectionRow>
					<PanelSectionRow>
						<ButtonItem layout="below" onClick={register} disabled={busy || !word.trim()}>
							{editing ? '変更を保存' : '登録'}
						</ButtonItem>
					</PanelSectionRow>
					{editing && (
						<PanelSectionRow>
							<ButtonItem
								layout="below"
								disabled={busy}
								onClick={() => {
									setEditing(undefined);
									setWord('');
									setReadings('');
								}}
							>
								編集を取り消す
							</ButtonItem>
						</PanelSectionRow>
					)}
				</>
			)}
			{(error || dictionary?.error || saved) && (
				<PanelSectionRow>
					<div role="status" style={{ overflowWrap: 'anywhere' }}>
						{error || (saved ? '辞書を保存しました。' : dictionary?.error)}
					</div>
				</PanelSectionRow>
			)}
			<PanelSectionRow>
				<ButtonItem layout="below" onClick={() => void reload()} disabled={busy}>
					辞書を再読み込み
				</ButtonItem>
			</PanelSectionRow>
			{dictionary?.entries.map((entry) => (
				<PanelSectionRow key={entry.word}>
					<div style={{ overflowWrap: 'anywhere', minWidth: 0 }}>
						<strong>{entry.word}</strong>
						{entry.readings.length > 0 && <div>{entry.readings.join('、')}</div>}
						{editable && (
							<>
								<ButtonItem
									layout="below"
									disabled={busy}
									onClick={() => {
										setEditing(entry.word);
										setWord(entry.word);
										setReadings(entry.readings.join('、'));
										setSaved(false);
										setError('');
									}}
								>
									編集
								</ButtonItem>
								<ButtonItem
									layout="below"
									disabled={busy || !!editing}
									onClick={() => void save(dictionary.entries.filter((item) => item.word !== entry.word))}
								>
									削除
								</ButtonItem>
							</>
						)}
					</div>
				</PanelSectionRow>
			))}
		</>
	);
}
