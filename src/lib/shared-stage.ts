import { spreadWords, type StageIntensity, type StageLanguage } from './stage';
import type { ShareLyric, ShareMetadata, ShareStageTheme, ShareStageTuning } from './types';

type DesktopLine = {
	fullText: string;
	translation?: string;
	startTime: number;
	endTime: number;
	sourceWordTiming: boolean;
	words: Array<{ text: string; startTime: number; endTime: number }>;
};
type DesktopScene = {
	epoch: number;
	seed: string;
	mode: string;
	bg: string;
	url: string;
	lang: string;
	cover: string;
	title: string;
	artist: string;
	album: string;
	duration: number;
	reduced: boolean;
	theme: ReturnType<typeof fallbackStageTheme>;
	light: boolean;
	subtitle: boolean;
	controls: boolean;
	fontScale: number;
	loading: boolean;
	lines: DesktopLine[];
	tuning?: ShareStageTuning;
	bgTuning?: ShareStageTuning;
};
type DesktopClock = { epoch: number; pos: number; media: number; rate: number; playing: boolean; levels?: number[] };

const defaultTint = [99, 119, 162] as const;
const parseColor = (hex: string): [number, number, number] => [1, 3, 5].map((index) => Number.parseInt(hex.slice(index, index + 2), 16)) as [number, number, number];
const color = (rgb: readonly number[]) => `#${rgb.map((value) => Math.round(value).toString(16).padStart(2, '0')).join('')}`;
const mix = (from: readonly number[], to: readonly number[], weight: number): [number, number, number] => from.map((value, index) => value * (1 - weight) + to[index] * weight) as [number, number, number];

const luminance = (rgb: readonly number[]) => rgb.reduce((sum, value, index) => {
	const channel = value / 255;
	return sum + (channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4) * [0.2126, 0.7152, 0.0722][index];
}, 0);

// 与桌面端一致，按实际背景亮度把前景逐步推向黑或白，直到达到 4.5:1。
function readableOn(background: readonly number[], foreground: [number, number, number]): [number, number, number] {
	const bg = luminance(background);
	const target: [number, number, number] = bg > .179 ? [0, 0, 0] : [255, 255, 255];
	while ((Math.max(bg, luminance(foreground)) + .05) / (Math.min(bg, luminance(foreground)) + .05) < 4.5) {
		const next = mix(foreground, target, .16);
		if (next.every((value, index) => value === foreground[index])) return target;
		foreground = next;
	}
	return foreground;
}

// 与本地舞台一致，对 12×12 像素取算术均值作为封面 tint。
export function sampleCoverTint(pixels: ArrayLike<number>): string | undefined {
	if (pixels.length !== 12 * 12 * 4) return undefined;
	const mean = [0, 0, 0];
	for (let index = 0; index < pixels.length; index += 4) {
		for (let channel = 0; channel < 3; channel++) mean[channel] += pixels[index + channel] / 144;
	}
	return color(mean);
}

export function fallbackStageTheme(appearance: 'light' | 'dark' | undefined, sampledTint?: string, intensity: StageIntensity = 'standard') {
	const tint = sampledTint ? parseColor(sampledTint) : [...defaultTint];
	const pale = [255, 255, 255];
	const dark = appearance !== 'light';
	const palette = dark
		? { backgroundColor: color(mix(tint, parseColor('#080c16'), .86)), primaryColor: '#f0f1ef', secondaryColor: '#c6ceda', accentColor: color(mix(tint, parseColor('#ffdf98'), .55)) }
		: { backgroundColor: color(mix(tint, pale, .89)), primaryColor: '#192432', secondaryColor: '#435469', accentColor: color(tint) };
	const background = parseColor(palette.backgroundColor);
	return {
		name: 'Oh MyGo', fontStyle: 'serif', animationIntensity: intensity === 'gentle' ? 'calm' : intensity === 'lively' ? 'chaotic' : 'normal',
		...palette,
		primaryColor: color(readableOn(background, parseColor(palette.primaryColor))),
		secondaryColor: color(readableOn(background, parseColor(palette.secondaryColor))),
		accentColor: color(readableOn(background, parseColor(palette.accentColor)))
	};
}

// Folia 将桌面空样式 ID（经典 Flow）注册为 classic，不是旧样式迁移。
export function desktopTheme(theme: ShareStageTheme | undefined, appearance: 'light' | 'dark' | undefined, intensity: StageIntensity = 'standard') {
	const palette = theme?.[appearance ?? 'dark'];
	if (!palette) return undefined;
	const background = parseColor(palette.background);
	return {
		name: 'Oh MyGo', fontStyle: 'serif', animationIntensity: intensity === 'gentle' ? 'calm' : intensity === 'lively' ? 'chaotic' : 'normal',
		backgroundColor: palette.background,
		primaryColor: color(readableOn(background, parseColor(palette.primary))),
		secondaryColor: color(readableOn(background, parseColor(palette.secondary))),
		accentColor: color(readableOn(background, parseColor(palette.accent))),
		...(theme.wordColors ? { wordColors: theme.wordColors.map((word) => ({ ...word, color: color(readableOn(background, parseColor(word.color))) })) } : {}),
		...(theme.lyricsIcons ? { lyricsIcons: theme.lyricsIcons } : {})
	};
}

export function desktopLyrics(lyrics: ShareLyric[], language: StageLanguage = 'bilingual'): DesktopLine[] {
	return lyrics.map((line) => {
		const translated = language === 'translation' && Boolean(line.translation?.trim());
		const text = translated ? line.translation!.trim() : line.text;
		const endMs = line.stageEndMs ?? line.endMs;
		return {
			fullText: text,
			...(language === 'bilingual' && line.translation ? { translation: line.translation } : {}),
			startTime: line.atMs / 1000,
			endTime: endMs / 1000,
			sourceWordTiming: !translated && Boolean(line.words?.length),
			words: (translated || !line.words?.length ? spreadWords(text, line.atMs, endMs) : line.words).map((word) => ({ text: word.text, startTime: word.startMs / 1000, endTime: word.endMs / 1000 }))
		};
	});
}

export function desktopScene(share: ShareMetadata, lyrics: ShareLyric[], options: { intensity?: StageIntensity; language?: StageLanguage; reduced?: boolean; sampledTint?: string; chromeHidden?: boolean } = {}): DesktopScene {
	return {
		epoch: 0,
		seed: share.token,
		mode: share.stageStyle === '' ? 'classic' : share.stageStyle ?? 'classic',
		// 背景跟着创作者的选择走；没有就沿用桌面默认的 latent。
		bg: share.stageBg ?? 'latent',
		url: '',
		lang: 'zh-CN',
		cover: share.coverUrl ?? '',
		title: share.title,
		artist: share.artists,
		album: '',
		duration: share.durationMs / 1000,
		reduced: options.reduced ?? false,
		theme: desktopTheme(share.stageTheme, share.stageAppearance, options.intensity) ?? fallbackStageTheme(share.stageAppearance, options.sampledTint, options.intensity),
		light: share.stageAppearance === 'light',
		subtitle: true,
		// 新版舞台用 scene.controls 表示是否显示播放条，取代了旧的 setPlayerChrome。
		controls: !options.chromeHidden,
		fontScale: 1,
		loading: false,
		lines: desktopLyrics(lyrics, options.language),
		// 参数原样交给舞台：它自己按样式默认值补齐缺字段，服务端已守住形状。
		...(share.stageTuning ? { tuning: share.stageTuning } : {}),
		...(share.stageBgTuning ? { bgTuning: share.stageBgTuning } : {})
	};
}

export function desktopClock(currentTimeMs: number, playing: boolean, levels?: number[] | null): DesktopClock {
	const pos = currentTimeMs / 1000;
	return { epoch: 0, pos, media: pos, rate: 1, playing, ...(playing && levels ? { levels } : {}) };
}
