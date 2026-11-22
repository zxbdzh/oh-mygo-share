import { describe, expect, it } from 'vitest';
import { render } from 'svelte/server';
import Player from './components/Player.svelte';
import type { ShareMetadata } from './types';

// 首次打开使用分享者选择的视图，不能先显示歌词再等待浏览器恢复。
describe('shared opening view', () => {
	it('opens the stage immediately when the share selects stage', () => {
		const share = {
			token: 'opening-test', title: 'Opening view', artists: 'Test audio',
			template: 'minimal', cardSquare: false, mode: 'full', durationMs: 12000,
			lyrics: [], expiresAt: '2026-12-01T00:00:00Z', available: true,
			defaultView: 'stage'
		} as ShareMetadata;
		const page = render(Player, { props: { share, token: share.token } });
		expect(page.body).toMatch(/<button[^>]*aria-pressed="true"[^>]*>律动<\/button>/);
		expect(page.body).not.toContain('aria-label="分享歌词"');
	});

	it('keeps old links on lyrics when no opening view was stored', () => {
		const share: ShareMetadata = {
			token: 'legacy-test', title: 'Legacy view', artists: 'Test audio',
			template: 'minimal', cardSquare: false, mode: 'full', durationMs: 12000,
			lyrics: [], expiresAt: '2026-12-01T00:00:00Z', available: true
		};
		const page = render(Player, { props: { share, token: share.token } });
		expect(page.body).toMatch(/<button[^>]*aria-pressed="true"[^>]*>歌词<\/button>/);
		expect(page.body).toContain('aria-label="分享歌词"');
	});
});
