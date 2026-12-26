import { randomBytes } from 'node:crypto';
import { createServer, type ServerResponse } from 'node:http';
import { defaultCaptionColor, type ObsCaptionSpeaker } from '../common/ObsCaptions';

const host = '127.0.0.1';
const page = `<!doctype html>
<html lang="ja">
<meta charset="utf-8">
<title>BetterCrewLink OBS Captions</title>
<style>
	body { background: transparent; margin: 0; }
	main { position: fixed; bottom: 8%; left: 5%; right: 5%; text-align: center;
		font: 700 clamp(22px, 4vw, 52px)/1.35 system-ui, sans-serif; }
	.line { display: grid; margin: .15em auto;
		color: ${defaultCaptionColor};
		white-space: pre-wrap; overflow-wrap: anywhere; }
	.line-text { grid-area: 1 / 1; min-width: 0; }
	.line-outline { -webkit-text-stroke: var(--outline-width) currentColor; }
	.speaker:not(:empty) { margin-inline-end: .45em; }
</style>
<main id="captions"></main>
<script>
	const captions = document.getElementById('captions');
	let previous = '';
	function captionText(name, text) {
		const content = document.createElement('span');
		content.className = 'line-text';
		if (name) {
			const speaker = document.createElement('span');
			speaker.className = 'speaker';
			speaker.textContent = name;
			content.append(speaker);
		}
		content.append(document.createTextNode(text));
		return content;
	}
	function render(state) {
		if (state === previous) return;
		const data = state ? JSON.parse(state) : { lines: [] };
		captions.style.fontFamily = data.fontFamily ? CSS.escape(data.fontFamily) + ', system-ui, sans-serif' : '';
		captions.style.fontSize = data.fontSize ? data.fontSize + 'px' : '';
		const colors = data.outlineColors ?? [data.outlineColor === 'black' ? 'black' : 'white'];
		let relativeStroke = 0;
		let pixelStroke = 0;
		const strokeWidths = colors.map((_, index) => {
			const width = data.outlineWidths?.[index];
			// Text strokes are centered on the glyph edge, so a 1px ring needs a 2px stroke.
			if (width) pixelStroke += width * 2;
			else relativeStroke += .095;
			return 'calc(' + relativeStroke.toFixed(3) + 'em + ' + pixelStroke + 'px)';
		});
		const outerStroke = strokeWidths.at(-1);
		captions.style.lineHeight = outerStroke ? 'max(1.35em, calc(1em + ' + outerStroke + '))' : '';
		captions.replaceChildren(...data.lines.map(({ name, color, text }) => {
			const line = document.createElement('div');
			line.className = 'line';
			line.style.color = color || data.textColor;
			// Lay down the widest stroke first, then cover its inner edge with the next color.
			for (let index = colors.length - 1; index >= 0; index--) {
				const outline = captionText(name, text);
				outline.classList.add('line-outline');
				outline.style.color = colors[index];
				outline.style.setProperty('--outline-width', strokeWidths[index]);
				outline.setAttribute('aria-hidden', 'true');
				line.append(outline);
			}
			line.append(captionText(name, text));
			return line;
		}));
		previous = state;
	}
	const stream = new EventSource(location.pathname + '/events');
	stream.onmessage = ({ data }) => render(data);
	stream.onerror = () => render('');
</script>`;

interface CaptionLine extends ObsCaptionSpeaker {
	text: string;
	until: number;
}

export class ObsCaptionSource {
	private port: number;
	private readonly path: string;
	private opening?: Promise<string | undefined>;
	private lines: CaptionLine[] = [];
	textColor = defaultCaptionColor;
	fontFamily = '';
	fontSize = 0;
	outlineColors = ['#ffffff'];
	outlineWidths = [0];
	maxSpeakers = 3;
	showNames = true;
	colorSpeakers = true;
	private readonly clients = new Set<ServerResponse>();
	private lastBroadcast = '';
	private expire?: ReturnType<typeof setTimeout>;
	private readonly server = createServer((request, response) => {
		response.setHeader('Cache-Control', 'no-store');
		response.setHeader('Referrer-Policy', 'no-referrer');
		response.setHeader('X-Content-Type-Options', 'nosniff');
		if (request.method !== 'GET' || request.headers.host !== `${host}:${this.port}`) {
			response.writeHead(404).end();
			return;
		}
		if (request.url === this.path) {
			response.setHeader(
				'Content-Security-Policy',
				"default-src 'none'; connect-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'"
			);
			response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(page);
			return;
		}
		if (request.url === `${this.path}/events`) {
			response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
			this.clients.add(response);
			response.once('close', () => this.clients.delete(response));
			response.write(`retry: 500\ndata: ${this.state()}\n\n`);
			return;
		}
		if (request.url === `${this.path}/captions`) {
			response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }).end(this.state());
			return;
		}
		response.writeHead(404).end();
	});

	private state(): string {
		const now = Date.now();
		const lines = this.lines
			.filter(({ until }) => until > now)
			.slice(-this.maxSpeakers)
			.map(({ name, text, color }) => ({
				name: this.showNames ? name : '',
				text,
				color: this.colorSpeakers ? color : undefined,
			}));
		return JSON.stringify({
			lines,
			textColor: this.textColor,
			fontFamily: this.fontFamily,
			fontSize: this.fontSize,
			outlineColor: this.outlineColors[0].toLowerCase() === '#000000' ? 'black' : 'white',
			outlineColors: this.outlineColors,
			outlineWidths: this.outlineWidths,
		});
	}

	publish(): void {
		const state = this.state();
		if (state === this.lastBroadcast) return;
		this.lastBroadcast = state;
		for (const client of this.clients) {
			if (!client.write(`data: ${state}\n\n`)) client.destroy();
		}
	}

	constructor(savedUrl?: string) {
		const saved = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})(\/[a-f0-9]{32})$/.exec(savedUrl ?? '');
		this.port = saved && Number(saved[1]) <= 65535 ? Number(saved[1]) : 0;
		this.path = this.port ? saved[2] : `/${randomBytes(16).toString('hex')}`;
	}

	open(): Promise<string | undefined> {
		if (this.opening) return this.opening;
		this.opening = new Promise((resolve) => {
			const failed = () => {
				this.server.off('listening', listening);
				this.opening = undefined;
				resolve(undefined);
			};
			const listening = () => {
				this.server.off('error', failed);
				const address = this.server.address();
				if (!address || typeof address === 'string') return failed();
				this.port = address.port;
				resolve(`http://${host}:${this.port}${this.path}`);
			};
			this.server.once('error', failed);
			this.server.once('listening', listening);
			this.server.listen(this.port, host);
		});
		return this.opening;
	}

	show(speaker: ObsCaptionSpeaker, text: string): void {
		const now = Date.now();
		this.lines = [
			...this.lines.filter(({ id, until }) => id !== speaker.id && until > now),
			{
				...speaker,
				text,
				until: now + 6000,
			},
		].slice(-20);
		this.publish();
		this.scheduleExpiry();
	}

	private scheduleExpiry(): void {
		clearTimeout(this.expire);
		if (!this.lines.length) return;
		this.expire = setTimeout(
			() => {
				const now = Date.now();
				this.lines = this.lines.filter(({ until }) => until > now);
				this.publish();
				this.scheduleExpiry();
			},
			Math.max(1, this.lines[0].until - Date.now())
		);
	}

	clear(): void {
		this.lines = [];
		clearTimeout(this.expire);
		this.publish();
	}

	close(): void {
		this.clear();
		this.server.close();
		this.server.closeAllConnections();
	}
}
