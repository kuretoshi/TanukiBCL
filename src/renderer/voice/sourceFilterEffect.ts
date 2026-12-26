import { disconnectBerserkerEffect, type BerserkerEffect } from './berserkerEffect';
import { registerAutoPitchProcessor } from './autoPitchProcessor';
import { registerSourceFilterProcessor } from './sourceFilterProcessor';
import { disconnectVoiceDisguiseEffect, type VoiceDisguiseEffect } from '../voiceEffect';
import type { TunedVoiceEffect } from './tunedVoiceEffect';

export interface SourceFilterParameters {
	pitch: number;
	formant: number;
	squash: number;
}

export interface SourceFilterEffect {
	kind: 'source-filter';
	input: GainNode;
	output: GainNode;
	node: AudioWorkletNode;
	filter?: BiquadFilterNode;
	dry: GainNode;
	wet: GainNode;
}

const registrations = new WeakMap<BaseAudioContext, Promise<void>>();
export function prepareSourceFilter(context: BaseAudioContext): Promise<void> {
	let ready = registrations.get(context);
	if (!ready) {
		ready = (async () => {
			const url = URL.createObjectURL(
				new Blob([`(${registerSourceFilterProcessor.toString()})();(${registerAutoPitchProcessor.toString()})();`], {
					type: 'text/javascript',
				})
			);
			try {
				await context.audioWorklet.addModule(url);
			} finally {
				URL.revokeObjectURL(url);
			}
		})();
		registrations.set(context, ready);
	}
	return ready;
}

export function createAutoPitchEffect(context: AudioContext, strength = 100, timbre = 70): SourceFilterEffect {
	const input = context.createGain(),
		output = context.createGain();
	const wet = context.createGain(),
		dry = context.createGain();
	const filter = context.createBiquadFilter();
	const node = new AudioWorkletNode(context, 'disguise-auto-pitch', {
		channelCount: 2,
		channelCountMode: 'clamped-max',
	});
	filter.type = 'bandpass';
	filter.frequency.value = 1050;
	filter.Q.value = 0.9;
	input.connect(dry).connect(output);
	input.connect(node).connect(filter).connect(wet).connect(output);
	const effect: SourceFilterEffect = { kind: 'source-filter', input, output, dry, wet, node, filter };
	updateAutoPitchStrength(effect, strength, timbre);
	return effect;
}

export function updateAutoPitchStrength(effect: SourceFilterEffect, strength: number, timbre = 70) {
	const amount = Math.min(100, Math.max(0, strength)) / 100;
	effect.dry.gain.value = 1 - amount;
	effect.wet.gain.value = amount * 1.45;
	const param = effect.node.parameters.get('timbre');
	if (param) param.value = Math.min(100, Math.max(0, timbre)) / 100;
}

export function createSourceFilterEffect(context: AudioContext): SourceFilterEffect {
	const input = context.createGain(),
		output = context.createGain(),
		dry = context.createGain(),
		wet = context.createGain();
	const node = new AudioWorkletNode(context, 'nos-source-filter', {
		numberOfInputs: 1,
		numberOfOutputs: 1,
		outputChannelCount: [1],
		channelCount: 1,
		channelCountMode: 'explicit',
	});
	input.connect(node);
	input.connect(dry);
	dry.connect(output);
	node.connect(wet);
	wet.connect(output);
	// The STFT has a 2048-sample startup window. Keep speech on the dry path
	// until that window is full, then crossfade instead of replacing it with silence.
	const ready = context.currentTime + 2048 / context.sampleRate;
	dry.gain.setValueAtTime(1, ready);
	dry.gain.linearRampToValueAtTime(0, ready + 0.01);
	wet.gain.setValueAtTime(0, context.currentTime);
	wet.gain.setValueAtTime(0, ready);
	wet.gain.linearRampToValueAtTime(1, ready + 0.01);
	return { kind: 'source-filter', input, output, node, dry, wet };
}

export function updateSourceFilterEffect(effect: SourceFilterEffect, parameters: SourceFilterParameters) {
	for (const [name, value] of Object.entries(parameters)) {
		const param = effect.node.parameters.get(name);
		if (param) param.value = value;
	}
}

export type VoiceProcessingEffect = SourceFilterEffect | VoiceDisguiseEffect | BerserkerEffect | TunedVoiceEffect;

export function disconnectProcessingEffect(effect: VoiceProcessingEffect) {
	if ('kind' in effect && effect.kind === 'tuned') {
		effect.disconnect();
	} else if ('kind' in effect && effect.kind === 'berserker') {
		disconnectBerserkerEffect(effect);
	} else if ('kind' in effect) {
		effect.node.port.postMessage('stop');
		effect.node.port.close();
		effect.input.disconnect();
		effect.node.disconnect();
		effect.filter?.disconnect();
		effect.dry.disconnect();
		effect.wet.disconnect();
		effect.output.disconnect();
	} else disconnectVoiceDisguiseEffect(effect);
}
