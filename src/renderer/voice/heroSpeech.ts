import { StonePcm, stoneAudioWindow } from '../../common/VoiceStoneAudio';
import { LiveSpeechAudio } from '../../common/LiveSpeechAudio';
import {
	heardTransformation,
	shouldRecogniseSpeech,
	type SpeechPlatform,
	type HeroSpeechState,
	type HeroSpeechPlayer,
} from '../../common/HeroSpeech';
import { GameState, type AmongUsState } from '../../common/AmongUsState';
import { hasTanukiAddon } from '../../common/tanukiAddon';
import { ipcRenderer } from '../lib/electron-bridge';
import { recognisedStoneTranscript } from '../../common/VoiceStoneSpeech';
import { roomStoneDictionary, stoneDictionaryText, type VoiceStoneDictionary } from '../../common/VoiceStoneDictionary';
import { voiceStoneRecognition } from './voiceStoneRecognition';

type Message = { result?: { text?: string; partial?: string; result?: unknown } };
interface Recognizer {
	on(event: string, callback: (message: Message) => void): void;
	acceptWaveform(buffer: AudioBuffer): void;
	remove(): void;
	setWords?(enabled: boolean): void;
}
interface Model {
	KaldiRecognizer: new (rate: number) => Recognizer;
	terminate(): void;
}
interface VoskGlobal {
	createModel(url: string, logLevel: number): Promise<Model>;
}
let libraryPromise: Promise<VoskGlobal> | undefined;
function asset(name: string): string {
	return import.meta.env.DEV ? `${window.location.origin}/speech/${name}` : `app://bundle/speech/${name}`;
}
function loadLibrary(): Promise<VoskGlobal> {
	return (libraryPromise ??= new Promise((resolve, reject) => {
		const script = document.createElement('script');
		script.src = asset('vosk.js');
		script.onload = () => resolve((window as unknown as { Vosk: VoskGlobal }).Vosk);
		script.onerror = () => {
			libraryPromise = undefined;
			reject(new Error('音声認識ライブラリを読み込めませんでした。'));
		};
		document.head.appendChild(script);
	}));
}
interface Input {
	source: AudioNode;
	player: number;
	allowed: () => boolean;
}
// Protocol 2 also uses "hero" for authentication and radio tasks (IDs above one billion).
function isTransformation(job: HeroSpeechPlayer): boolean {
	return job.kind === 'hero' && job.request > 0 && job.request < 1_000_000_000;
}
interface Capture {
	player: number;
	key: string;
	session: string;
	signature: string;
	jobs: HeroSpeechPlayer[];
	recognizer: Recognizer;
	processor: ScriptProcessorNode;
	silent: GainNode;
	input: Input;
	partialAt: number;
}
export class HeroSpeech {
	private live = new Map<
		number,
		{
			key: string;
			input: Input;
			session: string;
			signature: string;
			jobs: HeroSpeechPlayer[];
			audio: LiveSpeechAudio;
			busy: boolean;
			processor: ScriptProcessorNode;
			silent: GainNode;
		}
	>();
	private needsVosk = false;
	private recordings = new Map<
		string,
		{
			job: HeroSpeechPlayer;
			session: string;
			input: Input;
			recorder: StonePcm;
			activity: LiveSpeechAudio;
			pending: number;
			warm: { at: number; samples: Float32Array }[];
			processor: ScriptProcessorNode;
			silent: GainNode;
		}
	>();
	private inputs = new Map<string, Input>();
	private captures = new Map<number, Capture>();
	private platforms = new Map<
		string,
		{ platform: SpeechPlatform; until: number; clientId?: number; delegated: boolean }
	>();
	private clientId = -1;
	private hostId = -1;
	private missingModel = false;
	private checkModelAt = 0;
	routeChanged = false;
	private handled = new Set<string>();
	private model?: Model;
	private loading = false;
	private disposed = false;
	private polling = false;
	private enabled = false;
	private host = false;
	private local = -1;
	private localStoneVisible = false;
	private lobby = '';
	private state?: HeroSpeechState;
	private dictionary: VoiceStoneDictionary = { schema: 1, entries: [] };
	private retryAt = 0;
	private timer?: ReturnType<typeof setInterval>;
	constructor(private context: AudioContext) {}
	setContext(state: AmongUsState): void {
		if (
			this.hostId !== state.hostId ||
			this.clientId !== state.clientId ||
			this.host !== state.isHost ||
			this.lobby !== state.lobbyCode ||
			state.gameState === GameState.MENU ||
			state.gameState === GameState.UNKNOWN
		) {
			for (const peer of this.platforms.values()) peer.delegated = false;
			this.routeChanged = true;
			this.hostId = state.hostId;
			this.clientId = state.clientId;
		}
		if (this.lobby !== state.lobbyCode) {
			this.platforms.clear();
			this.clear();
		}
		this.lobby = state.lobbyCode;
		this.host = state.isHost;
		for (const [key, peer] of this.platforms) {
			if (!peer.delegated) continue;
			const player = state.players.find((p) => p.clientId === peer.clientId && !p.disconnected);
			const input = this.inputs.get(key);
			if (!player || peer.until <= Date.now() || (input && input.player !== player.id)) {
				peer.delegated = false;
				if (this.host) this.routeChanged = true;
			}
		}
		// Negotiate in the lobby, before any role needs its first audio frame. A deliberate
		// opt-out still uses the installed PC's own lightweight recognizer.
		if (
			!this.host &&
			this.hostId > 0 &&
			Date.now() >= this.checkModelAt &&
			hasTanukiAddon(state) &&
			[GameState.LOBBY, GameState.TASKS, GameState.DISCUSSION].includes(state.gameState)
		) {
			this.checkModelAt = Date.now() + 3000;
			void ipcRenderer
				.invoke('VOICE_STONE_LOCAL_STATUS')
				.then((status) => {
					const missing = !!status && typeof status === 'object' && 'available' in status && status.available === false;
					if (this.disposed || missing === this.missingModel) return;
					this.missingModel = missing;
					this.routeChanged = true;
					for (const peer of this.platforms.values()) peer.delegated = false;
				})
				.catch(() => {});
		}
		const player = state.players.find((p) => p.isLocal);
		if (this.local !== (player?.id ?? -1)) voiceStoneRecognition.clear();
		this.local = player?.id ?? -1;
		this.enabled = hasTanukiAddon(state) && [GameState.TASKS, GameState.DISCUSSION].includes(state.gameState);
		this.localStoneVisible =
			this.enabled && state.gameState === GameState.TASKS && !!player && !player.isDead && !player.disconnected;
		if (!this.localStoneVisible) voiceStoneRecognition.clear();
		if (!this.enabled) {
			if (this.timer !== undefined) clearInterval(this.timer);
			this.timer = undefined;
			this.clear();
		} else if (this.timer === undefined) {
			this.timer = setInterval(() => {
				void this.poll();
			}, 200);
		}
	}
	announcement() {
		this.routeChanged = false;
		if (!this.host) return this.missingModel && this.hostId > 0 ? { speechHostId: this.hostId } : {};
		const speechAccepted: number[] = [];
		for (const [key, peer] of this.platforms) {
			if (peer.delegated && peer.until > Date.now() && peer.clientId !== undefined && this.inputs.has(key))
				speechAccepted.push(peer.clientId);
		}
		return { speechAccepted };
	}
	setPeerPlatform(key: string, platform: unknown, clientId?: number, data?: Record<string, unknown>): void {
		const delegated =
			platform === 'desktop' &&
			this.hostId > 0 &&
			clientId !== undefined &&
			clientId !== this.clientId &&
			(this.host
				? this.hostId === this.clientId && data?.speechHostId === this.clientId
				: this.missingModel &&
					clientId === this.hostId &&
					Array.isArray(data?.speechAccepted) &&
					data.speechAccepted.length <= 255 &&
					data.speechAccepted.includes(this.clientId));
		const previous = this.platforms.get(key);
		if (this.host && delegated !== !!previous?.delegated) this.routeChanged = true;
		if (platform === 'desktop' || platform === 'web' || platform === 'mobile')
			this.platforms.set(key, { platform, until: Date.now() + 6500, clientId, delegated });
		else this.platforms.delete(key);
	}
	setInput(key: string, source: AudioNode, player: number, allowed: () => boolean): void {
		const old = this.inputs.get(key);
		if (old?.source === source && old.player === player) {
			old.allowed = allowed;
			return;
		}
		this.removeCaptureForInput(key);
		this.inputs.set(key, { source, player, allowed });
		if (this.host && this.platforms.get(key)?.delegated) {
			if (old && old.player !== player) this.platforms.delete(key);
			this.routeChanged = true;
		}
	}
	removeInput(key: string): void {
		if (key === 'local') voiceStoneRecognition.clear();
		if (this.host && this.platforms.get(key)?.delegated) this.routeChanged = true;
		this.removeCaptureForInput(key);
		this.inputs.delete(key);
		this.platforms.delete(key);
	}
	private removeCaptureForInput(key: string): void {
		const input = this.inputs.get(key);
		for (const [id, capture] of this.recordings) if (capture.input === input) this.stopRecording(id);
		for (const [player, capture] of this.captures) if (capture.key === key) this.stop(player);
		for (const [player, capture] of this.live) if (capture.key === key) this.stopLive(player);
	}
	private permitted(key: string, input: Input): boolean {
		const identity = this.platforms.get(key);
		const local = key === 'local' && input.player === this.local;
		const delegated = local
			? !this.host &&
				this.missingModel &&
				!this.state?.localNeuralConfigured &&
				[...this.platforms.values()].some((p) => p.clientId === this.hostId && p.delegated && p.until > Date.now())
			: identity?.delegated === true;
		return shouldRecogniseSpeech(
			local,
			this.host,
			identity && identity.until > Date.now() ? identity.platform : undefined,
			delegated
		);
	}
	private selected(state: HeroSpeechState): HeroSpeechPlayer[] {
		return state.players.filter((job) =>
			[...this.inputs].some(([key, input]) => input.player === job.playerId && this.permitted(key, input))
		);
	}
	private async poll(): Promise<void> {
		if (this.disposed || !this.enabled || this.polling) return;
		this.polling = true;
		try {
			await this.pollCore();
		} catch (error) {
			this.clear();
			console.warn('音声認識連携を停止しました。', error);
		} finally {
			this.polling = false;
		}
	}
	private async pollCore(): Promise<void> {
		const routedPlayers = [...this.inputs].filter(([key, i]) => this.permitted(key, i)).map(([, i]) => i.player);
		const state = (await ipcRenderer.invoke('NOS_HERO_SPEECH_STATE', routedPlayers)) as HeroSpeechState | null;
		if (this.disposed || !this.enabled) return;
		if (!state) {
			this.clear();
			return;
		}
		if (this.state?.session !== state.session) this.clear();
		this.state = state;
		const selected = this.selected(state);
		const neural = state.localNeuralConfigured ? selected : [];
		const recordedJobs = neural.filter(
			(p) => p.kind === 'stone' && (p.recognizer === 'local-neural' || p.request === 0)
		);
		const jobs = selected.filter(
			(p) =>
				p.recognizer !== 'local-neural' && !(state.localNeuralConfigured && (p.kind !== 'stone' || p.request === 0))
		);
		this.dictionary = roomStoneDictionary(state.stoneDictionary);
		const localStone =
			this.localStoneVisible &&
			this.inputs.get('local')?.allowed() &&
			selected.find((p) => p.playerId === this.local && p.kind === 'stone');
		if (!localStone) {
			voiceStoneRecognition.clear();
		} else if (!(localStone.request > 0 && localStone.expires > Date.now())) {
			voiceStoneRecognition.endListening();
		} else {
			const recognizer = recordedJobs.includes(localStone) ? 'sensevoice' : jobs.includes(localStone) ? 'vosk' : null;
			if (recognizer) voiceStoneRecognition.begin(state.session, this.local, localStone.request, recognizer);
		}
		this.reconcileRecording(recordedJobs, state.session);
		this.reconcileLive(
			neural.filter((p) => p.kind !== 'stone'),
			state.session
		);
		this.needsVosk = jobs.length > 0;
		if (jobs.length) void this.ensureModel();
		else if (this.model) {
			for (const id of this.captures.keys()) this.stop(id);
			this.model.terminate();
			this.model = undefined;
		}
		ipcRenderer.send(
			'NOS_HERO_SPEECH_READY',
			state.session,
			[...new Set([...neural, ...(this.model ? jobs : [])].map((p) => p.playerId))],
			[...new Set(neural.filter((p) => p.kind === 'stone').map((p) => p.playerId))]
		);
		this.reconcile(jobs);
	}
	// Keep the next speaker's clip in the existing per-player buffer while the worker is full.
	private workerFull(): boolean {
		let count = 0;
		for (const c of this.live.values()) if (c.busy) count++;
		for (const c of this.recordings.values()) if (c.pending) count++;
		return count >= 4;
	}
	private reconcileLive(jobs: HeroSpeechPlayer[], session: string): void {
		const groups = new Map<number, HeroSpeechPlayer[]>();
		for (const job of jobs)
			if (job.request > 0 && job.expires > Date.now())
				groups.set(job.playerId, [...(groups.get(job.playerId) ?? []), job]);
		for (const [id, c] of this.live) {
			const current = groups.get(id);
			// A hero preview may finish before the normal NG pass. Only the same NG
			// request can inherit this audio. Adding a new hero always starts fresh.
			if (current?.length === 1 && current[0].kind === 'ng' && c.jobs.some(isTransformation))
				c.signature = this.signature(c.jobs.filter((j) => j.kind === 'ng'));
			if (
				!current ||
				c.session !== session ||
				c.signature !== this.signature(current) ||
				!this.permitted(c.key, c.input) ||
				!c.input.allowed()
			)
				this.stopLive(id);
			else c.jobs = current;
		}
		for (const [id, entries] of groups) {
			if (!this.live.has(id)) {
				const found = [...this.inputs].find(([key, i]) => i.player === id && this.permitted(key, i) && i.allowed());
				if (!found) continue;
				const [key, input] = found,
					processor = this.context.createScriptProcessor(2048, 1, 1),
					silent = this.context.createGain();
				silent.gain.value = 0;
				const c = {
					key,
					input,
					session,
					signature: this.signature(entries),
					jobs: entries,
					audio: new LiveSpeechAudio(),
					busy: false,
					processor,
					silent,
				};
				this.live.set(id, c);
				processor.onaudioprocess = (e) => {
					if (!this.enabled || this.state?.session !== session || !this.permitted(key, input) || !input.allowed()) {
						c.audio.reset();
						return;
					}
					const samples = e.inputBuffer.getChannelData(0);
					c.audio.append(
						samples,
						this.context.sampleRate,
						Date.now() - (samples.length * 1000) / this.context.sampleRate
					);
				};
				input.source.connect(processor);
				processor.connect(silent);
				silent.connect(this.context.destination);
			}
			const c = this.live.get(id)!;
			if (c.busy || this.workerFull()) continue;
			const clip = c.audio.takeLive(Date.now(), c.jobs.some(isTransformation));
			if (!clip) continue;
			const targets = clip.heroOnly ? c.jobs.filter(isTransformation) : c.jobs;
			c.busy = true;
			void ipcRenderer
				.invoke(
					'HERO_SPEECH_LOCAL_TRANSCRIBE',
					session,
					id,
					targets.map((j) => ({ kind: j.kind, request: j.request, partial: !clip.final && isTransformation(j) })),
					Date.now(),
					clip.wav
				)
				.catch(() => {})
				.finally(() => {
					c.busy = false;
				});
		}
	}
	private stopLive(id: number): void {
		const c = this.live.get(id);
		if (!c) return;
		this.live.delete(id);
		c.processor.onaudioprocess = null;
		try {
			c.input.source.disconnect(c.processor);
		} catch {
			/* Source already removed. */
		}
		c.processor.disconnect();
		c.silent.disconnect();
		c.audio.reset();
	}
	private reconcileRecording(jobs: HeroSpeechPlayer[], session: string): void {
		for (const [id, capture] of this.recordings) {
			const job = jobs.find((p) => `${p.playerId}|stone` === id);
			if (!job || capture.session !== session) {
				this.stopRecording(id);
				continue;
			}
			if (job.request !== capture.job.request) {
				capture.recorder = new StonePcm();
				capture.activity = new LiveSpeechAudio();
				capture.pending = 0;
				capture.job = job;
				capture.warm.forEach((chunk) => this.appendRecording(capture, chunk.samples, chunk.at));
			} else capture.job = job;
			if (!job.request || this.handled.has(this.jobKey(job))) continue;
			if (capture.pending === job.request || this.workerFull()) continue;
			if (job.recordUntil! > Date.now() && !capture.activity.ended(Date.now())) continue;
			const wav = capture.recorder.wav();
			const final = job.recordUntil! <= Date.now();
			if (final) this.handled.add(this.jobKey(job));
			if (!wav) {
				if (final && this.localStoneVisible && job.playerId === this.local)
					voiceStoneRecognition.result(session, job.playerId, job.request, 'sensevoice', '');
				continue;
			}
			capture.activity.take(Date.now());
			capture.pending = job.request;
			if (this.localStoneVisible && job.playerId === this.local)
				voiceStoneRecognition.processing(session, job.playerId, job.request);
			void ipcRenderer
				.invoke('VOICE_STONE_LOCAL_TRANSCRIBE', session, job.playerId, job.request, wav, true)
				.then((response) => {
					const result = response as { text?: unknown; word?: string; sent?: boolean } | undefined;
					const sent = response === true || result?.sent === true;
					if (sent) this.handled.add(this.jobKey(job));
					if (
						!this.disposed &&
						this.localStoneVisible &&
						capture.input.allowed() &&
						job.playerId === this.local &&
						this.state?.session === session
					) {
						if (result && typeof result.text === 'string')
							voiceStoneRecognition.result(
								session,
								job.playerId,
								job.request,
								'sensevoice',
								result.text,
								sent ? result.word : undefined
							);
						else if (!sent) voiceStoneRecognition.fail(session, job.playerId, job.request, 'sensevoice');
					}
				})
				.catch(() => {
					if (
						!this.disposed &&
						this.localStoneVisible &&
						capture.input.allowed() &&
						job.playerId === this.local &&
						this.state?.session === session
					)
						voiceStoneRecognition.fail(session, job.playerId, job.request, 'sensevoice');
				})
				.finally(() => {
					if (capture.pending === job.request) capture.pending = 0;
				});
		}
		for (const job of jobs) {
			const id = `${job.playerId}|stone`;
			if (this.recordings.has(id)) continue;
			const input = [...this.inputs].find(([key, i]) => i.player === job.playerId && this.permitted(key, i))?.[1];
			if (!input) continue;
			const processor = this.context.createScriptProcessor(2048, 1, 1),
				silent = this.context.createGain(),
				recorder = new StonePcm();
			silent.gain.value = 0;
			const capture = {
				job,
				session,
				input,
				recorder,
				activity: new LiveSpeechAudio(),
				pending: 0,
				warm: [] as { at: number; samples: Float32Array }[],
				processor,
				silent,
			};
			this.recordings.set(id, capture);
			processor.onaudioprocess = (event) => {
				if (!this.enabled || this.state?.session !== session || !input.allowed()) {
					capture.warm = [];
					if (input.player === this.local) voiceStoneRecognition.clear();
					return;
				}
				const samples = event.inputBuffer.getChannelData(0),
					at = Date.now() - (samples.length / this.context.sampleRate) * 1000;
				capture.warm.push({ at, samples: samples.slice() });
				capture.warm = capture.warm.filter((chunk) => chunk.at >= at - 1000);
				this.appendRecording(capture, samples, at);
			};
			input.source.connect(processor);
			processor.connect(silent);
			silent.connect(this.context.destination);
		}
	}
	private appendRecording(
		capture: { job: HeroSpeechPlayer; recorder: StonePcm; activity: LiveSpeechAudio },
		samples: Float32Array,
		at: number
	): void {
		const job = capture.job;
		if (!job.request || !Number.isSafeInteger(job.recordStarted) || this.handled.has(this.jobKey(job))) return;
		const window = stoneAudioWindow(samples, this.context.sampleRate, at, job.recordStarted!, job.recordUntil!);
		capture.recorder.append(window, this.context.sampleRate);
		capture.activity.append(window, this.context.sampleRate, Math.max(at, job.recordStarted!));
	}
	private stopRecording(id: string): void {
		const capture = this.recordings.get(id);
		if (!capture) return;
		this.recordings.delete(id);
		capture.processor.onaudioprocess = null;
		try {
			capture.input.source.disconnect(capture.processor);
		} catch {
			/* Input may already have been removed. */
		}
		capture.processor.disconnect();
		capture.silent.disconnect();
	}
	private async ensureModel(): Promise<void> {
		if (this.model || this.loading || Date.now() < this.retryAt) return;
		this.loading = true;
		try {
			const library = await loadLibrary();
			if (this.disposed || !this.enabled) return;
			const model = await library.createModel(asset('model-ja.tar.gz'), -1);
			if (this.disposed || !this.enabled || !this.needsVosk) {
				model.terminate();
				return;
			}
			this.model = model;
		} catch (error) {
			this.retryAt = Date.now() + 10000;
			console.warn('日本語の音声認識を準備できませんでした。', error);
		} finally {
			this.loading = false;
		}
	}
	private reconcile(jobs: HeroSpeechPlayer[]): void {
		const now = Date.now();
		const active = jobs.filter((p) => p.request > 0 && p.expires > now && !this.handled.has(this.jobKey(p)));
		const groups = new Map<number, HeroSpeechPlayer[]>();
		for (const job of active) groups.set(job.playerId, [...(groups.get(job.playerId) ?? []), job]);
		for (const [id, capture] of this.captures) {
			const current = groups.get(id);
			if (!current || this.signature(current) !== capture.signature) this.stop(id);
			else capture.jobs = current;
		}
		if (!this.model) return;
		for (const [id, entries] of groups) if (!this.captures.has(id)) this.begin(id, entries);
	}
	private jobKey(job: HeroSpeechPlayer): string {
		return `${job.playerId}|${job.kind}|${job.request}`;
	}
	private signature(jobs: HeroSpeechPlayer[]): string {
		return jobs
			.map((p) => `${this.jobKey(p)}|${p.words.join('|')}|${p.maxCharacters ?? ''}`)
			.sort()
			.join(';');
	}
	private begin(player: number, jobs: HeroSpeechPlayer[]): void {
		const found = [...this.inputs].find(
			([key, input]) => input.player === player && this.permitted(key, input) && input.allowed()
		);
		if (!found || !this.model || !this.state) return;
		const [key, input] = found;
		const recognizer = new this.model.KaldiRecognizer(this.context.sampleRate);
		if (jobs.some((job) => job.kind === 'stone')) recognizer.setWords?.(true);
		const processor = this.context.createScriptProcessor(2048, 1, 1);
		const silent = this.context.createGain();
		silent.gain.value = 0;
		const capture: Capture = {
			player,
			key,
			input,
			jobs,
			session: this.state.session,
			signature: this.signature(jobs),
			recognizer,
			processor,
			silent,
			partialAt: 0,
		};
		this.captures.set(player, capture);
		recognizer.on('result', (message) => this.accept(capture, message.result?.text, true, message.result?.result));
		recognizer.on('partialresult', (message) => this.accept(capture, message.result?.partial, false));
		processor.onaudioprocess = (event) => {
			if (!input.allowed()) {
				this.stop(player);
				return;
			}
			if (this.current(capture)) recognizer.acceptWaveform(event.inputBuffer);
		};
		input.source.connect(processor);
		processor.connect(silent);
		silent.connect(this.context.destination);
	}
	private current(capture: Capture): boolean {
		return (
			!this.disposed &&
			this.enabled &&
			this.state?.session === capture.session &&
			this.captures.get(capture.player) === capture &&
			this.permitted(capture.key, capture.input)
		);
	}
	private accept(capture: Capture, text: unknown, final: boolean, tokens?: unknown): void {
		if (!this.current(capture) || !capture.input.allowed()) return;
		for (const job of capture.jobs) this.acceptJob(capture, job, text, final, tokens);
	}
	private acceptJob(capture: Capture, job: HeroSpeechPlayer, text: unknown, final: boolean, tokens?: unknown): void {
		if (job.expires <= Date.now() || this.handled.has(this.jobKey(job))) return;
		if (job.kind === 'stone') {
			const transcript = recognisedStoneTranscript(tokens, final);
			const word =
				transcript === undefined ? undefined : stoneDictionaryText(transcript, job.maxCharacters, this.dictionary);
			if (final && this.localStoneVisible && job.playerId === this.local)
				voiceStoneRecognition.result(
					capture.session,
					job.playerId,
					job.request,
					'vosk',
					typeof text === 'string' ? text : '',
					word,
					true
				);
			if (word) {
				this.handled.add(this.jobKey(job));
				ipcRenderer.send('NOS_HERO_SPEECH_WORD', capture.session, job.playerId, job.request, job.kind, word);
			}
			return;
		}
		if (job.kind === 'ng') {
			if (final && typeof text === 'string' && text.length <= 4096)
				void ipcRenderer
					.invoke('NOS_NG_SPEECH_WORD', capture.session, job.playerId, job.request, text)
					.then((sent: unknown) => {
						if (sent === true && this.current(capture)) this.handled.add(this.jobKey(job));
					})
					.catch(() => {});
			return;
		}
		const matched = heardTransformation(text, job.words, final, this.dictionary);
		if (!matched) {
			if (job.kind === 'hero') capture.partialAt = 0;
			return;
		}
		if (!final && !isTransformation(job)) {
			if (!capture.partialAt) capture.partialAt = performance.now();
			if (performance.now() - capture.partialAt < 180) return;
		}
		this.handled.add(this.jobKey(job));
		ipcRenderer.send('NOS_HERO_SPEECH_WORD', capture.session, job.playerId, job.request, job.kind);
	}
	private stop(player: number): void {
		const capture = this.captures.get(player);
		if (!capture) return;
		this.captures.delete(player);
		capture.processor.onaudioprocess = null;
		capture.input.source.disconnect(capture.processor);
		capture.processor.disconnect();
		capture.silent.disconnect();
		capture.recognizer.remove();
	}
	private clear(): void {
		voiceStoneRecognition.clear();
		for (const id of this.live.keys()) this.stopLive(id);
		this.needsVosk = false;
		this.model?.terminate();
		this.model = undefined;
		for (const id of this.recordings.keys()) this.stopRecording(id);
		for (const player of this.captures.keys()) this.stop(player);
		this.state = undefined;
		this.dictionary = { schema: 1, entries: [] };
		this.handled.clear();
	}
	dispose(): void {
		this.disposed = true;
		ipcRenderer.send('NOS_HERO_SPEECH_STOP');
		clearInterval(this.timer);
		this.clear();
		this.inputs.clear();
		this.platforms.clear();
		this.model?.terminate();
		this.model = undefined;
	}
}
