import { execFile, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import { processMediaFile } from './media-processor';
import type { ShareMetadata } from './share-api';

const execute = promisify(execFile);
const ffmpeg = process.env.FFMPEG_PATH ?? 'ffmpeg';
const ffprobe = process.env.FFPROBE_PATH ?? 'ffprobe';
const mediaToolsAvailable = [ffmpeg, ffprobe].every((tool) => {
	const result = spawnSync(tool, ['-version'], { stdio: 'ignore', windowsHide: true });
	return !result.error && result.status === 0;
});

describe('media processing', () => {
	// NAS 冷启动探测工具可超过一分钟；整曲要能独立验帧，不能信任请求时长或只看文件头。
	it.skipIf(!mediaToolsAvailable)('checks indexed MP3 tracks and clips without starting ffprobe', async () => {
		const directory = await mkdtemp(join(tmpdir(), 'oh-mygo-share-mp3-'));
		try {
			const source = join(directory, 'input.mp3');
			const output = join(directory, 'full.mp3');
			await execute(ffmpeg, [
				'-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo',
				'-t', '141', '-c:a', 'libmp3lame', '-b:a', '128k', source
			]);
			const metadata: ShareMetadata = {
				title: 'Silence', artists: 'Test', sourceId: 'catalog', trackId: 'sample', quality: 'standard',
				template: 'cinema', cardSquare: false, mode: 'full', durationMs: 1, lyrics: [], selectedLineIndexes: []
			};
			vi.stubEnv('FFPROBE_PATH', join(directory, 'unavailable'));
			const result = await processMediaFile(source, output, metadata, 'audio/mpeg');
			expect(result.mimeType).toBe('audio/mpeg');
			expect(Math.abs(result.durationMs - 141_000)).toBeLessThan(60);
			const bytes = await readFile(source);
			expect((await readFile(output)).equals(bytes)).toBe(true);

			// 片段的源文件和编码结果都带索引，前后两次探测都不应启动 ffprobe。
			const clip = await processMediaFile(source, join(directory, 'clip.mp3'), {
				...metadata, mode: 'clip', durationMs: 141000, clipStartMs: 1234, clipEndMs: 4234
			}, 'audio/mpeg');
			expect(Math.abs(clip.durationMs - 3000)).toBeLessThan(60);

			// 保持索引、文件长度和首尾不变，破坏中间的帧同步字，不能直接放行。
			const middle = Math.floor(bytes.length / 2);
			bytes.fill(0, middle, middle + 1024);
			await writeFile(source, bytes);
			await expect(processMediaFile(source, join(directory, 'bad.mp3'), metadata, 'audio/mpeg')).rejects.toThrow();
		} finally {
			vi.unstubAllEnvs();
			await rm(directory, { recursive: true, force: true });
		}
	});

	// 无损整曲要保留原始字节；即使禁用 ffprobe，片段也必须只包含选区内的采样。
	it.skipIf(!mediaToolsAvailable)('measures and trims FLAC without a separate probe', async () => {
		const directory = await mkdtemp(join(tmpdir(), 'oh-mygo-share-flac-'));
		try {
			const source = join(directory, 'source.upload');
			const full = join(directory, 'full.flac');
			const clip = join(directory, 'clip.flac');
			await execute(ffmpeg, [
				'-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'anoisesrc=r=48000:d=4:s=71',
				'-c:a', 'flac', '-sample_fmt', 's32', '-f', 'flac', source
			]);
			const metadata: ShareMetadata = {
				title: 'Noise', artists: 'Test', sourceId: 'catalog', trackId: 'sample', quality: 'lossless',
				template: 'cinema', cardSquare: false, mode: 'full', durationMs: 6000, lyrics: [], selectedLineIndexes: []
			};
			vi.stubEnv('FFPROBE_PATH', join(directory, 'unavailable'));
			expect(await processMediaFile(source, full, metadata, 'audio/flac')).toEqual({ mimeType: 'audio/flac', durationMs: 4000 });
			const original = await readFile(source);
			expect((await readFile(full)).equals(original)).toBe(true);

			const range = { ...metadata, mode: 'clip' as const, clipStartMs: 1234, clipEndMs: 2345 };
			expect((await processMediaFile(source, clip, range, 'audio/flac')).durationMs).toBe(1111);
			const pcm = async (path: string) => (await execute(ffmpeg, ['-v', 'error', '-i', path, '-f', 's32le', 'pipe:1'], { encoding: 'buffer' })).stdout;
			expect((await pcm(clip)).equals((await pcm(source)).subarray(1234 * 48 * 4, 2345 * 48 * 4))).toBe(true);
			await expect(processMediaFile(source, clip, { ...range, clipEndMs: 5000 }, 'audio/flac')).rejects.toThrow('clip_range_mismatch');

			// STREAMINFO 仍完好，破坏中间帧或截断尾帧都不能直接放行。
			const damaged = Buffer.from(original);
			damaged[Math.floor(damaged.length / 2)] ^= 1;
			await writeFile(source, damaged);
			await expect(processMediaFile(source, join(directory, 'damaged.flac'), metadata, 'audio/flac')).rejects.toThrow();
			await writeFile(source, original.subarray(0, -3));
			await expect(processMediaFile(source, join(directory, 'bad.flac'), metadata, 'audio/flac')).rejects.toThrow();
		} finally {
			vi.unstubAllEnvs();
			await rm(directory, { recursive: true, force: true });
		}
	});

	it.skipIf(!mediaToolsAvailable)('stores only the requested continuous clip with its measured duration', async () => {
		const directory = await mkdtemp(join(tmpdir(), 'oh-mygo-share-media-'));
		try {
			const source = join(directory, 'source.wav');
			const output = join(directory, 'clip.wav');
			await execute(ffmpeg, [
				'-v',
				'error',
				'-nostdin',
				'-f',
				'lavfi',
				'-i',
				'sine=frequency=440:sample_rate=44100:duration=6',
				'-c:a',
				'pcm_s16le',
				source
			]);

			const metadata: ShareMetadata = {
				title: 'Blue Hour',
				artists: 'A. Example',
				sourceId: 'catalog',
				trackId: 'track-1',
				quality: 'high',
				template: 'cinema',
				cardSquare: false,
				mode: 'clip',
				durationMs: 6000,
				lyrics: [{ text: 'Selected', atMs: 2000, endMs: 3000 }],
				selectedLineIndexes: [0],
				clipStartMs: 1234,
				clipEndMs: 1344
			};
			await expect(processMediaFile(source, join(directory, 'mislabeled.mp3'), { ...metadata, mode: 'full' }, 'audio/mpeg')).rejects.toThrow('media_type_mismatch');

			vi.stubEnv('FFPROBE_PATH', join(directory, 'unavailable'));
			const full = await processMediaFile(source, join(directory, 'full.wav'), { ...metadata, mode: 'full', durationMs: 1 }, 'audio/x-wav');
			expect(full).toEqual({ mimeType: 'audio/wav', durationMs: 6000 });
			const result = await processMediaFile(source, output, metadata, 'audio/wav');
			const outputStat = await stat(output);
			expect(outputStat.size).toBeGreaterThan(0);
			expect(result.mimeType).toBe('audio/wav');
			expect(result.durationMs).toBeGreaterThanOrEqual(109);
			expect(result.durationMs).toBeLessThanOrEqual(111);
			const pcm = (path: string) => execute(ffmpeg, [
				'-v', 'error', '-i', path, '-f', 's16le', 'pipe:1'
			], { encoding: 'buffer' });
			const [original, cropped] = await Promise.all([pcm(source), pcm(output)]);
			const firstByte = Math.round(metadata.clipStartMs! * 44.1) * 2;
			const lastByte = Math.round(metadata.clipEndMs! * 44.1) * 2;
			expect(cropped.stdout).toEqual(original.stdout.subarray(firstByte, lastByte));
			const faded = join(directory, 'faded.wav');
			const fadedResult = await processMediaFile(source, faded, { ...metadata, fadeInMs: 20, fadeOutMs: 20 }, 'audio/wav');
			expect(fadedResult.durationMs).toBe(result.durationMs);
			expect((await pcm(faded)).stdout).not.toEqual(cropped.stdout);
		} finally {
			vi.unstubAllEnvs();
			await rm(directory, { recursive: true, force: true });
		}
	});
});
