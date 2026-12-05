import { describe, expect, it } from 'vitest';
import { truncateUtf8, wechatCard } from './wechat-card';

const base = {
	title: 'Blue Hour',
	artists: 'A. Example',
	onlineUrl: 'https://share.example/s/token',
	origin: 'https://share.example'
};

describe('WeChat card fields', () => {
	// 卡片链接跟随桌面“卡片二维码”目标；选在线时不能被原曲地址覆盖。
	it('follows the requested target and falls back to the online page', () => {
		expect(wechatCard({ ...base, target: 'online', sourceUrl: 'https://catalog.example/song/1' }).shareUrl)
			.toBe(base.onlineUrl);
		expect(wechatCard({ ...base, target: 'source', sourceUrl: 'https://catalog.example/song/1' }).shareUrl)
			.toBe('https://catalog.example/song/1');
		expect(wechatCard({ ...base, target: 'source' }).shareUrl).toBe(base.onlineUrl);
		// 回环地址接收者打不开，不能写进微信卡片。
		expect(wechatCard({ ...base, target: 'source', sourceUrl: 'http://127.0.0.1/song' }).shareUrl)
			.toBe(base.onlineUrl);
		expect(wechatCard({ ...base, target: 'source', sourceUrl: 'file:///tmp/song' }).shareUrl)
			.toBe(base.onlineUrl);
	});

	it('builds absolute cover and fallback thumbnail URLs', () => {
		expect(wechatCard({ ...base, coverUrl: '/api/public/token/cover' }).thumbnailUrl)
			.toBe('https://share.example/api/public/token/cover');
		expect(wechatCard(base).thumbnailUrl).toBe('https://share.example/wechat-thumb.png');
	});

	// 微信按 UTF-8 字节数限长，截断不能切坏中文。
	it('truncates by UTF-8 bytes without splitting characters', () => {
		const text = '歌'.repeat(300);
		const cut = truncateUtf8(text, 512);
		expect(new TextEncoder().encode(cut).length).toBeLessThanOrEqual(512);
		expect(cut.endsWith('…')).toBe(true);
		expect(cut.startsWith('歌')).toBe(true);
		expect(truncateUtf8('short', 512)).toBe('short');
	});
});
