// 已发布的桌面与 Android 模板继续保留，新卡面使用稳定标识匹配两端。
// 服务端白名单和类型都从这份清单派生，避免两处各写一遍后漂移。
const cardTemplates = [
	'minimal', 'swiss', 'magazine', 'poster',
	'vinyl', 'cd', 'polaroid', 'ticket', 'receipt', 'cassette',
	'journal', 'note', 'walkman', 'tiles', 'retro', 'chat',
	'cinema', 'cyber', 'story', 'ink', 'book', 'bamboo', 'dunhuang',
] as const;

export const SHARE_TEMPLATES = [
	...cardTemplates,
	'spotify', 'rushed', 'vertical', 'couplet', 'album-art',
	'hypnotic', 'quote', 'messy', 'brat', 'player'
] as const;

export type ShareTemplate = (typeof SHARE_TEMPLATES)[number];

// 写入和展示共用同一份能力清单；旧移动端标识只兼容不带排版块的分享。
const renderable = new Set<string>(cardTemplates);
const cardVariants: Partial<Record<ShareTemplate, readonly string[]>> = {
	note: ['', 'sticker'], retro: ['', 'pixel'], chat: ['', 'mint', 'night', 'pop', 'mono']
};

export function supportsCardVariant(template: ShareTemplate, variant: string): boolean {
	return renderable.has(template) && (cardVariants[template] ?? ['']).includes(variant);
}

export type ShareCardLayout = {
	version: 1;
	variant: string;
	palette: '' | 'light' | 'dark' | 'monochrome';
	font: '' | 'serif';
	alignment: '' | 'left';
	textSize: '' | 'small' | 'large';
	showTranslation: boolean;
	highlight?: number;
	breaks?: Array<{ line: number; positions: number[] }>;
};

export type ShareLyricWord = {
	text: string;
	startMs: number;
	endMs: number;
};

export type ShareHotComment = {
	text: string;
	author: string;
	likes: number;
};

export type ShareLyric = {
	text: string;
	translation?: string;
	atMs: number;
	endMs: number;
	selected?: boolean;
	words?: ShareLyricWord[];
	stageEndMs?: number;
};

export type ShareStagePalette = {
	background: string;
	primary: string;
	secondary: string;
	accent: string;
};

export type ShareStageTheme = {
	light: ShareStagePalette;
	dark: ShareStagePalette;
	wordColors?: Array<{ word: string; color: string }>;
	lyricsIcons?: string[];
};

// 样式参数由舞台自己定义，服务端只认形状不认字段名；值限定在可序列化的标量。
export type ShareStageTuningValue = string | number | boolean | null | ShareStageTuning;
export type ShareStageTuning = { [key: string]: ShareStageTuningValue };

export type ShareStageSnapshot = {
	stageStyle?: string;
	stageAppearance?: 'light' | 'dark';
	stageTheme?: ShareStageTheme;
	stageBg?: string;
	stageTuning?: ShareStageTuning;
	stageBgTuning?: ShareStageTuning;
};

export type ShareMetadata = ShareStageSnapshot & {
	token: string;
	title: string;
	artists: string;
	template: ShareTemplate;
	cardSquare: boolean;
	cardLayout?: ShareCardLayout;
	mode: 'full' | 'clip';
	durationMs: number;
	albumTracks?: Array<{ title: string; artists: string; durationMs: number }>;
	lyrics: ShareLyric[];
	hotComments?: ShareHotComment[];
	coverUrl?: string;
	sourceUrl?: string;
	audioUrl?: string;
	expiresAt: string;
	available: boolean;
};

export type Session = {
	sessionId: string;
	audioUrl: string;
};

export type Activity = {
	playing: boolean;
};
