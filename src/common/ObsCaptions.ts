export interface ObsCaptionStatus {
	state: 'ready' | 'unsupported' | 'model_missing' | 'runtime_missing' | 'source_failed' | 'recognition_failed';
	modelInstalled?: boolean;
	url?: string;
}

export interface ObsCaptionSpeaker {
	id: string;
	name: string;
	color?: string;
}

export const isCaptionColor = (color: unknown): color is string =>
	typeof color === 'string' && /^#[a-f\d]{6}$/i.test(color);

export const defaultCaptionColor = '#202020';
export const maxCaptionFontFamilyLength = 80;
export const captionFontSizes = [0, 24, 32, 40, 48, 56, 64, 80, 96];
export const captionOutlineCounts = [1, 2, 3];
export const captionOutlineWidths = Array.from({ length: 13 }, (_, width) => width);

export function captionOutlinePalette(legacyColor?: 'white' | 'black', colors?: readonly string[]): string[] {
	const defaults = legacyColor === 'black' ? ['#000000', '#ffffff', '#000000'] : ['#ffffff', '#000000', '#ffffff'];
	return defaults.map((color, index) => (isCaptionColor(colors?.[index]) ? colors[index] : color));
}

export const sharedSpeechInstaller =
	'https://github.com/kuretoshi/TanukiBCL/releases/download/v3.2.69/TanukiBCL-SharedSpeech-Setup-2.0.2.1.exe';
export const vcRuntimeDownloadPage = 'https://learn.microsoft.com/ja-jp/cpp/windows/latest-supported-vc-redist';
