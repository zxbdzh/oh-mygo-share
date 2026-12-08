import { describe, expect, it } from 'vitest';
import { render } from 'svelte/server';
import Player from './components/Player.svelte';
import type { ShareMetadata } from './types';

// 分享页只剩律动一种视图：历史链接即使没有视图偏好，也不能再回落歌词页。
describe('shared stage view', () => {
	it('renders the stage for a legacy share that stored no view preference', () => {
		const share: ShareMetadata = {
			token: 'legacy-test', title: 'Legacy view', artists: 'Test audio',
			template: 'minimal', cardSquare: false, mode: 'full', durationMs: 12000,
			lyrics: [], expiresAt: '2026-12-01T00:00:00Z', available: true
		};
		const page = render(Player, { props: { share, token: share.token } });
		expect(page.body).toContain('aria-label="律动"');
		expect(page.body).not.toContain('aria-label="分享歌词"');
		// 视图切换入口一并移除，否则听众能切回已删除的歌词页。
		expect(page.body).not.toContain('播放视图');
	});
});
