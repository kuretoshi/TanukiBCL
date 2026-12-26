import React, { useState } from 'react';
import TextField from '@mui/material/TextField';

interface StreamKitFieldProps {
	label: string;
	value: string;
	invalid: string;
	placeholder?: string;
	normalize: (text: string) => string;
	save: (text: string) => void;
}

export function StreamKitField({ label, value, invalid, placeholder, normalize, save }: StreamKitFieldProps) {
	const [draft, setDraft] = useState<string>();
	const text = draft ?? value;
	const error = !!text.trim() && !normalize(text);
	const commit = (next: string) => {
		const normalized = normalize(next);
		if (next && !normalized) return;
		if (normalized !== value) save(normalized);
		setDraft(undefined);
	};
	return (
		<TextField
			fullWidth
			size="small"
			color="secondary"
			value={text}
			placeholder={placeholder}
			autoComplete="off"
			spellCheck={false}
			error={error}
			helperText={error ? invalid : undefined}
			slotProps={{ htmlInput: { 'aria-label': label } }}
			onChange={(event) => {
				const next = event.target.value.trim();
				// Do not save a shorter, but technically valid, ID while the user is still typing.
				if (!next || ((event.nativeEvent as InputEvent).inputType === 'insertFromPaste' && normalize(next))) {
					commit(next);
				} else setDraft(next);
			}}
			onBlur={() => {
				if (draft !== undefined) commit(draft);
			}}
			onKeyDown={(event) => {
				if (event.key === 'Escape') setDraft(undefined);
				if (event.key === 'Enter' && !error) (event.target as HTMLInputElement).blur();
			}}
		/>
	);
}
