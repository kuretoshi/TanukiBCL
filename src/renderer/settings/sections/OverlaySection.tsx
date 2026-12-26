import React from 'react';
import { TFunction } from 'i18next';
import { ISettings } from '../../../common/ISettings';
import { streamKitVoiceUrl } from '../../../common/StreamKit';
import { platform, shell } from '../../lib/electron-bridge';
import { SelectRow, SettingRow, SettingsSection, SwitchRow } from '../SettingsControls';
import { StreamKitField } from '../StreamKitField';
import Button from '@mui/material/Button';

export interface OverlaySectionProps {
	t: TFunction;
	settings: ISettings;
	setSettings: <K extends keyof ISettings>(setting: K, value: ISettings[K]) => void;
}

const OverlaySection: React.FC<OverlaySectionProps> = function ({ t, settings, setSettings }) {
	const positions = ['hidden', 'top', 'bottom_left', 'right', 'right1', 'left', 'left1'];
	const positionLabels: Record<string, string> = {
		hidden: t('settings.overlay.locations.hidden'),
		top: t('settings.overlay.locations.top'),
		bottom_left: t('settings.overlay.locations.bottom'),
		right: t('settings.overlay.locations.right'),
		right1: t('settings.overlay.locations.right1'),
		left: t('settings.overlay.locations.left'),
		left1: t('settings.overlay.locations.left1'),
	};

	return (
		<>
			<SettingsSection title={t('settings.overlay.title')}>
				<SwitchRow
					label={t('settings.overlay.always_on_top')}
					checked={settings.alwaysOnTop}
					onChange={(checked) => setSettings('alwaysOnTop', checked)}
				/>
				<SwitchRow
					label={t('settings.overlay.enabled')}
					checked={settings.enableOverlay}
					onChange={(checked) => setSettings('enableOverlay', checked)}
				/>
				<SwitchRow
					label={t('settings.overlay.compact')}
					disabled={!settings.enableOverlay && !settings.obsOverlay}
					checked={settings.compactOverlay}
					onChange={(checked) => setSettings('compactOverlay', checked)}
				/>
				<SwitchRow
					label={t('settings.overlay.meeting')}
					disabled={!settings.enableOverlay && !settings.obsOverlay}
					checked={settings.meetingOverlay}
					onChange={(checked) => setSettings('meetingOverlay', checked)}
				/>
				<SelectRow
					label={t('settings.overlay.pos')}
					disabled={!settings.enableOverlay && !settings.obsOverlay}
					value={settings.overlayPosition}
					options={positions.map((value) => ({ value, label: positionLabels[value] }))}
					onChange={(value) => setSettings('overlayPosition', value)}
				/>
			</SettingsSection>
			{platform === 'win32' && (
				<SettingsSection title="Discord StreamKit">
					<SwitchRow
						label={t('settings.overlay.discord_enabled')}
						description={t('settings.overlay.discord_description')}
						checked={!!settings.streamKitEnabled}
						onChange={(value) => setSettings('streamKitEnabled', value)}
					/>
					{settings.streamKitEnabled && (
						<SwitchRow
							label={t('settings.overlay.discord_primary')}
							description={t('settings.overlay.discord_primary_description')}
							checked={!!settings.streamKitDiscordPrimary}
							onChange={(value) => setSettings('streamKitDiscordPrimary', value)}
						/>
					)}
					{settings.streamKitEnabled && (
						<SettingRow
							stack
							label={t('settings.overlay.discord_url')}
							description={t('settings.overlay.discord_help')}
							control={
								<>
									<StreamKitField
										label={t('settings.overlay.discord_url')}
										value={settings.streamKitUrl ?? ''}
										placeholder="https://streamkit.discord.com/overlay/voice/…"
										normalize={streamKitVoiceUrl}
										invalid={t('settings.overlay.discord_invalid')}
										save={(value) => setSettings('streamKitUrl', value)}
									/>
									<Button
										size="small"
										sx={{ flexShrink: 0 }}
										onClick={() => void shell.openExternal('https://streamkit.discord.com/overlay')}
									>
										{t('settings.overlay.discord_open')}
									</Button>
								</>
							}
						/>
					)}
				</SettingsSection>
			)}
		</>
	);
};

export default OverlaySection;
