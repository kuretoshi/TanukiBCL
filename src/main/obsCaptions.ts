import type { IpcMain } from 'electron';
import {
	captionOutlinePalette,
	isCaptionColor,
	type ObsCaptionSpeaker,
	type ObsCaptionStatus,
} from '../common/ObsCaptions';
import { IpcHandlerMessages, IpcMessages } from '../common/ipc-messages';
import { ObsCaptionSource } from './obsCaptionSource';
import { sharedSpeechRoot, sharedSpeechState, SharedSpeechWorker } from './sharedSpeech';
import settingsStore from './settingsStore';

export function registerObsCaptions(ipc: IpcMain, isMainRenderer: (id: number) => boolean) {
	const root = sharedSpeechRoot();
	const savedUrl = settingsStore.get('obsCaptionUrl');
	const source = root ? new ObsCaptionSource(savedUrl) : undefined;
	const worker = root ? new SharedSpeechWorker(root) : undefined;
	let enabled = settingsStore.get('obsCaptions');
	let includePeers = settingsStore.get('obsCaptionPeers');
	let generation = 0;
	let closed = false;

	function clear(): void {
		generation++;
		source?.clear();
	}

	function stop(): void {
		clear();
		worker?.close();
	}

	async function openSource(): Promise<string | undefined> {
		if (!source || closed) return;
		const url = await source.open();
		if (url && enabled && !closed && settingsStore.get('obsCaptionUrl') !== url) {
			settingsStore.set('obsCaptionUrl', url);
		}
		return url;
	}

	function applySettings({
		obsCaptions,
		obsCaptionPeers,
		obsCaptionMaxSpeakers,
		obsCaptionShowNames,
		obsCaptionTextColor,
		obsCaptionFontFamily,
		obsCaptionFontSize,
		obsCaptionOutlineColor,
		obsCaptionOutlineCount,
		obsCaptionOutlineColors,
		obsCaptionOutlineWidths,
		obsCaptionPlayerColors,
	}: typeof settingsStore.store) {
		if (source) {
			source.textColor = obsCaptionTextColor;
			source.fontFamily = obsCaptionFontFamily;
			source.fontSize = obsCaptionFontSize;
			source.outlineColors = captionOutlinePalette(obsCaptionOutlineColor, obsCaptionOutlineColors).slice(
				0,
				obsCaptionOutlineCount ?? 1
			);
			source.outlineWidths = source.outlineColors.map((_, index) => obsCaptionOutlineWidths?.[index] ?? 0);
			source.maxSpeakers = Number.isInteger(obsCaptionMaxSpeakers)
				? Math.min(20, Math.max(1, obsCaptionMaxSpeakers))
				: 3;
			source.showNames = obsCaptionShowNames;
			source.colorSpeakers = obsCaptionPlayerColors;
		}
		if (enabled && !obsCaptions) stop();
		else if (enabled && includePeers !== obsCaptionPeers) clear();
		else source?.publish();
		const starting = obsCaptions && !enabled;
		enabled = obsCaptions;
		includePeers = obsCaptionPeers;
		if (starting) void openSource();
	}
	applySettings(settingsStore.store);
	const unsubscribe = settingsStore.onDidAnyChange(applySettings);
	// Keep an established browser source reachable even when captions are disabled.
	if (enabled || savedUrl) void openSource();

	ipc.handle(IpcHandlerMessages.OBS_CAPTIONS_STATUS, async (): Promise<ObsCaptionStatus> => {
		const url = enabled ? await openSource() : undefined;
		const state = sharedSpeechState(root);
		const modelInstalled = state === 'ready' || state === 'runtime_missing';
		if (state !== 'ready') return { state, modelInstalled, url };
		if (enabled && !url) return { state: 'source_failed', modelInstalled };
		return { state: worker.failed ? 'recognition_failed' : 'ready', modelInstalled, url };
	});
	ipc.handle(IpcHandlerMessages.OBS_CAPTIONS_TRANSCRIBE, async (event, speaker: ObsCaptionSpeaker, wav: unknown) => {
		if (!enabled || closed || !isMainRenderer(event.sender.id) || sharedSpeechState(root) !== 'ready') return;
		if (
			!speaker ||
			typeof speaker.id !== 'string' ||
			typeof speaker.name !== 'string' ||
			(speaker.id !== 'local' && (!includePeers || !speaker.id.startsWith('peer:')))
		)
			return;
		const label = {
			id: speaker.id.slice(0, 160),
			name: speaker.name.trim().slice(0, 100),
			color: isCaptionColor(speaker.color) ? speaker.color : undefined,
		};
		const requestGeneration = generation;
		if (!(await openSource()) || requestGeneration !== generation) return;
		const text = await worker.transcribe(wav);
		if (text && requestGeneration === generation) source.show(label, text.slice(0, 240));
	});
	ipc.on(IpcMessages.OBS_CAPTIONS_CLEAR, (event) => {
		if (isMainRenderer(event.sender.id)) clear();
	});
	ipc.on(IpcMessages.OBS_CAPTIONS_CAPTURE_ACTIVE, (event, active: unknown) => {
		if (!isMainRenderer(event.sender.id)) return;
		if (active === false) stop();
		else if (active === true && enabled && !closed && sharedSpeechState(root) === 'ready') worker.prepare();
	});
	return {
		stop,
		close() {
			closed = true;
			unsubscribe();
			stop();
			source?.close();
		},
	};
}
