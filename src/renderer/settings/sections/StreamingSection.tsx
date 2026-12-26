import React, { useEffect, useMemo, useState } from 'react';
import { TFunction } from 'i18next';
import TextField from '@mui/material/TextField';
import IconButton from '@mui/material/IconButton';
import InputAdornment from '@mui/material/InputAdornment';
import Tooltip from '@mui/material/Tooltip';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import CheckIcon from '@mui/icons-material/Check';
import Button from '@mui/material/Button';
import Autocomplete, { createFilterOptions } from '@mui/material/Autocomplete';
import { ISettings } from '../../../common/ISettings';
import {
	captionFontSizes,
	captionOutlineCounts,
	captionOutlinePalette,
	captionOutlineWidths,
	maxCaptionFontFamilyLength,
	sharedSpeechInstaller,
	vcRuntimeDownloadPage,
	type ObsCaptionStatus,
} from '../../../common/ObsCaptions';
import { IpcHandlerMessages } from '../../../common/ipc-messages';
import { ipcRenderer, platform, shell } from '../../lib/electron-bridge';
import { SelectRow, SettingRow, SettingsSection, SwitchRow } from '../SettingsControls';
import packageJson from '../../../../package.json';

export interface StreamingSectionProps {
	t: TFunction;
	settings: ISettings;
	setSettings: <K extends keyof ISettings>(setting: K, value: ISettings[K]) => void;
}

function obsUrl(settings: ISettings): string {
	return (
		`https://kuretoshi.github.io/BetterCrewlink-obs_fix/?version=${encodeURIComponent(packageJson.version)}&compact=${settings.compactOverlay ? '1' : '0'}` +
		`&position=${settings.overlayPosition}&meeting=${settings.meetingOverlay ? '1' : '0'}` +
		`&secret=${encodeURIComponent(settings.obsSecret)}&server=${encodeURIComponent(settings.serverURL)}`
	);
}

function BrowserSourceUrl({
	label,
	description,
	url,
	t,
}: {
	label: string;
	description?: string;
	url: string;
	t: TFunction;
}) {
	const [copied, setCopied] = useState(false);
	const copy = () => {
		navigator.clipboard
			.writeText(url)
			.then(() => {
				setCopied(true);
				setTimeout(() => setCopied(false), 1500);
			})
			.catch(() => setCopied(false));
	};
	return (
		<SettingRow
			label={label}
			description={description}
			stack
			control={
				<TextField
					fullWidth
					size="small"
					spellCheck={false}
					value={url}
					slotProps={{
						input: {
							readOnly: true,
							endAdornment: (
								<InputAdornment position="end">
									<Tooltip title={t('settings.streaming.copy_url')}>
										<IconButton size="small" aria-label={t('settings.streaming.copy_url')} onClick={copy}>
											{copied ? <CheckIcon fontSize="small" /> : <ContentCopyIcon fontSize="small" />}
										</IconButton>
									</Tooltip>
								</InputAdornment>
							),
						},
						htmlInput: { 'aria-label': label },
					}}
				/>
			}
		/>
	);
}

interface CaptionFontOption {
	family: string;
	label: string;
}

const filterCaptionFonts = createFilterOptions<CaptionFontOption>({
	stringify: ({ family, label }) => `${label} ${family}`,
});

function CaptionFontSettings({ t, settings, setSettings }: StreamingSectionProps) {
	const fontLabel = t('settings.streaming.obs_captions_font');
	const [installedFamilies, setInstalledFamilies] = useState<string[]>();
	const [fontQuery, setFontQuery] = useState<'idle' | 'loading' | 'failed'>('idle');
	const presets = useMemo(
		() =>
			new Map([
				['', t('settings.streaming.obs_captions_font_default')],
				['Meiryo', t('settings.streaming.obs_captions_font_meiryo')],
				['Yu Gothic', t('settings.streaming.obs_captions_font_yu_gothic')],
				['Yu Mincho', t('settings.streaming.obs_captions_font_yu_mincho')],
				['BIZ UDGothic', t('settings.streaming.obs_captions_font_biz_gothic')],
				['BIZ UDMincho', t('settings.streaming.obs_captions_font_biz_mincho')],
			]),
		[t]
	);
	const fonts = useMemo(() => {
		const families = installedFamilies ? ['', ...installedFamilies] : [...presets.keys()];
		return families.map((family) => ({ family, label: presets.get(family) ?? family }));
	}, [presets, installedFamilies]);
	const family = settings.obsCaptionFontFamily ?? '';
	const selectedFont = useMemo(() => ({ family, label: presets.get(family) ?? family }), [family, presets]);
	const outlineCount = settings.obsCaptionOutlineCount ?? 1;
	const outlinePalette = captionOutlinePalette(settings.obsCaptionOutlineColor, settings.obsCaptionOutlineColors);
	const outlineWidths = captionOutlineCounts.map((_, index) => settings.obsCaptionOutlineWidths?.[index] ?? 0);
	const outlinePositions =
		outlineCount === 1 ? ['single'] : outlineCount === 2 ? ['inner', 'outer'] : ['inner', 'middle', 'outer'];

	async function loadInstalledFonts(): Promise<void> {
		if (installedFamilies || fontQuery === 'loading') return;
		const fontAccess = window as Window & { queryLocalFonts?: () => Promise<{ family: string }[]> };
		setFontQuery('loading');
		try {
			const available = await fontAccess.queryLocalFonts?.();
			const families = new Map<string, string>();
			for (const font of available ?? []) {
				const name = font.family.trim();
				if (name) families.set(name.toLowerCase(), name);
			}
			if (!families.size) {
				setFontQuery('failed');
				return;
			}
			setInstalledFamilies([...families.values()].sort((a, b) => a.localeCompare(b)));
			setFontQuery('idle');
		} catch {
			setFontQuery('failed');
		}
	}

	return (
		<>
			<SettingRow
				label={fontLabel}
				description={t(
					fontQuery === 'failed'
						? 'settings.streaming.obs_captions_font_unavailable'
						: 'settings.streaming.obs_captions_font_description'
				)}
				controlWidth={200}
				control={
					<Autocomplete
						fullWidth
						size="small"
						freeSolo
						autoSelect
						forcePopupIcon
						onOpen={() => void loadInstalledFonts()}
						loading={fontQuery === 'loading'}
						options={fonts}
						filterOptions={filterCaptionFonts}
						value={selectedFont}
						getOptionKey={(font) => (typeof font === 'string' ? font : font.family)}
						getOptionLabel={(font) => (typeof font === 'string' ? font : font.label)}
						isOptionEqualToValue={(font, value) =>
							font.family.toLowerCase() === (typeof value === 'string' ? value : value.family).toLowerCase()
						}
						onChange={(_, font) =>
							setSettings('obsCaptionFontFamily', typeof font === 'string' ? font.trim() : (font?.family ?? ''))
						}
						renderInput={(params) => (
							<TextField
								{...params}
								slotProps={{
									...params.slotProps,
									htmlInput: {
										...params.slotProps.htmlInput,
										'aria-label': fontLabel,
										maxLength: maxCaptionFontFamilyLength,
									},
								}}
							/>
						)}
					/>
				}
			/>
			<SelectRow
				label={t('settings.streaming.obs_captions_font_size')}
				controlWidth={116}
				value={String(settings.obsCaptionFontSize ?? 0)}
				options={captionFontSizes.map((size) => ({
					value: String(size),
					label: size ? `${size} px` : t('settings.streaming.obs_captions_font_size_auto'),
				}))}
				onChange={(value) => setSettings('obsCaptionFontSize', Number(value))}
			/>
			<SelectRow
				label={t('settings.streaming.obs_captions_outline')}
				controlWidth={116}
				value={String(outlineCount)}
				options={captionOutlineCounts.map((count) => ({
					value: String(count),
					label: t('settings.streaming.obs_captions_outline_layers', { count }),
				}))}
				onChange={(value) => setSettings('obsCaptionOutlineCount', Number(value))}
			/>
			{outlinePositions.map((position, index) => {
				const label = t(`settings.streaming.obs_captions_outline_${position}`);
				const colorLabel = t('settings.streaming.obs_captions_outline_color_label', { layer: label });
				const widthLabel = t('settings.streaming.obs_captions_outline_width_label', { layer: label });
				return (
					<SettingRow
						key={position}
						label={label}
						controlWidth="auto"
						control={
							<>
								<input
									type="color"
									aria-label={colorLabel}
									title={colorLabel}
									value={outlinePalette[index]}
									onChange={(event) => {
										const color = event.currentTarget.value;
										setSettings(
											'obsCaptionOutlineColors',
											outlinePalette.map((saved, layer) => (layer === index ? color : saved))
										);
									}}
								/>
								<TextField
									select
									size="small"
									label={t('settings.streaming.obs_captions_outline_width')}
									sx={{ width: 100 }}
									slotProps={{
										select: { native: true, inputProps: { 'aria-label': widthLabel } },
										inputLabel: { shrink: true },
									}}
									value={String(outlineWidths[index])}
									onChange={(event) => {
										const width = Number(event.target.value);
										setSettings(
											'obsCaptionOutlineWidths',
											outlineWidths.map((saved, layer) => (layer === index ? width : saved))
										);
									}}
								>
									{captionOutlineWidths.map((width) => (
										<option key={width} value={width}>
											{width ? `${width} px` : t('settings.streaming.obs_captions_font_size_auto')}
										</option>
									))}
								</TextField>
							</>
						}
					/>
				);
			})}
		</>
	);
}

function ObsCaptionsSettings({ t, settings, setSettings }: StreamingSectionProps) {
	const [status, setStatus] = useState<ObsCaptionStatus>();
	const [checkCount, setCheckCount] = useState(0);
	useEffect(() => {
		let mounted = true;
		const refresh = async () => {
			try {
				const next = (await ipcRenderer.invoke(IpcHandlerMessages.OBS_CAPTIONS_STATUS)) as ObsCaptionStatus;
				if (mounted) setStatus(next);
			} catch {
				if (mounted) setStatus({ state: 'source_failed' });
			}
		};
		void refresh();
		const timer = setInterval(refresh, 3000);
		return () => {
			mounted = false;
			clearInterval(timer);
		};
	}, [settings.obsCaptions, checkCount]);

	const installationStatus = !status
		? 'checking'
		: status.modelInstalled
			? 'installed'
			: status.state === 'model_missing' || status.state === 'unsupported'
				? status.state
				: 'check_failed';
	const showError = status?.modelInstalled && status.state !== 'ready';
	return (
		<SettingsSection title={t('settings.streaming.obs_captions')}>
			<SettingRow
				label={t('settings.streaming.obs_captions_model')}
				description={t(`settings.streaming.obs_captions_${installationStatus}`)}
				controlWidth="auto"
				control={
					<>
						{status?.state === 'model_missing' && (
							<Button size="small" onClick={() => void shell.openExternal(sharedSpeechInstaller)}>
								{t('settings.streaming.obs_captions_download')}
							</Button>
						)}
						<Button
							size="small"
							disabled={!status || status.state === 'unsupported'}
							onClick={() => setCheckCount((count) => count + 1)}
						>
							{t('settings.streaming.obs_captions_recheck')}
						</Button>
					</>
				}
			/>
			<SwitchRow
				label={t('settings.streaming.obs_captions_enable')}
				description={t('settings.streaming.obs_captions_description')}
				checked={settings.obsCaptions}
				disabled={!settings.obsCaptions && status?.state !== 'ready'}
				onChange={(checked) => setSettings('obsCaptions', checked)}
			/>
			{showError && (
				<SettingRow
					label={t(`settings.streaming.obs_captions_${status.state}`)}
					control={
						status.state === 'runtime_missing' && (
							<Button size="small" onClick={() => void shell.openExternal(vcRuntimeDownloadPage)}>
								{t('settings.streaming.obs_captions_download')}
							</Button>
						)
					}
				/>
			)}
			{settings.obsCaptions && (
				<>
					<CaptionFontSettings t={t} settings={settings} setSettings={setSettings} />
					<SelectRow
						label={t('settings.streaming.obs_captions_max_speakers')}
						controlWidth={116}
						value={String(settings.obsCaptionMaxSpeakers ?? 3)}
						options={Array.from({ length: 20 }, (_, i) => ({ value: String(i + 1), label: String(i + 1) }))}
						onChange={(value) => setSettings('obsCaptionMaxSpeakers', Number(value))}
					/>
					<SwitchRow
						label={t('settings.streaming.obs_captions_peers')}
						checked={settings.obsCaptionPeers}
						onChange={(checked) => setSettings('obsCaptionPeers', checked)}
					/>
					<SwitchRow
						label={t('settings.streaming.obs_captions_show_names')}
						checked={settings.obsCaptionShowNames}
						onChange={(checked) => setSettings('obsCaptionShowNames', checked)}
					/>
					<SwitchRow
						label={t('settings.streaming.obs_captions_player_colors')}
						checked={settings.obsCaptionPlayerColors}
						onChange={(checked) => setSettings('obsCaptionPlayerColors', checked)}
					/>
					<SettingRow
						label={t('settings.streaming.obs_captions_text_color')}
						controlWidth="auto"
						description={
							settings.obsCaptionPlayerColors ? t('settings.streaming.obs_captions_fallback_color') : undefined
						}
						control={
							<input
								type="color"
								aria-label={t('settings.streaming.obs_captions_text_color')}
								value={settings.obsCaptionTextColor}
								onChange={(event) => setSettings('obsCaptionTextColor', event.currentTarget.value)}
							/>
						}
					/>
					{status?.url && (
						<BrowserSourceUrl
							label={t('settings.streaming.obs_captions_url')}
							description={t('settings.streaming.obs_captions_url_description')}
							url={status.url}
							t={t}
						/>
					)}
				</>
			)}
		</SettingsSection>
	);
}

const StreamingSection: React.FC<StreamingSectionProps> = function ({ t, settings, setSettings }) {
	return (
		<>
			<SettingsSection title={t('settings.streaming.title')}>
				<SwitchRow
					label={t('settings.streaming.hidecode')}
					checked={!settings.hideCode}
					onChange={(checked) => setSettings('hideCode', !checked)}
				/>
				<SwitchRow
					label={t('settings.streaming.obs_overlay')}
					checked={settings.obsOverlay}
					onChange={(checked) => {
						setSettings('obsOverlay', checked);
						if (!settings.obsSecret) {
							setSettings('obsSecret', Math.random().toString(36).substring(2, 11).toUpperCase());
						}
					}}
				/>
				{settings.obsOverlay && platform === 'win32' && (
					<SwitchRow
						label={t('settings.streaming.obs_discord')}
						description={t(
							settings.streamKitEnabled ? 'settings.streaming.obs_discord_help' : 'settings.streaming.obs_discord_setup'
						)}
						disabled={!settings.streamKitEnabled}
						checked={!!settings.streamKitEnabled && !!settings.obsDiscordEnabled}
						onChange={(value) => setSettings('obsDiscordEnabled', value)}
					/>
				)}
				{settings.obsOverlay && (
					<BrowserSourceUrl label={t('settings.streaming.obs_url')} url={obsUrl(settings)} t={t} />
				)}
			</SettingsSection>
			{platform === 'win32' && <ObsCaptionsSettings t={t} settings={settings} setSettings={setSettings} />}
		</>
	);
};

export default StreamingSection;
