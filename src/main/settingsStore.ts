import Store from 'electron-store';
import { getVariantStoreName, isLiteRuntime } from '../common/appVariant';
const isLiteSettingsStore = isLiteRuntime();
import { ipcMain, BrowserWindow } from 'electron';
import { GamePlatform } from '../common/GamePlatform';
import { ILobbySettings, ISettings } from '../common/ISettings';
import { pushToTalkOptions } from '../common/pushToTalkOptions';
import { voiceEffectDefinitions } from '../common/VoiceEffectTuning';
import { defaultVoiceServerUrl } from '../common/voiceServerUrl';
import {
	captionFontSizes,
	captionOutlineCounts,
	captionOutlineWidths,
	defaultCaptionColor,
	maxCaptionFontFamilyLength,
} from '../common/ObsCaptions';

export { pushToTalkOptions };

export const settingsStore = new Store<ISettings>({
	name: getVariantStoreName(),
	migrations: {
		'2.0.6': (store) => {
			if (
				store.get('serverURL') === 'http://bettercrewl.ink' ||
				store.get('serverURL') === 'https://bettercrewlink.app' ||
				store.get('serverURL') === 'http://bettercrewlink.app' ||
				store.get('serverURL') === 'https://bettercrewlink.app/' ||
				store.get('serverURL') === 'http://bettercrewlink.app/' ||
				store.get('serverURL') === 'https://bettercrewl.ink:6523' ||
				store.get('serverURL') === 'http://bettercrewl.ink:6523' ||
				store.get('serverURL') === 'https://crewlink.guus.info' ||
				store.get('serverURL') === 'http://crewlink.guus.info' ||
				store.get('serverURL') === 'https://crewlink.guus.ninja' ||
				store.get('serverURL') === 'http://crewlink.guus.ninja' ||
				store.get('serverURL') === 'https://github.com/OhMyGuus/BetterCrewLink' ||
				store.get('serverURL') === 'https://mirror.bettercrewl.ink' ||
				store.get('serverURL') === 'https://mirror.bettercrewl.ink/' ||
				store.get('serverURL') === 'https://www.curseforge.com/among-us/all-mods/bettercrewlink-proximity-chat' ||
				store.get('serverURL') === 'https://matadorprobr.itch.io/bettercrewlink' ||
				store.get('serverURL') === 'https://gamebanana.com/tools/7079' ||
				store.get('serverURL') === 'https://web.bettercrewl.ink' ||
				store.get('serverURL') === 'https://obs.bettercrewlink.app' ||
				store.get('serverURL') === 'https://discord.gg/qDqTzvj4SH'
			) {
				store.set('serverURL', 'https://bettercrewl.ink');
			}
		},
		'2.0.7': (store) => {
			if (
				store.get('serverURL') === 'http://bettercrewl.ink' ||
				store.get('serverURL') === 'https://bettercrewlink.app' ||
				store.get('serverURL') === 'http://bettercrewlink.app' ||
				store.get('serverURL') === 'https://bettercrewlink.app/' ||
				store.get('serverURL') === 'http://bettercrewlink.app/' ||
				store.get('serverURL') === 'https://bettercrewl.ink:6523' ||
				store.get('serverURL') === 'http://bettercrewl.ink:6523' ||
				store.get('serverURL') === 'https://crewlink.guus.info' ||
				store.get('serverURL') === 'http://crewlink.guus.info' ||
				store.get('serverURL') === 'https://crewlink.guus.ninja' ||
				store.get('serverURL') === 'http://crewlink.guus.ninja' ||
				store.get('serverURL') === 'https://github.com/OhMyGuus/BetterCrewLink' ||
				store.get('serverURL') === 'https://mirror.bettercrewl.ink' ||
				store.get('serverURL') === 'https://mirror.bettercrewl.ink/' ||
				store.get('serverURL') === 'https://www.curseforge.com/among-us/all-mods/bettercrewlink-proximity-chat' ||
				store.get('serverURL') === 'https://matadorprobr.itch.io/bettercrewlink' ||
				store.get('serverURL') === 'https://gamebanana.com/tools/7079' ||
				store.get('serverURL') === 'https://web.bettercrewl.ink' ||
				store.get('serverURL') === 'https://obs.bettercrewlink.app' ||
				store.get('serverURL') === 'https://discord.gg/qDqTzvj4SH'
			) {
				store.set('serverURL', 'https://bettercrewl.ink');
			}
		},
		'2.1.4': (store) => {
			store.set('playerConfigMap', {});
		},
		'2.2.0': (store) => {
			store.set('mobileHost', true);
		},
		'2.2.5': (store) => {
			const pushToTalkValue = store.get('pushToTalk');
			if (typeof pushToTalkValue === 'boolean') {
				store.set('pushToTalkMode', pushToTalkValue ? pushToTalkOptions.PUSH_TO_TALK : pushToTalkOptions.VOICE);
			}
			// @ts-ignore
			store.delete('pushToTalk');
		},
		'2.3.6': (store) => {
			const serverURL = store.get('serverURL') as string | undefined;
			if (serverURL && serverURL.includes('//crewl.ink')) store.set('serverURL', 'https://bettercrewl.ink');
		},
		'2.4.0': (store) => {
			const currentSensitivity = store.get('micSensitivity') as number;
			if (currentSensitivity >= 0.3) {
				store.set('micSensitivity', 0.15);
				store.set('micSensitivityEnabled', false);
			}
		},
		'3.0.6': (store) => {
			// @ts-ignore
			if (store.has('ghostVolume')) {
				store.set('crewVolumeAsGhost', store.get('ghostVolume', 100));
				// @ts-ignore
				store.delete('ghostVolume');
			}
		},
		'3.1.5': (store) => {
			const serverURL = store.get('serverURL', 'https://bettercrewl.ink') as string;
			store.set('serverURLs', [serverURL]);
		},
	},
	schema: {
		alwaysOnTop: {
			type: 'boolean',
			default: false,
		},
		language: {
			type: 'string',
			default: 'ja',
		},
		microphone: {
			type: 'string',
			default: 'Default',
		},
		speaker: {
			type: 'string',
			default: 'Default',
		},
		pushToTalkMode: {
			type: 'number',
			default: pushToTalkOptions.VOICE,
		},
		serverURL: {
			type: 'string',
			default: 'https://bettercrewl.ink',
			format: 'uri',
		},
		serverURLs: {
			type: 'array',
			default: ['https://bettercrewl.ink'],
			items: {
				type: 'string',
				format: 'uri',
			},
		},
		pushToTalkShortcut: {
			type: 'string',
			default: 'V',
		},
		deafenShortcut: {
			type: 'string',
			default: 'RControl',
		},
		jackalRadioShortcut: { type: 'string', default: 'G' },
		impostorRadioShortcut: {
			type: 'string',
			default: 'F',
		},
		muteShortcut: {
			type: 'string',
			default: 'RAlt',
		},
		hideCode: {
			type: 'boolean',
			default: false,
		},
		appPlayerLayout: {
			type: 'string',
			enum: ['standard', 'aliveAboveGhosts'],
			default: 'standard',
		},
		compactOverlay: {
			type: 'boolean',
			default: false,
		},
		overlayPosition: {
			type: 'string',
			default: 'right',
		},
		meetingOverlay: {
			type: 'boolean',
			default: true,
		},
		enableOverlay: {
			type: 'boolean',
			default: false,
		},
		streamKitEnabled: { type: 'boolean', default: false },
		streamKitDiscordPrimary: { type: 'boolean', default: false },
		streamKitUrl: { type: 'string', default: '' },
		discordUserIds: { type: 'object', default: {}, additionalProperties: { type: 'string' } },
		crewVolumeAsGhost: {
			type: 'number',
			default: 100,
		},
		ghostVolumeAsImpostor: {
			type: 'number',
			default: 10,
		},
		masterVolume: {
			type: 'number',
			default: 100,
		},
		microphoneGain: {
			type: 'number',
			default: 100,
		},
		microphoneGainEnabled: {
			type: 'boolean',
			default: false,
		},
		voiceEffectStrength: {
			type: 'number',
			default: 100,
		},
		voiceEffectTunings: {
			// Per-role pitch/reverb/echo remains separate from the two spatial voice sources.
			type: 'object',
			default: {},
			propertyNames: { enum: Object.keys(voiceEffectDefinitions) },
			additionalProperties: {
				type: 'object',
				additionalProperties: false,
				properties: {
					autoPitch: { type: 'boolean' },
					timbre: { type: 'number', minimum: 0, maximum: 100 },
					pitch: { type: 'number', minimum: -100, maximum: 100 },
					reverb: { type: 'number', minimum: 0, maximum: 100 },
					echo: { type: 'number', minimum: 0, maximum: 100 },
				},
			},
		},
		rokuroVoice: {
			type: 'object',
			default: { headVolume: 100, bodyVolume: 35, bodyEcho: 50 },
			additionalProperties: false,
			properties: {
				headVolume: { type: 'number', minimum: 0, maximum: 100 },
				bodyVolume: { type: 'number', minimum: 0, maximum: 100 },
				bodyEcho: { type: 'number', minimum: 0, maximum: 100 },
			},
		},
		snrPushReverbStrength: { type: 'number', default: 100, minimum: 0, maximum: 100 },
		snrJumboVoiceEffectStrength: { type: 'number', default: 100, minimum: 0, maximum: 100 },
		nosSizeVoiceEffectStrength: { type: 'number', default: 100, minimum: 0, maximum: 100 },
		nosRokurokubiVoiceEffectStrength: { type: 'number', default: 100, minimum: 0, maximum: 100 },
		nosBerserkerVoiceEffectStrength: { type: 'number', default: 100, minimum: 0, maximum: 100 },
		nosCitrusVoiceEffectStrength: { type: 'number', default: 100, minimum: 0, maximum: 100 },
		nosRainbowStarEchoStrength: { type: 'number', default: 100, minimum: 0, maximum: 100 },
		nosVoiceJammingEffectStrength: { type: 'number', default: 100, minimum: 0, maximum: 100 },
		nosMegaphoneEffectStrength: { type: 'number', default: 100, minimum: 0, maximum: 100 },
		nosBibiriEchoStrength: { type: 'number', default: 100, minimum: 0, maximum: 100 },
		micSensitivity: {
			type: 'number',
			default: 0.15,
		},
		micSensitivityEnabled: {
			type: 'boolean',
			default: false,
		},
		natFix: {
			type: 'boolean',
			default: false,
		},
		mobileHost: {
			type: 'boolean',
			default: true,
		},
		hardware_acceleration: {
			type: 'boolean',
			default: !isLiteSettingsStore,
		},
		enableSpatialAudio: {
			type: 'boolean',
			default: true,
		},
		obsSecret: {
			type: 'string',
			default: undefined,
		},

		obsOverlay: {
			type: 'boolean',
			default: false,
		},
		obsDiscordEnabled: { type: 'boolean', default: false },
		obsCaptions: { type: 'boolean', default: false },
		obsCaptionPeers: { type: 'boolean', default: true },
		obsCaptionMaxSpeakers: { type: 'integer', minimum: 1, maximum: 20, default: 3 },
		obsCaptionShowNames: { type: 'boolean', default: true },
		obsCaptionPlayerColors: { type: 'boolean', default: true },
		obsCaptionTextColor: { type: 'string', pattern: '^#[a-fA-F0-9]{6}$', default: defaultCaptionColor },
		obsCaptionFontFamily: { type: 'string', maxLength: maxCaptionFontFamilyLength, default: '' },
		obsCaptionFontSize: { type: 'integer', enum: captionFontSizes, default: 0 },
		obsCaptionOutlineColor: { type: 'string', enum: ['white', 'black'], default: 'white' },
		obsCaptionOutlineCount: { type: 'integer', enum: captionOutlineCounts, default: 1 },
		obsCaptionOutlineColors: {
			type: 'array',
			items: { type: 'string', pattern: '^#[a-fA-F0-9]{6}$' },
			maxItems: captionOutlineCounts.length,
			default: [],
		},
		obsCaptionOutlineWidths: {
			type: 'array',
			items: { type: 'integer', enum: captionOutlineWidths },
			maxItems: captionOutlineCounts.length,
			default: [],
		},
		obsCaptionUrl: { type: 'string' },
		echoCancellation: {
			type: 'boolean',
			default: true,
		},
		autoGainControl: {
			type: 'boolean',
			default: false,
		},
		noiseSuppression: {
			type: 'boolean',
			default: true,
		},
		oldSampleDebug: {
			type: 'boolean',
			default: false,
		},
		playerConfigMap: {
			type: 'object',
			default: {},
			additionalProperties: {
				type: 'object',
				properties: {
					volume: {
						type: 'number',
						default: 1,
					},
					isMuted: {
						type: 'boolean',
						default: false,
					},
				},
			},
		},
		myLobbySettings: {
			type: 'object',
			properties: {
				maxDistance: {
					type: 'number',
					default: 5.32,
				},
				haunting: {
					type: 'boolean',
					default: false,
				},
				snrJumboVoice: { type: 'boolean', default: false },
				snrPushReverb: { type: 'boolean', default: true },
				snrJumboVoiceEffectStrength: { type: 'number', default: 100, minimum: 0, maximum: 100 },
				jackalHaunting: { type: 'boolean', default: false },
				jackalHearOutsideVents: { type: 'boolean', default: false },
				jackalTalkInVents: { type: 'boolean', default: false },
				jackalRadioEnabled: { type: 'boolean', default: false },
				sidekickHaunting: { type: 'boolean', default: false },
				sidekickHearOutsideVents: { type: 'boolean', default: false },
				sidekickTalkInVents: { type: 'boolean', default: false },
				nosNeutralKillerHaunting: { type: 'boolean', default: false },
				nosVoicePositions: { type: 'boolean', default: true },
				nosGluttonySwallowVoice: {
					type: 'string',
					enum: ['normal', 'quiet', 'mute'],
					default: 'mute',
				},
				nosSizeVoiceEffect: { type: 'boolean', default: true },
				nosSizeVoiceEffectStrength: { type: 'number', default: 100, minimum: 0, maximum: 100 },
				nosRokurokubiVoiceEffect: { type: 'boolean', default: true },
				nosRokurokubiVoiceEffectStrength: { type: 'number', default: 100, minimum: 0, maximum: 100 },
				nosBerserkerVoiceEffect: { type: 'boolean', default: true },
				nosBerserkerVoiceEffectStrength: { type: 'number', default: 100, minimum: 0, maximum: 100 },
				nosCitrusVoiceEffect: { type: 'boolean', default: true },
				nosCitrusVoiceEffectStrength: { type: 'number', default: 100, minimum: 0, maximum: 100 },
				nosRainbowStarEcho: { type: 'boolean', default: true },
				nosRainbowStarEchoStrength: { type: 'number', default: 100, minimum: 0, maximum: 100 },
				nosVoiceJammingEffectStrength: { type: 'number', default: 100, minimum: 0, maximum: 100 },
				nosMegaphoneEffectStrength: { type: 'number', default: 100, minimum: 0, maximum: 100 },
				nosBibiriEchoStrength: { type: 'number', default: 100, minimum: 0, maximum: 100 },
				nosFixerJammingVoiceBlock: { type: 'boolean', default: true },
				nosFixerJammingLowpass: { type: 'boolean', default: false },
				tohNeutralKillerHaunting: { type: 'boolean', default: false },
				tohGhostRoles: { type: 'object', additionalProperties: { type: 'boolean' } },
				commsSabotage: {
					type: 'boolean',
					default: false,
				},
				voiceEffectEnabled: {
					type: 'boolean',
					default: true,
				},
				hearImpostorsInVents: {
					type: 'boolean',
					default: false,
				},
				impostersHearImpostersInvent: {
					type: 'boolean',
					default: false,
				},
				impostorRadioEnabled: {
					type: 'boolean',
					default: false,
				},
				impostorRadioOnlyMode: {
					type: 'boolean',
					default: false,
				},
				deadOnly: {
					type: 'boolean',
					default: false,
				},
				meetingGhostOnly: {
					type: 'boolean',
					default: false,
				},
				visionHearing: {
					type: 'boolean',
					default: false,
				},
				hearThroughCameras: {
					type: 'boolean',
					default: false,
				},
				wallsBlockAudio: {
					type: 'boolean',
					default: false,
				},
				publicLobby_on: {
					type: 'boolean',
					default: false,
				},
				publicLobby_title: {
					type: 'string',
					default: '',
				},
				publicLobby_language: {
					type: 'string',
					default: 'ja',
				},
				publicLobby_mods: {
					type: 'string',
					default: 'NONE',
				},
			},
			default: {
				maxDistance: 5.32,
				haunting: false,
				snrJumboVoice: false,
				snrPushReverb: true,
				jackalHaunting: false,
				jackalHearOutsideVents: false,
				jackalTalkInVents: false,
				jackalRadioEnabled: false,
				sidekickHaunting: false,
				sidekickHearOutsideVents: false,
				sidekickTalkInVents: false,
				nosNeutralKillerHaunting: false,
				nosVoicePositions: true,
				nosGluttonySwallowVoice: 'mute',
				tohNeutralKillerHaunting: false,
				impostorRadioOnlyMode: false,
				commsSabotage: false,
				voiceEffectEnabled: true,
				hearImpostorsInVents: false,
				hearThroughCameras: false,
				wallsBlockAudio: false,
				deadOnly: false,
				meetingGhostOnly: false,
				visionHearing: false,
				publicLobby_on: false,
				publicLobby_title: '',
				publicLobby_language: 'ja',
				publicLobby_mods: 'NONE',
			},
		},
		launchPlatform: {
			type: 'string',
			default: GamePlatform.STEAM,
		},
		customPlatforms: {
			type: 'object',
			default: {},
			additionalProperties: {
				type: 'object',
				properties: {
					default: {
						type: 'boolean',
						default: false,
					},
					key: {
						type: 'string',
						default: '',
					},
					launchType: {
						type: 'string',
						default: 'EXE',
					},
					runPath: {
						type: 'string',
						default: '',
					},
					execute: {
						type: 'array',
						default: [''],
						items: {
							type: 'string',
							default: '',
						},
					},
					translateKey: {
						type: 'string',
						default: '',
					},
				},
			},
		},
	},
});

// Preserve a host's existing strengths when the controls become personal settings.
const personalEffectStrengthKeys = [
	'snrJumboVoiceEffectStrength',
	'nosSizeVoiceEffectStrength',
	'nosRokurokubiVoiceEffectStrength',
	'nosBerserkerVoiceEffectStrength',
	'nosCitrusVoiceEffectStrength',
	'nosRainbowStarEchoStrength',
	'nosVoiceJammingEffectStrength',
	'nosMegaphoneEffectStrength',
	'nosBibiriEchoStrength',
] as const;
const previousLobbyEffects = settingsStore.get('myLobbySettings');
for (const key of personalEffectStrengthKeys) {
	if (settingsStore.has(key)) continue;
	const previous = previousLobbyEffects?.[key];
	if (Number.isFinite(previous)) settingsStore.set(key, Math.min(100, Math.max(0, previous)));
}

const LEGACY_LOBBY_SETTINGS_KEY = 'localLobbySettings' as keyof ISettings;

function adoptLegacyLobbySettings(): void {
	const legacy = settingsStore.get(LEGACY_LOBBY_SETTINGS_KEY) as ILobbySettings | undefined;
	if (!legacy) return;
	settingsStore.set('myLobbySettings', legacy);
	settingsStore.delete(LEGACY_LOBBY_SETTINGS_KEY);
}

adoptLegacyLobbySettings();

const unsavedSettings = new Map<string, unknown>();

function assignPath(target: Record<string, unknown>, path: string, value: unknown): void {
	const segments = path.split('.');
	let cursor = target;
	for (let index = 0; index < segments.length - 1; index++) {
		const segment = segments[index];
		const next = cursor[segment];
		cursor[segment] = typeof next === 'object' && next !== null ? { ...(next as Record<string, unknown>) } : {};
		cursor = cursor[segment] as Record<string, unknown>;
	}
	cursor[segments[segments.length - 1]] = value;
}

export function currentSettings(): ISettings {
	if (unsavedSettings.size === 0) return settingsStore.store;
	const merged = { ...settingsStore.store } as unknown as Record<string, unknown>;
	for (const [key, value] of unsavedSettings) {
		assignPath(merged, key, value);
	}
	return merged as unknown as ISettings;
}

function broadcastSettings(): void {
	const settings = currentSettings();
	for (const win of BrowserWindow.getAllWindows()) {
		try {
			win.webContents.send('settings:changed', settings);
		} catch {
			/* empty */
		}
	}
}

export function initSettingsIpc(): void {
	ipcMain.handle('settings:get', () => currentSettings());
	ipcMain.on('settings:set', (_event, key: string, value: unknown, persist = true) => setSetting(key, value, persist));
	ipcMain.on('settings:clear', () => {
		unsavedSettings.clear();
		settingsStore.clear();
		broadcastSettings();
	});
}

export function setSetting(key: string, value: unknown, persist = true): void {
	if (persist) {
		unsavedSettings.delete(key);
		settingsStore.set(key as never, value as never);
	} else {
		unsavedSettings.set(key, value);
	}
	broadcastSettings();
}

export function setVoiceServer(serverURL: string): void {
	const previous = currentSettings();
	const serverURLs = [...new Set([defaultVoiceServerUrl, ...previous.serverURLs, previous.serverURL, serverURL])];
	settingsStore.store = { ...settingsStore.store, serverURL, serverURLs };
	unsavedSettings.delete('serverURL');
	unsavedSettings.delete('serverURLs');
	broadcastSettings();
}

export default settingsStore;
