import { createRequire } from 'node:module';
import { join } from 'node:path';
import { validStoneWav } from './voiceStoneAudio';

const root = process.argv[2];
const modelRoot = process.argv[3] || root;
const { OfflineRecognizer, Vad } = createRequire(import.meta.url)(join(root, 'runtime/node_modules/sherpa-onnx-node'));
const sampleRate = 16000;
const windowSize = 512;
let recognizer: InstanceType<typeof OfflineRecognizer> | undefined;
let vad: InstanceType<typeof Vad> | undefined;

function speechRanges(samples: Float32Array): { start: number; end: number }[] {
	vad ??= new Vad(
		{
			sampleRate,
			numThreads: 1,
			provider: 'cpu',
			sileroVad: {
				model: join(root, 'silero_vad.onnx'),
				threshold: 0.45,
				minSilenceDuration: 0.35,
				minSpeechDuration: 0.1,
				windowSize,
				maxSpeechDuration: 10,
			},
		},
		12
	);
	vad.reset();
	for (let index = 0; index < samples.length; index += windowSize) {
		vad.acceptWaveform(samples.subarray(index, index + windowSize));
	}
	vad.flush();
	const ranges: { start: number; end: number }[] = [];
	while (!vad.isEmpty()) {
		const speech = vad.front(false);
		const start = Math.max(0, speech.start - 3200);
		const end = Math.min(samples.length, speech.start + speech.samples.length + 2400);
		const previous = ranges.at(-1);
		if (end > start) {
			if (previous && previous.end >= start) previous.end = Math.max(previous.end, end);
			else ranges.push({ start, end });
		}
		vad.pop();
	}
	return ranges;
}

function recognise(samples: Float32Array): string {
	recognizer ??= new OfflineRecognizer({
		featConfig: { sampleRate, featureDim: 80 },
		modelConfig: {
			senseVoice: { model: join(modelRoot, 'sensevoice/model.int8.onnx'), language: 'ja', useItn: 0 },
			tokens: join(root, 'sensevoice/tokens.txt'),
			numThreads: 1,
			provider: 'cpu',
		},
		decodingMethod: 'greedy_search',
		maxActivePaths: 4,
	});
	const stream = recognizer.createStream();
	stream.acceptWaveform({ samples, sampleRate });
	recognizer.decode(stream);
	return recognizer.getResult(stream).text;
}

function handle(line: string): { id?: string; text?: string; error?: string } {
	let id: string | undefined;
	try {
		const request = JSON.parse(line);
		if (typeof request?.id !== 'string' || request.id.length > 160) return { error: 'id' };
		id = request.id;
		if (!Number.isInteger(request.maximum) || request.maximum < 1 || request.maximum > 12)
			return { id, error: 'maximum' };
		if (typeof request.wav !== 'string' || request.wav.length > 426728) return { id, error: 'audio_size' };
		const wav = Buffer.from(request.wav, 'base64');
		if (!validStoneWav(wav)) return { id, error: 'audio_format' };
		const samples = new Float32Array((wav.length - 44) / 2);
		let energy = 0;
		for (let index = 0; index < samples.length; index++) {
			const sample = wav.readInt16LE(44 + index * 2) / 32768;
			samples[index] = sample;
			energy += sample * sample;
		}
		if (energy / samples.length < 0.000001) return { id, text: '' };
		const text = speechRanges(samples)
			.map(({ start, end }) => recognise(samples.subarray(start, end)))
			.join(' ');
		return text.length <= 4096 ? { id, text } : { id, error: 'response_size' };
	} catch {
		return { id, error: 'inference' };
	}
}

let buffer = '';
const maxRequestLength = 440000;
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk: string) => {
	buffer += chunk;
	let end: number;
	while ((end = buffer.indexOf('\n')) !== -1) {
		if (end >= maxRequestLength) process.exit(1);
		process.stdout.write(JSON.stringify(handle(buffer.slice(0, end))) + '\n');
		buffer = buffer.slice(end + 1);
	}
	if (buffer.length >= maxRequestLength) process.exit(1);
});
