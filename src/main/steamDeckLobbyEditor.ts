import { randomUUID } from 'node:crypto';
import { GameState } from '../common/AmongUsState';
import type { ILobbySettings } from '../common/ISettings';
import { lobbyLanguages } from '../common/lobbyLanguages';
import { changeNosFixerMode } from '../common/NosFixerSettings';
import { RADIO_ONLY_BACKUP_KEYS, RADIO_ONLY_FORCED_SETTINGS } from '../common/radioOnlySettings';
import { steamDeckLobby, type LobbyEdit, type SteamDeckVoiceState } from '../common/steamDeckLobby';
import { setTohGhostRole } from '../common/TohGhostRoles';
import type { SpeechDictionaryContext } from './localSpeechSettings';
import settingsStore, { currentSettings, setSetting } from './settingsStore';

function changeField(field: LobbyEdit, input: unknown): Partial<ILobbySettings> | undefined {
	if (field.locked) return;
	const { key } = field;
	switch (key) {
		case 'maxDistance':
			if (typeof input === 'number' && input >= 1 && input <= 10 && Number.isInteger(input * 10)) {
				return { maxDistance: input };
			}
			return;
		case 'nosGluttonySwallowVoice':
			if (input === 'mute' || input === 'quiet' || input === 'normal') return { nosGluttonySwallowVoice: input };
			return;
		case 'publicLobby_language':
			if (typeof input === 'string' && lobbyLanguages.some((code) => code === input))
				return { publicLobby_language: input };
			return;
		case 'publicLobby_title':
			if (typeof input === 'string' && input.length <= 128 && !/[\r\n\0]/u.test(input))
				return { publicLobby_title: input };
			return;
	}
	if (typeof field.value !== 'boolean' || typeof input !== 'boolean') return;
	if (key === 'deadOnly') return { deadOnly: input, meetingGhostOnly: false };
	if (key === 'meetingGhostOnly') return { meetingGhostOnly: input, deadOnly: false };
	if (key === 'nosFixerJammingLowpass') return changeNosFixerMode('lowpass', input);
	if (key === 'nosFixerJammingVoiceBlock') return changeNosFixerMode('block', input);
	if (key === 'impostorRadioOnlyMode') {
		if (input === field.value) return;
		if (input) return RADIO_ONLY_FORCED_SETTINGS;
		return { ...currentSettings().deckRadioOnlyBackup, impostorRadioOnlyMode: false };
	}
	return { [key]: input };
}

export function createLobbyEditor() {
	// Bind queued edits to one host session without revealing a hidden lobby code.
	let room: string | undefined;
	let id: string | undefined;
	function session({ pid, state }: SpeechDictionaryContext) {
		const current =
			state?.gameState === GameState.LOBBY &&
			state.isHost === true &&
			state.hostId > 0 &&
			state.clientId === state.hostId &&
			state.lobbyCode &&
			state.lobbyCode !== 'MENU'
				? JSON.stringify([pid, state.lobbyCode, state.clientId])
				: undefined;
		if (current !== room) {
			room = current;
			id = current ? randomUUID() : undefined;
		}
		return id;
	}

	function apply(context: SpeechDictionaryContext, voice: SteamDeckVoiceState, payload: string): boolean {
		const active = session(context);
		if (!active) return false;
		let args: unknown;
		try {
			args = JSON.parse(payload);
		} catch {
			return false;
		}
		if (!Array.isArray(args) || args.length !== 3 || args[0] !== active || typeof args[1] !== 'string') return false;
		const [, key, input] = args;
		const settings = currentSettings();
		const mine = settings.myLobbySettings;
		// Rebuild the allowed controls from the current game, including MOD and radio-only restrictions.
		const lobby = steamDeckLobby(context.state, settings, voice, active);
		let patch: Partial<ILobbySettings> | undefined;
		if (key.startsWith('role:') && lobby.roleGroups && typeof input === 'boolean') {
			patch = setTohGhostRole(mine, key.slice(5), input, context.state?.tohRoleCatalog ?? []);
		} else {
			const field = lobby.groups.flatMap((group) => group.rows).find((row) => row.edit?.key === key)?.edit;
			if (field) patch = changeField(field, input);
		}
		if (!patch || !Object.keys(patch).length) return false;
		if (key === 'impostorRadioOnlyMode' && input) {
			// The backup is personal and must never be sent to peers with the lobby settings.
			settingsStore.set('deckRadioOnlyBackup', Object.fromEntries(RADIO_ONLY_BACKUP_KEYS.map((k) => [k, mine[k]])));
		}
		setSetting('myLobbySettings', { ...mine, ...patch });
		if (key === 'impostorRadioOnlyMode' && !input) settingsStore.delete('deckRadioOnlyBackup');
		return true;
	}

	return { session, apply };
}
