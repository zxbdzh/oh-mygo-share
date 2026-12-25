// 本机 Vite 开发页 / 中 import('/src/lib/listener-card.browser.ts').then(m => m.install())，
// 点击「运行听众测试」提供真实用户手势。单独截图可用 await m.show({ template: 'book', cover: 'none' })。
import { mount, tick, unmount } from 'svelte';
import Player from './components/Player.svelte';
import type { ShareMetadata } from './types';

type Fixture = {
	template?: ShareMetadata['template']; variant?: string; square?: boolean; mode?: ShareMetadata['mode'];
	cover?: string; long?: boolean; legacy?: boolean; open?: number; sessions?: number[]; activity?: number[];
};

// 12 秒全零 PCM；走原生媒体时钟、播放和暂停事件，不下载音频或伪造播放进度。
function silentWav() {
	const bytes = new Uint8Array(44 + 12000 * 16);
	const view = new DataView(bytes.buffer);
	for (const [offset, label] of [[0, 'RIFF'], [8, 'WAVEfmt '], [36, 'data']] as const) {
		bytes.set(new TextEncoder().encode(label), offset);
	}
	for (const [offset, value] of [[4, bytes.length - 8], [16, 16], [24, 8000], [28, 16000], [40, bytes.length - 44]]) {
		view.setUint32(offset, value, true);
	}
	for (const [offset, value] of [[20, 1], [22, 1], [32, 2], [34, 16]]) view.setUint16(offset, value, true);
	return URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }));
}

function coverUrl(cover: string) {
	if (cover === 'none') return undefined;
	const canvas = document.createElement('canvas');
	canvas.width = canvas.height = 240;
	const context = canvas.getContext('2d');
	if (!context) throw new Error('浏览器无法绘制测试封面');
	context.fillStyle = cover === 'light' ? '#fffdfc' : '#13122d';
	context.fillRect(0, 0, 240, 240);
	for (let i = 0; i < 6; i++) {
		context.strokeStyle = cover === 'light' ? '#c3b6ff' : '#614ba9';
		context.lineWidth = 9;
		context.beginPath();
		context.arc(100, 110, i * 24 + 20, 0, 2 * Math.PI);
		context.stroke();
	}
	return canvas.toDataURL();
}

export async function show({ template = 'magazine', variant = '', square = false, mode = 'clip',
	cover = 'light', long = false, legacy = false, open = 204, sessions = [], activity = [] }: Fixture = {}) {
	if (!['localhost', '127.0.0.1', '[::1]'].includes(location.hostname) || location.pathname !== '/') {
		throw new Error('只允许在本机 Vite 首页运行');
	}
	const token = 'listener-fixture';
	const text = long ? '甲乙丙丁戊己'.repeat(24) : '双轨测试';
	const share: ShareMetadata = {
		token, template, cardSquare: square, mode, title: '纸上的圆', artists: '合成样本', available: true,
		durationMs: 12000, coverUrl: coverUrl(cover), sourceUrl: '/#fixture',
		expiresAt: '2099-01-01T00:00:00Z',
		lyrics: [
			{ text, translation: 'First sample', atMs: 0, endMs: 3000, selected: true },
			{ text: '未选句', atMs: 3000, endMs: 6000 },
			{ text: '过渡句', atMs: 6000, endMs: 9000 },
			{ text, translation: long ? 'LongSample'.repeat(32) : 'Second sample', atMs: 9000, endMs: 12000, selected: true }
		],
		cardLayout: legacy ? undefined : {
			version: 1, palette: '', variant, font: 'serif', alignment: 'left', textSize: long ? 'large' : '',
			showTranslation: true, highlight: 3, breaks: [{ line: 3, positions: [2] }]
		}
	};
	const target = document.createElement('div');
	target.style.cssText = 'position:fixed;inset:0;z-index:1000';
	document.body.append(target);
	const fetch = window.fetch;
	const audioUrl = silentWav();
	const counts = { open: 0, sessions: 0, activity: 0, close: 0 };
	window.fetch = async (url, init) => {
		const prefix = `/api/public/${token}/`;
		if (typeof url !== 'string' || !url.startsWith(prefix)) return fetch(url, init);
		const action = url.split('/').at(-1);
		if ((action !== 'open' && action !== 'sessions' && action !== 'activity' && action !== 'close') || init?.method !== 'POST') {
			throw new Error('意外请求：' + action);
		}
		counts[action]++;
		const status = action === 'open' ? open : action === 'sessions' ? sessions.shift() ?? 201
			: action === 'activity' ? activity.shift() ?? 204 : 204;
		return status === 201 ? Response.json({ sessionId: 'silent', audioUrl }, { status }) : new Response(null, { status });
	};
	const component = mount(Player, { target, props: { share, token } });
	await tick();
	return {
		target, counts,
		async destroy() {
			await unmount(component);
			window.fetch = fetch;
			URL.revokeObjectURL(audioUrl);
			target.remove();
		}
	};
}

function check(condition: unknown, message: string) {
	if (!condition) throw new Error(message);
}

async function until(condition: () => unknown, message: string) {
	const end = performance.now() + 8000;
	while (!condition()) {
		check(performance.now() < end, message);
		await new Promise(resolve => setTimeout(resolve, 30));
	}
}

async function run() {
	const report = [];
	for (const [cover, mode, template, long] of [
		['light', 'full', 'magazine', false], ['dark', 'clip', 'book', true], ['none', 'clip', 'poster', true]
	] as const) {
		const retry = cover === 'none';
		const { target, counts, destroy } = await show({ cover, mode, template, long, sessions: retry ? [503, 201] : [] });
		try {
			const get = (selector: string) => target.querySelector<HTMLElement>(selector)!;
			const audio = target.querySelector('audio')!;
			const play = get('.card-play');
			const reader = get('[aria-label="卡面内容"]');
			check(counts.open === 1 && counts.sessions === 0 && audio.paused && !audio.hasAttribute('src'), '打开就开始收听');
			check(play.textContent.trim() === (mode === 'clip' ? '播放片段' : '播放整首'), '首屏模式错误');
			const box = play.getBoundingClientRect();
			check(box.top >= 0 && box.bottom <= innerHeight && box.height >= 44 && reader.scrollWidth <= reader.clientWidth + 1, '首屏溢出');
			check(get('[data-line="3"] strong').textContent.startsWith(long ? '甲乙\n' : '双轨\n') && !reader.textContent.includes('未选句'), '断行、重点或选句错误');
			if (template === 'book') {
				const verses = get('[aria-label="选句"]');
				check(getComputedStyle(verses).writingMode === 'vertical-rl', '古籍没有竖排');
				// 竖排长文应增加横向列数，不能按手机屏高放大纸张、挤出首屏。
				check(verses.offsetHeight <= reader.clientWidth && verses.scrollWidth > verses.clientWidth, '古籍列高或翻阅方向错误');
			}
			if (retry) {
				play.click();
				play.click();
				await until(() => get('[role="alert"]'), '未显示会话错误');
				check(counts.sessions === 1 && !get('[aria-label="律动"]') && audio.paused, '重复请求或失败后误入舞台');
				// 注入一次浏览器播放拒绝；下次沿用成功创建的会话，走真实的静音媒体播放。
				audio.play = () => Promise.reject(new DOMException('blocked', 'NotAllowedError'));
				play.click();
				await until(() => get('[role="alert"]')?.textContent.includes('被阻止'), '未显示播放失败');
				check(!get('[aria-label="律动"]') && audio.paused, '播放失败后误入舞台');
				Reflect.deleteProperty(audio, 'play');
			}
			play.click();
			await until(() => audio.currentTime > .12 && get('.stage-toolbar .view-button'), '无声媒体未播放');
			const back = get('.stage-toolbar .view-button');
			check(document.activeElement === back && !get('.stage').inert, '舞台焦点错误');
			// 程序化 click 会绕开命中测试；工具栏曾把面板和按钮一起设成了不可点击。
			const hit = (element: HTMLElement) => {
				const r = element.getBoundingClientRect();
				return element.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
			};
			const settings = get('[aria-haspopup="dialog"]');
			check(hit(settings) && hit(back) && hit(get('.play-button')), '舞台控件被遮挡');
			settings.click();
			await until(() => get('dialog[open] select'), '设置面板未打开');
			const done = get('dialog[open] button');
			check(hit(done) && hit(get('dialog[open] select')), '设置面板点击穿透');
			done.click();
			await until(() => !get('dialog[open]'), '设置面板未关闭');
			const start = audio.currentTime;
			const before = { ...counts };
			back.click();
			// switchView 要在 DOM 更新后再搬焦点，只等一次 tick 会抢在 focus 之前断言。
			await until(() => get('.card-actions .view-button') === document.activeElement && get('.stage').inert, '卡面焦点或舞台隔离错误');
			const forward = get('.card-actions .view-button');
			await until(() => audio.currentTime > start + .1, '切回卡面中断播放');
			check(get('audio') === audio && !audio.paused && counts.activity === before.activity, '切换视图重新准备了媒体');
			play.click();
			await until(() => audio.paused && play.textContent.includes('播放'), '卡面无法暂停');
			const paused = audio.currentTime;
			forward.click();
			await until(() => document.activeElement === back && !get('.stage').inert, '返回律动未恢复焦点');
			check(audio.paused && audio.currentTime === paused && !get('.stage').inert, '切到舞台解除暂停或重置进度');
			get('[aria-label="播放"]').click();
			await until(() => !audio.paused && audio.currentTime > paused + .1, '恢复播放失败');
			check(counts.open === 1 && counts.sessions === (retry ? 2 : 1) && counts.close === 0, '重复打开或额外创建会话');
			report.push({ cover, mode, template, before, after: { ...counts }, start, paused, resumed: audio.currentTime });
		} finally { await destroy(); }
	}
	for (const options of [{ open: 410 }, { sessions: [410] }, { legacy: true }, { activity: [410] }]) {
		const { target, counts, destroy } = await show(options);
		try {
			if (options.legacy) {
				check(!target.querySelector('.card-play') && target.querySelector('[aria-label="律动"]'), '旧链接入口变化');
				// 旧链接还没播放时，莫奈曾把歌名停在窄屏左边界外。
				const frame = target.querySelector('iframe')!;
				const title = target.querySelector('h1')!.textContent;
				await until(() => {
					const doc = frame.contentDocument;
					if (!doc?.documentElement.dataset.held) return false;
					const line = [...doc.querySelectorAll('div')].find(el => !el.childElementCount && el.textContent === title);
					const box = line?.getBoundingClientRect();
					return box && box.width > 0 && box.left >= 0 && box.right <= frame.clientWidth + 1;
				}, '旧链接在暂停时裁掉了舞台歌名');
				check(target.querySelector('audio')!.paused && counts.sessions === 0, '等待歌名就位时启动了播放');
				target.querySelector<HTMLButtonElement>('[aria-label="播放"]')!.click();
				await until(() => target.querySelector('audio')!.currentTime > 0, '旧链接不能播放');
			} else {
				if (!options.open) target.querySelector<HTMLButtonElement>('.card-play')!.click();
				await until(() => target.querySelector('[role="alert"]'), '失效后缺少提示');
				if (options.activity) {
					check(target.querySelector('audio')!.paused && !target.querySelector('.stage'), '会话失效时仍在播放');
					target.querySelector<HTMLButtonElement>('.card-play')!.click();
					await until(() => target.querySelector('audio')!.currentTime > 0, '失效会话不能重新申请');
				} else {
					check(!target.querySelector('audio, .card-view, .stage') && counts.sessions === (options.open ? 0 : 1), '链接不可用时仍显示内容');
				}
			}
			report.push({ scenario: Object.keys(options)[0], counts: { ...counts } });
		} finally { await destroy(); }
	}
	return report;
}

export function install() {
	const start = document.createElement('button');
	start.textContent = '运行听众测试';
	start.style.cssText = 'position:fixed;top:10px;left:10px;z-index:999;padding:12px';
	start.onclick = async () => {
		start.disabled = true;
		const result = document.createElement('pre');
		result.style.cssText = 'position:fixed;inset:0;background:white;color:black;overflow:auto;z-index:999';
		try { result.textContent = 'PASS\n' + JSON.stringify(await run(), null, 2); }
		catch (error) { result.textContent = 'FAIL\n' + (error instanceof Error ? error.stack : String(error)); }
		document.body.append(result);
		start.remove();
	};
	document.body.append(start);
}