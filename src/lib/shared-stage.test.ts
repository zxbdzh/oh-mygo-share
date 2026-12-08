import { describe, expect, it } from 'vitest';
import { desktopClock, desktopLyrics, desktopScene, desktopTheme, fallbackStageTheme, sampleCoverTint } from './shared-stage';
import type { ShareMetadata } from './types';

const share = {
	token: 'stage-test', title: 'Stage test', artists: 'Artist', template: 'minimal', cardSquare: false,
	mode: 'full', durationMs: 30_000, lyrics: [], expiresAt: '', available: true
} as ShareMetadata;

describe('desktop shared stage bridge', () => {
	it('maps Flow and Folia-specific styles as stage ids without old style migration', () => {
		expect(desktopScene(share, []).mode).toBe('classic');
		expect(desktopScene({ ...share, stageStyle: '' }, []).mode).toBe('classic');
		expect(desktopScene({ ...share, stageStyle: 'partita' }, []).mode).toBe('partita');
	});

	// 舞台靠 controls 自己给字幕让位，播放条隐显必须跟着分享页走。
	it('tells the stage whether the share player chrome is visible', () => {
		expect(desktopScene(share, []).controls).toBe(true);
		expect(desktopScene(share, [], { chromeHidden: true }).controls).toBe(false);
	});

	// 舞台外观跟着作品走：背景和参数原样交给舞台，缺省时退回桌面默认。
	it('carries the shared background and stage tuning into the scene', () => {
		const tuning = { cameraSpeed: 1.2, portrait: { mirror: false } };
		const look = { ...share, stageBg: 'monet', stageTuning: tuning, stageBgTuning: { blur: 8 } };
		expect(desktopScene(look, [])).toMatchObject({ bg: 'monet', tuning, bgTuning: { blur: 8 } });
		expect(desktopScene(share, [])).not.toHaveProperty('tuning');
		expect(desktopScene(share, []).bg).toBe('latent');
	});

	it('uses seconds and desktop stage line timing fields', () => {
		expect(desktopLyrics([{ text: '你好', translation: 'Hello', atMs: 1000, endMs: 2400, stageEndMs: 2200,
			words: [{ text: '你', startMs: 1000, endMs: 1400 }] }], 'bilingual')).toEqual([{
			fullText: '你好', translation: 'Hello', startTime: 1, endTime: 2.2, sourceWordTiming: true,
			words: [{ text: '你', startTime: 1, endTime: 1.4 }]
		}]);
		expect(desktopClock(2400, true)).toEqual({ epoch: 0, pos: 2.4, media: 2.4, rate: 1, playing: true });
	});

	it('carries live spectrum bins without changing playback time and drops stale energy when paused', () => {
		const levels = Array.from({ length: 24 }, (_, bin) => bin / 23);
		expect(desktopClock(7500, true, levels)).toMatchObject({ pos: 7.5, media: 7.5, levels });
		expect(desktopClock(7500, false, levels)).not.toHaveProperty('levels');
		expect(desktopClock(7500, true, null)).not.toHaveProperty('levels');
	});

	it('maps selected language, effect intensity, and reduced motion to desktop scene fields', () => {
		const scene = desktopScene(share, [{ text: '你好', translation: 'Hello', atMs: 1000, endMs: 3000 }], {
			language: 'translation', intensity: 'gentle', reduced: true
		});
		expect(scene.lines[0]).toMatchObject({ fullText: 'Hello', sourceWordTiming: false });
		expect(scene.reduced).toBe(true);
		expect(scene.theme.animationIntensity).toBe('calm');
	});

	it('samples a 12 by 12 cover into the tint fallback and retains the default tint on failure', () => {
		const pixels = new Uint8ClampedArray(12 * 12 * 4);
		for (let index = 0; index < pixels.length; index += 4) pixels.set([200, 100, 50, 255], index);
		expect(sampleCoverTint(pixels)).toBe('#c86432');
		expect(sampleCoverTint([])).toBeUndefined();
		expect(fallbackStageTheme('light', '#c86432', 'gentle')).toMatchObject({ name: 'Oh MyGo', fontStyle: 'serif', animationIntensity: 'calm', primaryColor: '#192432', secondaryColor: '#435469' });
		// 浅色背景也按桌面契约压暗强调色，保证文字对比度。
		expect(fallbackStageTheme('light', '#c86432').accentColor).not.toBe('#c86432');
		expect(fallbackStageTheme('light')).toEqual(fallbackStageTheme('light', undefined));
	});

	it('supplies desktop theme metadata and readable AI colors', () => {
		const theme = { light: { background: '#ffffff', primary: '#111111', secondary: '#222222', accent: '#333333' },
			dark: { background: '#000000', primary: '#eeeeee', secondary: '#cccccc', accent: '#aaaaaa' },
			wordColors: [{ word: 'word', color: '#123456' }], lyricsIcons: ['Moon'] };
		const desktop = desktopTheme(theme, 'light', 'lively')!;
		expect(desktop).toMatchObject({ name: 'Oh MyGo', fontStyle: 'serif', animationIntensity: 'chaotic',
			backgroundColor: '#ffffff', primaryColor: '#111111', secondaryColor: '#222222', accentColor: '#333333', lyricsIcons: ['Moon'] });
		expect(desktop.wordColors).toEqual([{ word: 'word', color: '#123456' }]);
		expect(desktopTheme(theme, 'light')).toBeDefined();
		expect(desktopScene(share, []).theme).toEqual(fallbackStageTheme(undefined));
	});
});
