// 分享卡片模板名：前 5 个是桌面版的，已发布的分享还在用不能删；后 10 个对应 Android 端的卡片样式。
// 服务端白名单和类型都从这份清单派生，避免两处各写一遍后漂移。
export const SHARE_TEMPLATES = [
	'minimal',
	'cinema',
	'vinyl',
	'polaroid',
	'ticket',
	'spotify',
	'rushed',
	'vertical',
	'couplet',
	'album-art',
	'hypnotic',
	'quote',
	'messy',
	'brat',
	'player'
] as const;

export type ShareTemplate = (typeof SHARE_TEMPLATES)[number];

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
	mode: 'full' | 'clip';
	durationMs: number;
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
