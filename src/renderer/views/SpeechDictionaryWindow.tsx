import React from 'react';
import { createRoot } from 'react-dom/client';
import { Box, CssBaseline } from '@mui/material';
import { ThemeProvider, StyledEngineProvider } from '@mui/material/styles';
import theme from '../lib/theme';
import VoiceStoneDictionarySettings from '../settings/sections/VoiceStoneDictionarySettings';
import '../css/index.css';

createRoot(document.getElementById('app')!).render(
	<StyledEngineProvider injectFirst>
		<ThemeProvider theme={theme}>
			<CssBaseline />
			<Box sx={{ height: '100vh', overflowY: 'auto', p: 2 }}>
				<VoiceStoneDictionarySettings />
			</Box>
		</ThemeProvider>
	</StyledEngineProvider>
);
