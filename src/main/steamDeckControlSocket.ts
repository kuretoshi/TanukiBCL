import { lstatSync, unlinkSync } from 'node:fs';
import { createConnection, createServer } from 'node:net';
import { join } from 'node:path';
import { maximumDictionaryBytes } from '../common/VoiceStoneDictionary';
import { maxVoiceServerUrlLength } from '../common/voiceServerUrl';
import { getSpeechDictionary, saveSpeechDictionary, type SpeechDictionaryContext } from './localSpeechSettings';

const dictionarySave = 'dictionary-save ';
const maximumControlLength = maxVoiceServerUrlLength + 'server \n'.length;
const maximumRequestBytes = maximumDictionaryBytes + dictionarySave.length + 1;

export function startSteamDeckControlSocket(
	getState: () => object,
	applyControl: (line: string) => boolean,
	dictionaryContext: () => SpeechDictionaryContext
): () => void {
	const uid = process.getuid?.();
	if (uid === undefined) return () => {};
	const socketPath = join('/run/user', String(uid), 'tanukibcl-controls.sock');
	const server = createServer({ allowHalfOpen: true }, (client) => {
		let request = '';
		client.setTimeout(1200, () => client.destroy());
		client.setEncoding('utf8');
		client.on('error', () => client.destroy());
		client.on('data', (data: string) => {
			request += data;
			if (Buffer.byteLength(request, 'utf8') > maximumRequestBytes) client.destroy();
		});
		client.on('end', async () => {
			const line = request.trim();
			if (line === 'dictionary-read' || line.startsWith(dictionarySave)) {
				try {
					const dictionary =
						line === 'dictionary-read'
							? await getSpeechDictionary(dictionaryContext())
							: await saveSpeechDictionary(dictionaryContext(), JSON.parse(line.slice(dictionarySave.length)));
					client.end(JSON.stringify({ ok: true, dictionary }) + '\n');
				} catch (error) {
					const message = error instanceof Error ? error.message : '辞書を操作できませんでした。';
					client.end(JSON.stringify({ ok: false, error: message }) + '\n');
				}
				return;
			}
			try {
				const ok = request.length <= maximumControlLength && (line === 'state' || applyControl(line));
				client.end(JSON.stringify(ok ? { ok, state: getState() } : { ok }) + '\n');
			} catch (error) {
				console.warn('Steam Deck control request failed:', error);
				client.end('{"ok":false}\n');
			}
		});
	});

	let stopping = false;
	let triedRecovery = false;
	server.on('error', (error: NodeJS.ErrnoException) => {
		if (stopping) return;
		if (error.code !== 'EADDRINUSE' || triedRecovery) {
			console.warn('Could not start the Steam Deck control socket:', error.message);
			return;
		}
		triedRecovery = true;
		const existing = lstatSync(socketPath, { throwIfNoEntry: false });
		if (!existing?.isSocket() || existing.uid !== uid) return;
		const probe = createConnection(socketPath);
		probe.setTimeout(1200, () => probe.destroy());
		probe.once('connect', () => probe.destroy());
		probe.once('error', (failure: NodeJS.ErrnoException) => {
			if (stopping || failure.code !== 'ECONNREFUSED') return;
			try {
				const current = lstatSync(socketPath, { throwIfNoEntry: false });
				if (current?.isSocket() && current.ino === existing.ino && current.uid === uid) unlinkSync(socketPath);
				server.listen(socketPath);
			} catch (cleanupError) {
				console.warn('Could not recover the Steam Deck control socket:', cleanupError);
			}
		});
	});
	server.listen(socketPath);

	return () => {
		stopping = true;
		if (server.listening) server.close();
		else server.once('listening', () => server.close());
	};
}
