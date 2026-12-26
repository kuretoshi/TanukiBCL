import { GameState, type AmongUsState } from './AmongUsState';
import { hasTanukiAddon } from './tanukiAddon';

export interface HeroTransformState {
	playerId: number;
	kind: 'super' | 'evil';
	lowpass?: boolean;
}

export function validHeroTransform(value: unknown): value is HeroTransformState {
	if (!value || typeof value !== 'object') return false;
	const entry = value as HeroTransformState;
	return (
		Number.isInteger(entry.playerId) &&
		entry.playerId >= 0 &&
		entry.playerId <= 255 &&
		(entry.kind === 'super' || entry.kind === 'evil') &&
		(entry.lowpass === undefined || typeof entry.lowpass === 'boolean')
	);
}

export function heroTransformFor(state: AmongUsState, playerId: number): HeroTransformState | undefined {
	if (state.gameState !== GameState.TASKS || !hasTanukiAddon(state) || !Array.isArray(state.nosHeroTransforms)) return;
	return state.nosHeroTransforms.find((entry) => validHeroTransform(entry) && entry.playerId === playerId);
}

export function isHeroTransformed(state: AmongUsState, playerId: number): boolean {
	return heroTransformFor(state, playerId) !== undefined;
}
