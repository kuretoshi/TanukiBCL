import { nosColorHex } from '../common/NosSnapshot';
import { NosReaderUnexpectedExitError } from './nosSnapshotTracker';
export { NosReaderUnexpectedExitError } from './nosSnapshotTracker';

interface PaletteLayout {
	pid: number;
	pointerSize: number;
	arraySlot: number;
	shadowArraySlot?: number | null;
	arrayType: number;
	arrayLengthOffset: number;
	arrayDataOffset: number;
	stride: number;
	r: number;
	g: number;
	b: number;
}

const pointerValid = (value: number, pointerSize: number) =>
	Number.isSafeInteger(value) && value >= 0x10000 && value % pointerSize === 0;
export function isNosPaletteLayout(value: unknown, pid: number): value is PaletteLayout {
	if (!value || typeof value !== 'object') return false;
	const v = value as PaletteLayout;
	return (
		v.pid === pid &&
		(v.pointerSize === 4 || v.pointerSize === 8) &&
		pointerValid(v.arraySlot, v.pointerSize) &&
		(v.shadowArraySlot == null || pointerValid(v.shadowArraySlot, v.pointerSize)) &&
		pointerValid(v.arrayType, v.pointerSize) &&
		v.arrayLengthOffset === v.pointerSize &&
		Number.isInteger(v.arrayDataOffset) &&
		v.arrayDataOffset >= 8 &&
		v.arrayDataOffset <= 64 &&
		Number.isInteger(v.stride) &&
		v.stride >= 12 &&
		v.stride <= 64 &&
		[v.r, v.g, v.b].every((offset) => Number.isInteger(offset) && offset >= 0 && offset + 4 <= v.stride)
	);
}

export function readNosPalette(layout: PaletteLayout, read: (address: number, size: number) => Buffer): string[] {
	const pointer = (address: number) => {
		const bytes = read(address, layout.pointerSize);
		return layout.pointerSize === 4 ? bytes.readUInt32LE() : Number(bytes.readBigUInt64LE());
	};
	const array = pointer(layout.arraySlot);
	if (
		!pointerValid(array, layout.pointerSize) ||
		pointer(array) !== layout.arrayType ||
		read(array + layout.arrayLengthOffset, 4).readInt32LE() !== 32
	)
		throw new Error('NoS palette changed');
	const bytes = read(array + layout.arrayDataOffset, 32 * layout.stride);
	const colors = Array.from({ length: 32 }, (_, i) => {
		const values = [layout.r, layout.g, layout.b].map((offset) => bytes.readFloatLE(i * layout.stride + offset));
		if (!values.every((v) => Number.isFinite(v) && v >= 0 && v <= 1)) throw new Error('Invalid NoS palette color');
		return nosColorHex({ colorR: values[0], colorG: values[1], colorB: values[2] })!;
	});
	if (
		pointer(layout.arraySlot) !== array ||
		pointer(array) !== layout.arrayType ||
		!read(array + layout.arrayDataOffset, bytes.length).equals(bytes)
	)
		throw new Error('NoS palette changed during read');
	return colors;
}

export class NosPaletteTracker {
	private pid = -1;
	private request = 0;
	private pending = false;
	private retryAt = 0;
	private stoppedPid = -1;
	private layout?: PaletteLayout;
	constructor(private resolve: (pid: number) => Promise<unknown>) {}
	reset(): void {
		this.request++;
		this.pid = -1;
		this.pending = false;
		this.retryAt = 0;
		this.layout = undefined;
	}
	update(pid: number, read: (address: number, size: number) => Buffer, canResolve = true) {
		if (this.pid !== pid) {
			this.reset();
			this.pid = pid;
		}
		if (this.stoppedPid !== -1 && this.stoppedPid !== pid) this.stoppedPid = -1;
		if (this.stoppedPid === pid) return undefined;
		if (!this.layout && canResolve && !this.pending && Date.now() >= this.retryAt) {
			this.pending = true;
			const request = ++this.request;
			void this.resolve(pid)
				.then((layout) => {
					if (request !== this.request) return;
					if (!isNosPaletteLayout(layout, pid)) throw new Error('Unsupported NoS palette');
					this.layout = layout;
				})
				.catch((error) => {
					if (request !== this.request) return;
					if (error instanceof NosReaderUnexpectedExitError) this.stoppedPid = pid;
					else this.retryAt = Date.now() + 30000;
				})
				.finally(() => {
					if (request === this.request) this.pending = false;
				});
		}
		if (!this.layout) return undefined;
		try {
			const body = readNosPalette(this.layout, read);
			const shadow = this.layout.shadowArraySlot
				? readNosPalette({ ...this.layout, arraySlot: this.layout.shadowArraySlot }, read)
				: undefined;
			return { body, shadow };
		} catch {
			return undefined;
		}
	}
}
