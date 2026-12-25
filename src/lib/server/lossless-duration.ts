import { open, type FileHandle } from 'node:fs/promises';

// 只走能从文件本身核对时长的子集。其他布局交回 ffprobe，读盘失败则直接报错。
export async function losslessDurationMs(path: string, extension: string): Promise<number | undefined> {
	if (extension !== 'flac' && extension !== 'wav') return;
	const file = await open(path, 'r');
	try {
		const { size } = await file.stat();
		const buffer = Buffer.alloc(Math.min(size, 64 * 1024));
		const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
		const header = buffer.subarray(0, bytesRead);
		if (extension === 'wav') return wavDurationMs(header, size);
		return await flacDurationMs(file, header, size);
	} finally {
		await file.close();
	}
}

function wavDurationMs(data: Buffer, size: number): number | undefined {
	if (data.length < 44 || data.toString('latin1', 0, 4) !== 'RIFF' || data.readUInt32LE(4) + 8 !== size ||
		data.toString('latin1', 8, 16) !== 'WAVEfmt ' || data.readUInt32LE(16) !== 16 || data.readUInt16LE(20) !== 1) return;
	const channels = data.readUInt16LE(22);
	const hz = data.readUInt32LE(24);
	const bits = data.readUInt16LE(34);
	const stride = channels * bits / 8;
	if (channels < 1 || channels > 2 || !hz || ![8, 16, 24, 32].includes(bits) ||
		data.readUInt16LE(32) !== stride || data.readUInt32LE(28) !== hz * stride) return;

	// RIFF 的奇数长度块有一个对齐字节，不能把它或 INFO 标签算进采样。
	for (let offset = 36; offset + 8 <= data.length;) {
		const type = data.toString('latin1', offset, offset + 4);
		const bytes = data.readUInt32LE(offset + 4);
		offset += 8 + bytes + (bytes & 1);
		if (type === 'data') {
			if (offset !== size || !bytes || bytes % stride !== 0) return;
			return Math.round(bytes * 1000 / (stride * hz));
		}
		if (type !== 'LIST' && type !== 'JUNK') return;
	}
}

// RFC 9639 §9.3：含末尾校验字在内，完整 FLAC 帧的 CRC-16 余数应为零。
const crc16 = Uint16Array.from({ length: 256 }, (_, i) => {
	let value = i << 8;
	for (let bit = 0; bit < 8; bit++) value = (value << 1) ^ (value & 0x8000 ? 0x8005 : 0);
	return value;
});

function flacFrameSamples(frame: Buffer, index: number, hz: number): number | undefined {
	if (frame.length < 8 || frame.readUInt16BE(0) !== 0xfff8 || (frame[3] & 1) || (frame[3] >> 4) > 10) return;
	const rate = frame[2] & 15;
	if (rate && [0, 88200, 176400, 192000, 8000, 16000, 22050, 24000, 32000, 44100, 48000, 96000][rate] !== hz) return;
	// 固定块的帧号按 UTF-8 形式编码；由预期序号确定长度，拒绝非最短编码。
	if (index >= 0x200000) return;
	const length = index < 0x80 ? 1 : index < 0x800 ? 2 : index < 0x10000 ? 3 : 4;
	const mask = 127 >> (length === 1 ? 0 : length);
	if ((frame[4] & ~mask) !== [0, 0, 0xc0, 0xe0, 0xf0][length]) return;
	let number = frame[4] & mask;
	for (let i = 1; i < length; i++) {
		const next = frame[4 + i];
		if ((next & 192) !== 128) return;
		number = number * 64 + (next & 63);
	}
	if (number !== index) return;
	const code = frame[2] >> 4;
	if (code === 0) return;
	if (code === 1) return 192;
	if (code <= 5) return 576 << (code - 2);
	if (code >= 8) return 256 << (code - 8);
	if (frame.length < 4 + length + 2) return;
	return 1 + frame.readUIntBE(4 + length, code === 6 ? 1 : 2);
}

async function flacDurationMs(file: FileHandle, header: Buffer, size: number): Promise<number | undefined> {
	if (header.length < 42 || header.toString('latin1', 0, 4) !== 'fLaC' || (header[4] & 127) !== 0 || header.readUIntBE(5, 3) !== 34) return;
	const block = header.readUInt16BE(8);
	const minFrame = header.readUIntBE(12, 3);
	const maxFrame = header.readUIntBE(15, 3);
	const hz = header.readUIntBE(18, 3) >> 4;
	const samples = header.readUIntBE(21, 5) % 2 ** 36;
	if (!hz || !samples || block < 16 || block !== header.readUInt16BE(10)) return;
	if (minFrame < 8 || minFrame > maxFrame || maxFrame > 128 * 1024) return;

	// 封面可能很大，按元数据块的长度跳到下一块，不读入整张图片。
	let offset = 42;
	let last = header[4] & 128;
	for (let i = 0; !last; i++) {
		if (i >= 64 || offset + 4 > size) return;
		const tag = offset + 4 <= header.length ? header.subarray(offset, offset + 4) : Buffer.alloc(4);
		if (offset + 4 > header.length && (await file.read(tag, 0, 4, offset)).bytesRead !== 4) return;
		if (![1, 3, 4, 5, 6].includes(tag[0] & 127)) return;
		last = tag[0] & 128;
		offset += 4 + tag.readUIntBE(1, 3);
	}
	const count = Math.ceil(samples / block);
	if (size - offset < count * minFrame || size - offset > count * maxFrame) return;

	// 每次只校验一个窗口，逐帧对齐并核对尾帧的采样数，不能只信 STREAMINFO。
	const buffer = Buffer.alloc(Math.min(size - offset, 512 * 1024));
	let window = buffer.subarray(0, 0);
	for (let index = 0; index < count; index++) {
		if (window.length < Math.min(maxFrame + 2, size - offset)) {
			const { bytesRead } = await file.read(buffer, 0, buffer.length, offset);
			window = buffer.subarray(0, bytesRead);
		}
		if (flacFrameSamples(window, index, hz) !== Math.min(block, samples - index * block)) return;
		let crc = 0;
		let end = 0;
		while (end < maxFrame && end < window.length) {
			crc = ((crc << 8) ^ crc16[(crc >> 8) ^ window[end++]]) & 0xffff;
			if (!crc && end >= minFrame && (offset + end === size || (window[end] === 0xff && window[end + 1] === 0xf8))) break;
		}
		if (crc || end < minFrame) return;
		offset += end;
		window = window.subarray(end);
	}
	if (offset === size) return Math.round(samples * 1000 / hz);
}
