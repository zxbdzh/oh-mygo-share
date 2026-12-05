// 微信 PC OpenSDK 的 shareLink 需要页面自己给出标题、描述、缩略图和落地链接。
// 这里把分享快照换算成卡片字段，路由只负责渲染和调 SDK。

export type WeChatCardInput = {
	title: string;
	artists: string;
	/** 分享者选择的原曲页面；来源异常或本机地址时回退在线听歌页。 */
	sourceUrl?: string;
	onlineUrl: string;
	coverUrl?: string;
	origin: string;
	/** 桌面分享面板传入的卡片链接目标：online（默认）或 source。 */
	target?: string | null;
};

export type WeChatCard = {
	target: 'online' | 'source';
	shareUrl: string;
	title: string;
	description: string;
	thumbnailUrl: string;
};

// 微信对卡片标题和描述按 UTF-8 字节数限长，中文一个字三字节。
const titleMaxBytes = 512;
const descriptionMaxBytes = 1024;
const fallbackThumbnailPath = '/wechat-thumb.png';

export function wechatCard(input: WeChatCardInput): WeChatCard {
	const target = input.target === 'source' ? 'source' : 'online';
	// 选原曲时优先原曲；没有可用公网地址就回退在线链接，避免发出打不开的卡片。
	const shareUrl =
		target === 'source' && publicHttpUrl(input.sourceUrl) ? input.sourceUrl! : input.onlineUrl;

	return {
		target,
		shareUrl,
		title: truncateUtf8(`${input.title} - ${input.artists}`, titleMaxBytes),
		description: truncateUtf8(`${input.artists} · 来自 myMusic`, descriptionMaxBytes),
		thumbnailUrl: absoluteUrl(input.coverUrl ?? fallbackThumbnailPath, input.origin)
	};
}

function publicHttpUrl(value: string | undefined): string | undefined {
	if (!value) return undefined;
	try {
		const url = new URL(value);
		if (
			(url.protocol !== 'http:' && url.protocol !== 'https:') ||
			!url.hostname ||
			url.username ||
			url.password ||
			url.hostname === 'localhost' ||
			url.hostname === '127.0.0.1' ||
			url.hostname === '[::1]' ||
			url.hostname === '::1'
		) {
			return undefined;
		}
		return url.toString();
	} catch {
		return undefined;
	}
}

function absoluteUrl(value: string, origin: string): string {
	try {
		return new URL(value, origin).toString();
	} catch {
		return new URL(fallbackThumbnailPath, origin).toString();
	}
}

export function truncateUtf8(text: string, maxBytes: number): string {
	const encoder = new TextEncoder();
	if (encoder.encode(text).length <= maxBytes) return text;

	const ellipsis = '…';
	const budget = maxBytes - encoder.encode(ellipsis).length;
	let result = '';
	let used = 0;
	for (const character of text) {
		const size = encoder.encode(character).length;
		if (used + size > budget) break;
		result += character;
		used += size;
	}
	return result + ellipsis;
}
