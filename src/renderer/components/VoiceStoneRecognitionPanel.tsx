import React, { useSyncExternalStore } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { voiceStoneRecognition } from '../voice/voiceStoneRecognition';

const phaseLabels = {
	listening: '録音中',
	processing: '認識中',
	result: '認識完了',
	error: '認識失敗',
};

const VoiceStoneRecognitionPanel: React.FC = function () {
	const snapshot = useSyncExternalStore(
		voiceStoneRecognition.subscribe,
		voiceStoneRecognition.getSnapshot,
		voiceStoneRecognition.getSnapshot
	);
	if (!snapshot) return null;

	return (
		<Box
			component="section"
			aria-label="ボイスストーンの音声認識"
			sx={{
				flex: '0 1 auto',
				boxSizing: 'border-box',
				minHeight: 0,
				maxHeight: 'min(154px, 24vh)',
				margin: '8px 12px 4px',
				padding: '8px 10px',
				border: '1px solid',
				borderColor: 'divider',
				borderRadius: 1,
				backgroundColor: 'action.hover',
				display: 'flex',
				flexDirection: 'column',
				overflow: 'hidden',
			}}
		>
			<Box sx={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: '2px 8px' }}>
				<Typography component="h2" sx={{ margin: 0, fontSize: 12, fontWeight: 700, lineHeight: 1.4 }}>
					ボイスストーンの音声認識
				</Typography>
				<Typography
					component="span"
					role="status"
					aria-live="polite"
					sx={{ fontSize: 11, color: snapshot.phase === 'error' ? 'error.main' : 'text.secondary' }}
				>
					{phaseLabels[snapshot.phase]}
				</Typography>
			</Box>
			<Box sx={{ marginTop: 0.5, flex: '1 1 auto', minHeight: 0, overflowY: 'auto' }}>
				<Box
					component="dl"
					sx={{
						margin: 0,
						display: 'grid',
						gridTemplateColumns: 'auto minmax(0, 1fr)',
						gap: '2px 8px',
						fontSize: 11,
						lineHeight: 1.5,
						'& dt': { color: 'text.secondary' },
						'& dd': { margin: 0, minWidth: 0, overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' },
					}}
				>
					<Box component="dt">認識方式</Box>
					<Box component="dd">{snapshot.engine === 'sensevoice' ? '共有モデル（SenseVoice）' : '軽量認識（Vosk）'}</Box>
					<Box component="dt">認識した全文</Box>
					<Box component="dd">{snapshot.text.trim() ? snapshot.text : '未認識'}</Box>
					<Box component="dt">石に採用した単語</Box>
					<Box component="dd" sx={{ fontWeight: 700 }}>
						{snapshot.word?.trim() ? snapshot.word : '採用なし'}
					</Box>
				</Box>
			</Box>
		</Box>
	);
};

export default VoiceStoneRecognitionPanel;
