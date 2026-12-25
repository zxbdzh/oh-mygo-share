import { execFile } from 'node:child_process';
import { copyFile, readFile, rm, stat } from 'node:fs/promises';
import { promisify } from 'node:util';
import type { MediaProcessor, ShareMetadata } from './share-api';

const execute = promisify(execFile);

function isFullMp3(metadata: ShareMetadata, mimeType: string): boolean {
	return metadata.mode === 'full' && mimeType === 'audio/mpeg';
}

let warming = false;

// 整曲 MP3 先在进程内校验，不能为它额外启动一次耗时的冷预热。
export function warmMediaProbe(metadata: ShareMetadata, mimeType: string): void {
	if (warming || isFullMp3(metadata, mimeType)) return;
	warming = true;
	execFile(
		process.env.FFPROBE_PATH ?? 'ffprobe',
		['-version'],
		{ windowsHide: true, timeout: 30_000, maxBuffer: 1024 * 1024 },
		() => {
			warming = false;
		}
	);
}

const supportedTypes: Record<string, string> = {
	'audio/aac': 'aac',
	'audio/flac': 'flac',
	'audio/mp4': 'm4a',
	'audio/mpeg': 'mp3',
	'audio/ogg': 'ogg',
	'audio/wav': 'wav',
	'audio/x-wav': 'wav'
};

const encoders: Record<string, string[]> = {
	aac: ['-c:a', 'aac', '-b:a', '256k'],
	flac: ['-c:a', 'flac'],
	m4a: ['-c:a', 'aac', '-b:a', '256k'],
	mp3: ['-c:a', 'libmp3lame', '-q:a', '2'],
	ogg: ['-c:a', 'libvorbis', '-q:a', '6'],
	wav: ['-c:a', 'pcm_s16le']
};

type ProbeResult = { format?: { duration?: string; format_name?: string }; streams?: Array<{ codec_type?: string; disposition?: { attached_pic?: number } }> };

const containerNames: Record<string, string> = { aac: 'aac', flac: 'flac', m4a: 'mp4', mp3: 'mp3', ogg: 'ogg', wav: 'wav' };

async function probeSourceDurationMs(inputPath: string, extension: string): Promise<number> {
	const source = await probe(inputPath);
	const sourceDurationMs = durationMs(source);
	if (!source.streams?.some((stream) => stream.codec_type === 'audio')) {
		throw new Error('audio_stream_missing');
	}
	if (!source.format?.format_name?.split(',').includes(containerNames[extension])) throw new Error('media_type_mismatch');
	if (source.streams.some((stream) => stream.codec_type !== 'audio' && !(stream.codec_type === 'video' && stream.disposition?.attached_pic === 1))) throw new Error('unsupported_media_stream');
	return sourceDurationMs;
}

export const processMediaFile: MediaProcessor = async (inputPath, outputPath, metadata, inputMimeType) => {
	const extension = supportedTypes[inputMimeType];
	if (!extension) throw new Error('unsupported_media_type');

	const measured = isFullMp3(metadata, inputMimeType) ? await indexedMp3DurationMs(inputPath) : undefined;
	const sourceDurationMs = measured ?? await probeSourceDurationMs(inputPath, extension);

	if (metadata.mode === 'full') {
		await copyFile(inputPath, outputPath);
		return { mimeType: inputMimeType === 'audio/x-wav' ? 'audio/wav' : inputMimeType, durationMs: sourceDurationMs };
	}

	const startMs = metadata.clipStartMs;
	const endMs = metadata.clipEndMs;
	if (startMs === undefined || endMs === undefined || endMs > sourceDurationMs + 250) {
		throw new Error('clip_range_mismatch');
	}

	const fades = [];
	if (metadata.fadeInMs) fades.push(`afade=t=in:st=0:d=${seconds(metadata.fadeInMs)}`);
	if (metadata.fadeOutMs) {
		const start = endMs - startMs - metadata.fadeOutMs;
		fades.push(`afade=t=out:st=${seconds(start)}:d=${seconds(metadata.fadeOutMs)}`);
	}
	await execute(
		process.env.FFMPEG_PATH ?? 'ffmpeg',
		[
			'-v',
			'error',
			'-nostdin',
			'-y',
			'-ss',
			seconds(startMs),
			'-i',
			inputPath,
			'-t',
			seconds(endMs - startMs),
			...(fades.length ? ['-af', fades.join(',')] : []),
			'-map',
			'0:a:0',
			'-vn',
			// 音频包直接复制会泄露边界外的采样，必须解码后精确裁剪。
			...encoders[extension],
			'-map_metadata',
			'-1',
			'-threads',
			'1',
			outputPath
		],
		// NAS 低负载机型上裁剪会明显变慢，超时按低配 ARM 处理。
		{ windowsHide: true, timeout: 15 * 60 * 1000, maxBuffer: 1024 * 1024 }
	);
	try {
		const processed = await probe(outputPath);
		const processedDurationMs = durationMs(processed);
		if (
			!processed.streams?.some((stream) => stream.codec_type === 'audio') ||
			Math.abs(processedDurationMs - (endMs - startMs)) > 100
		) {
			throw new Error('processed_clip_duration_mismatch');
		}
		return {
			mimeType: inputMimeType === 'audio/x-wav' ? 'audio/wav' : inputMimeType,
			durationMs: processedDurationMs
		};
	} catch (error) {
		await rm(outputPath, { force: true });
		throw error;
	}
};

// 只认带 Info/Xing 索引、无 CRC 的 MPEG-1 Layer III。无法完整核对时仍交给 ffprobe。
async function indexedMp3DurationMs(path: string): Promise<number | undefined> {
	// 输入已写完；限制一次读入的大小，避免大文件占用 NAS 内存或长时间阻塞事件循环。
	if ((await stat(path)).size > 16 * 1024 * 1024) return;
	const data = await readFile(path);
	let start = 0;
	if (data.toString('latin1', 0, 3) === 'ID3') {
		if (data.length < 10 || (data[3] !== 3 && data[3] !== 4) || data[4] !== 0 || data[5] !== 0) return;
		// ID3v2 长度每字节只使用低七位，不含标签头本身。
		let size = 0;
		for (const part of data.subarray(6, 10)) {
			if (part >= 128) return;
			size = size * 128 + part;
		}
		start = 10 + size;
	}

	if (start + 4 > data.length) return;
	const mono = (data[start + 3] >> 6) === 3;
	const index = start + 4 + (mono ? 17 : 32);
	if (index + 16 > data.length) return;
	const tag = data.toString('latin1', index, index + 4);
	const flags = data.readUInt32BE(index + 4);
	if ((tag !== 'Info' && tag !== 'Xing') || (flags & 3) !== 3 || flags > 15) return;
	const frames = data.readUInt32BE(index + 8);
	if (frames < 2 || data.readUInt32BE(index + 12) !== data.length - start) return;

	const kbps = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
	const rate = (data[start + 2] >> 2) & 3;
	const hz = [44100, 48000, 32000][rate];
	if (!hz) return;
	// 索引帧不计入播放时长。沿实际帧边界走到文件末尾，不能只信索引或客户端时长。
	let pos = start;
	for (let i = 0; i <= frames; i++) {
		if (pos + 4 > data.length || data[pos] !== 0xff || data[pos + 1] !== 0xfb) return;
		const format = data[pos + 2];
		const bitrate = kbps[format >> 4];
		if (!bitrate || ((format >> 2) & 3) !== rate) return;
		if (((data[pos + 3] >> 6) === 3) !== mono || (data[pos + 3] & 3) === 2) return;
		pos += Math.floor(144000 * bitrate / hz) + ((format >> 1) & 1);
	}
	if (pos !== data.length) return;
	return Math.round(frames * 1152 * 1000 / hz);
}

async function probe(path: string): Promise<ProbeResult> {
	const { stdout } = await execute(
		process.env.FFPROBE_PATH ?? 'ffprobe',
		['-v', 'error', '-show_entries', 'format=duration,format_name:stream=codec_type:stream_disposition=attached_pic', '-of', 'json', path],
		{ windowsHide: true, timeout: 180_000, maxBuffer: 1024 * 1024 }
	);
	return JSON.parse(stdout) as ProbeResult;
}

function durationMs(result: ProbeResult): number {
	const seconds = Number(result.format?.duration);
	if (!Number.isFinite(seconds) || seconds <= 0) throw new Error('invalid_audio_duration');
	return Math.round(seconds * 1000);
}

function seconds(milliseconds: number): string {
	return (milliseconds / 1000).toFixed(3);
}
