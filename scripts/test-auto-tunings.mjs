import assert from 'node:assert/strict';
import {
	voiceEffectDefinitions,
	getVoiceEffectTuning,
	combineVoiceEffectTunings,
	isNeutralVoiceEffectTuning,
} from '../src/common/VoiceEffectTuning.ts';
for (const id of Object.keys(voiceEffectDefinitions)) {
	const preset = { pitch: 0, echo: 0, reverb: 0, autoPitch: true, timbre: 0 };
	const settings = { voiceEffectTunings: { [id]: preset } };
	const active = getVoiceEffectTuning(settings, id);
	assert.deepEqual(active, preset);
	assert.equal(isNeutralVoiceEffectTuning(active), false);
	const mixed = combineVoiceEffectTunings([active, { pitch: -5, reverb: 45, echo: 30 }]);
	assert.deepEqual(mixed, { ...preset, pitch: -5, reverb: 45, echo: 30 });
	assert.equal(getVoiceEffectTuning({}, id).autoPitch, undefined);
	assert.equal(getVoiceEffectTuning({ voiceEffectTunings: { [id]: { ...preset, timbre: 105 } } }, id).timbre, 100);
}
console.log('PASS automatic pitch and timbre for all 11 effect presets');
