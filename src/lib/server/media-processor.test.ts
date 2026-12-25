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
	it.skipIf(!mediaToolsAvailable)('checks an indexed full MP3 without starting ffprobe', async () => {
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
			await rm(directory, { recursive: true, force: true });
		}
	});
});
