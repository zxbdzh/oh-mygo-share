import { describe, expect, it } from 'vitest';
import { render } from 'svelte/server';
import Player from './components/Player.svelte';
import { lyricCard } from './lyric-card';
import { desktopLyrics } from './shared-stage';
import type { ShareCardLayout, ShareMetadata, ShareTemplate } from './types';

const layout: ShareCardLayout = {
	version: 1, variant: '', palette: '', font: 'serif', alignment: 'left', textSize: '',
	showTranslation: true, highlight: 3, breaks: [{ line: 3, positions: [2] }]
};
const share: ShareMetadata = {
	token: 'test-card', title: '测试唱片', artists: '测试者', mode: 'clip', durationMs: 8000,
	template: 'magazine', cardSquare: false, cardLayout: layout, available: true, expiresAt: '',
	// 跨端样本：原数组下标 2 和 5 经片段裁剪成为 0 和 3，文字相同。
	lyrics: [
		{ text: '甲🪁乙', translation: 'A kite', atMs: 0, endMs: 2000, selected: true },
		{ text: '未选中', translation: 'Not selected', atMs: 2000, endMs: 4000 },
		{ text: '  ', atMs: 4000, endMs: 6000 },
		{ text: '甲🪁乙', translation: 'Another kite', atMs: 6000, endMs: 8000, selected: true }
	]
};

function page(data: ShareMetadata) {
	return render(Player, { props: { share: data, token: data.token } }).body.replace(/<!--.*?-->/gs, '');
}

const templates: ShareTemplate[] = [
	'minimal', 'swiss', 'magazine', 'poster', 'vinyl', 'cd', 'polaroid', 'ticket', 'receipt', 'cassette',
	'journal', 'note', 'walkman', 'tiles', 'retro', 'chat', 'cinema', 'cyber', 'story', 'ink', 'book', 'bamboo', 'dunhuang'
];
const appearances: [ShareTemplate, string][] = [
	...templates.map((id): [ShareTemplate, string] => [id, '']),
	['note', 'sticker'], ['retro', 'pixel'], ['chat', 'mint'], ['chat', 'night'], ['chat', 'pop'], ['chat', 'mono']
];

describe('listener first screen', () => {
	it.each(appearances)('renders %s / %s at both aspect ratios before loading the stage', (template, variant) => {
		for (const cardSquare of [false, true]) {
			const html = page({ ...share, template, cardSquare, cardLayout: { ...layout, variant } });
			expect(html).toContain(`data-template="${template}"`);
			expect(html).toContain(`data-variant="${variant}"`);
			expect(/<article[^>]*class="[^"]*\bsquare\b/.test(html)).toBe(cardSquare);
			expect(html).toContain('播放片段');
			expect(html).not.toContain('播放整首');
			expect(html).not.toContain('aria-label="律动"');
			expect(html).toMatch(/<strong[^>]*>甲🪁\n乙<\/strong>/);
			expect(html.match(/<audio\b/g)).toHaveLength(1);
			expect(html).not.toMatch(/<audio[^>]*\b(src|autoplay)=/);
		}
	});

	it('keeps only public display fields, shows one gap and leaves timed stage text intact', () => {
		const data = { ...share, greeting: '私有标记A', signature: '私有标记B', date: '私有标记C', qr: '私有标记D' };
		const html = page(data);
		// 长卡片滚动时播控区也保留曲名，但整张卡只渲染一次，且只有一个可读的主标题。
		expect(html.match(/<article\b/g)).toHaveLength(1);
		expect(html.match(/<h1\b/g)).toHaveLength(1);
		expect(html).toMatch(/<article\b[^>]*>.*<h1\b[^>]*>测试唱片<\/h1>.*<\/article>/s);
		expect(html.match(/Oh MyGo Music/g)).toHaveLength(1);
		expect(html.match(/<strong\b/g)).toHaveLength(1);
		expect(html.match(/…/g)).toHaveLength(1);
		expect(html).toMatch(/甲🪁乙.*A kite.*….*甲🪁\n乙.*Another kite/s);
		expect(html).not.toMatch(/私有标记|二维码|未选中|Not selected/);
		expect(desktopLyrics(data.lyrics, 'bilingual').map(line => [line.fullText, line.startTime]))
			.toEqual([['甲🪁乙', 0], ['未选中', 2], ['  ', 4], ['甲🪁乙', 6]]);
	});

	it('keeps A, C and a re-clipped F independent when positions and public line indices change', () => {
		const changed = { ...layout, breaks: [{ line: 3, positions: [1] }] };
		const next = { ...share, cardLayout: changed };
		const clipped = {
			...share, durationMs: 2000,
			lyrics: [{ ...share.lyrics[3], atMs: 0, endMs: 2000 }],
			cardLayout: { ...changed, highlight: 0, breaks: [{ line: 0, positions: [1] }] }
		};
		expect(page(next)).toMatch(/<strong[^>]*>甲\n🪁乙<\/strong>/);
		expect(page(clipped)).toMatch(/data-line="0"[^>]*>\s*<strong[^>]*>甲\n🪁乙/);
		expect(page(clipped)).not.toMatch(/A kite|…/);
		expect(desktopLyrics(clipped.lyrics)[0]).toMatchObject({ fullText: '甲🪁乙', startTime: 0, endTime: 2 });
		expect(page(share)).toMatch(/<strong[^>]*>甲🪁\n乙<\/strong>/);
	});

	it('distinguishes highlight zero from absent, ignores blank gaps and honors the translation switch', () => {
		const data = {
			...share, lyrics: [share.lyrics[0], share.lyrics[2], share.lyrics[3]],
			cardLayout: { ...layout, highlight: 0, showTranslation: false, breaks: undefined }
		};
		const html = page(data);
		expect(html).not.toMatch(/…|kite/);
		expect(html).toMatch(/data-line="0"[^>]*>\s*<strong[^>]*>甲🪁乙/);
		expect(page({ ...data, cardLayout: { ...data.cardLayout, highlight: undefined } })).not.toContain('<strong');
	});

	it('uses the full-song action for a coverless instrumental, including when no lines are selected', () => {
		for (const lyrics of [[], share.lyrics.map(line => ({ ...line, selected: false }))]) {
			const html = page({ ...share, mode: 'full', lyrics, cardLayout: { ...layout, highlight: undefined, breaks: undefined } });
			expect(html).toContain('播放整首');
			expect(html).toContain('测试唱片');
			expect(html).not.toMatch(/甲🪁乙|未选中|<img|播放片段/);
		}
	});

	it('counts code points after stripping line separators without changing punctuation or spaces', () => {
		const text = '甲\r\n🪁 e\u0301\u2028，乙';
		const data = { ...share, lyrics: [{ ...share.lyrics[0], text }] };
		const cardLayout = { ...layout, highlight: 0, breaks: [{ line: 0, positions: [2, 5] }] };
		expect(lyricCard({ ...data, cardLayout })?.lines[0].text).toBe('甲🪁\n e\u0301\n，乙');
		expect(data.lyrics[0].text).toBe(text);
		for (const positions of [[4], [0], [7], [2, 1], [2, 2]]) {
			expect(lyricCard({ ...data, cardLayout: { ...cardLayout, breaks: [{ line: 0, positions }] } })).toBeNull();
		}
	});

	it('falls back to the original stage for unrecognized or malformed card metadata', () => {
		for (const overrides of [
			{ template: 'vertical' }, { cardLayout: { ...layout, variant: 'mint' } },
			{ cardLayout: { ...layout, version: 2 } }, { cardLayout: { ...layout, palette: 'unknown' } },
			{ cardLayout: { ...layout, highlight: 1 } }, { cardLayout: { ...layout, breaks: [null] } }
		]) {
			const html = page({ ...share, ...overrides } as ShareMetadata);
			expect(html).toContain('aria-label="律动"');
			expect(html).not.toMatch(/aria-label="歌词卡"|切回卡面/);
		}
	});

	it('exposes no player or card for an unavailable link', () => {
		const html = page({ ...share, available: false });
		expect(html).toContain('分享不可用');
		expect(html).not.toMatch(/<audio|测试唱片|aria-label="律动"|播放片段/);
	});
});
