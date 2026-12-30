import { createHash } from 'node:crypto';
import { copyFile, mkdtemp, readdir, rm } from 'node:fs/promises';
import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createShareApi } from './share-api';

const metadata = {
	title: 'Blue Hour',
	artists: 'A. Example',
	sourceId: 'catalog',
	trackId: 'track-1',
	quality: 'high',
	template: 'cinema',
	cardSquare: false,
	mode: 'full',
	durationMs: 180_000,
	lyrics: [],
	selectedLineIndexes: []
};

describe('share management HTTP API', () => {
	let directory: string;
	let api: ReturnType<typeof createShareApi>;

	beforeEach(async () => {
		directory = await mkdtemp(join(tmpdir(), 'oh-mygo-share-'));
		api = createShareApi({
			databasePath: join(directory, 'shares.sqlite'),
			mediaDirectory: join(directory, 'media'),
			adminToken: 'local-test-token'
		});
	});

	afterEach(async () => {
		await api.close();
		await rm(directory, { recursive: true, force: true });
	});

	// 同一专辑只有一个公开入口；中断不公布半张，重启后按原序续传，撤销覆盖整张。
	it('publishes an album only after all tracks and binds every range to one album session', async () => {
		const options = {
			databasePath: join(directory, 'shares.sqlite'), mediaDirectory: join(directory, 'media'),
			adminToken: 'local-test-token',
			mediaProcessor: async (source: string, output: string) => {
				await copyFile(source, output);
				return { mimeType: 'audio/mpeg', durationMs: 2500 };
			}
		};
		await api.close();
		api = createShareApi(options);
		const tracks = ['Second', 'First'].map(title => ({ title, trackId: 'private-' + title, artists: 'Band', durationMs: 0 }));
		const album = { ...metadata, albumTracks: tracks };
		const admin = (path: string, method = 'GET', body?: string) => api.fetch(new Request('http://share.test/api/shares' + path, {
			method, body, headers: { authorization: 'Bearer local-test-token', 'idempotency-key': 'album-test',
				'content-type': method === 'PUT' ? 'audio/mpeg' : 'application/json' }
		}));
		const lookup = (value = album) => admin('/reuse', 'POST', JSON.stringify(value));
		expect((await lookup({ ...album, albumTracks: [] })).status).toBe(400);
		expect((await lookup()).headers.get('X-MyGo-Album')).toBe('1');
		const { id } = await (await admin('', 'POST', JSON.stringify(album))).json();
		const status = async () => (await admin('/' + id)).json();
		const upload = (i: number, data: string) => admin('/' + id + '/audio?track=' + i, 'PUT', data);
		expect((await upload(1, 'wrong')).status).toBe(409);
		expect((await upload(0, 'abc')).status).toBe(202);
		await expect.poll(status).toMatchObject({ completedTracks: 1, status: 'awaiting_upload' });
		expect(await status()).not.toHaveProperty('url');
		expect((await lookup()).status).toBe(204);
		await api.close();
		api = createShareApi(options);
		expect((await upload(0, 'again')).status).toBe(409);
		expect((await upload(1, 'xyz')).status).toBe(202);
		await expect.poll(status).toMatchObject({ completedTracks: 2, status: 'ready' });
		expect((await lookup({ ...album, albumTracks: [...tracks].reverse() })).status).toBe(204);
		const { url } = await (await lookup()).json();
		const base = 'http://share.test/api/public/' + new URL(url).pathname.split('/').at(-1);
		const data = await (await api.fetch(new Request(base))).json();
		expect(data.durationMs).toBe(5000);
		expect(data.albumTracks).toEqual(tracks.map(({ title, artists }) => ({ title, artists, durationMs: 2500 })));
		const session = () => api.fetch(new Request(base + '/sessions', { method: 'POST' }));
		const { audioUrl, sessionId } = await (await session()).json();
		const read = (i: number) => api.fetch(new Request('http://share.test' + audioUrl + '&track=' + i, { headers: { range: 'bytes=1-2' } }));
		expect(await (await read(0)).text()).toBe('bc');
		expect(await (await read(1)).text()).toBe('yz');
		expect((await read(2)).status).toBe(404);
		await admin('/' + id, 'DELETE');
		expect((await session()).status).toBe(410);
		expect(await (await read(1)).text()).toBe('yz');
		await api.fetch(new Request(base + '/sessions/' + sessionId + '/close', { method: 'POST' }));
		await api.sweep();
		expect(await readdir(options.mediaDirectory)).toEqual([]);
	});
	// 打开视图字段已废弃，旧客户端携带它仍能创建分享。
	it('accepts and drops the retired default view field', async () => {
		await api.close();
		api = createShareApi({
			databasePath: join(directory, 'shares.sqlite'), mediaDirectory: join(directory, 'media'),
			adminToken: 'local-test-token',
			mediaProcessor: async (source, output) => {
				await copyFile(source, output);
				return { mimeType: 'audio/mpeg', durationMs: 180_000 };
			}
		});
		const headers = { authorization: 'Bearer local-test-token', 'content-type': 'application/json' };
		// 打开视图字段已废弃：旧客户端继续携带也不能被拒收，更不能进入听众页面。
		const created = await api.fetch(new Request('http://share.test/api/shares', {
			method: 'POST', headers: { ...headers, 'idempotency-key': 'retired-view' },
			body: JSON.stringify({ ...metadata, defaultView: 'lyrics' })
		}));
		expect(created.status).toBe(201);
		const share = await created.json();
		expect(share.metadata).not.toHaveProperty('defaultView');
		expect(created.headers.get('X-MyGo-Card-Layout')).toBeNull();
		const status = await api.fetch(new Request(`http://share.test/api/shares/${share.id}`, { headers }));
		expect(status.headers.get('X-MyGo-Card-Layout')).toBeNull();
	});

	// 有效舞台快照参与分享复用，并原样提供给听众；坏主题不能阻塞分享。
	it('preserves valid stage snapshots and drops invalid blocks without rejecting creation', async () => {
		await api.close();
		api = createShareApi({
			databasePath: join(directory, 'shares.sqlite'), mediaDirectory: join(directory, 'media'),
			adminToken: 'local-test-token',
			mediaProcessor: async (source, output) => {
				await copyFile(source, output);
				return { mimeType: 'audio/mpeg', durationMs: 180_000 };
			}
		});
		const headers = { authorization: 'Bearer local-test-token', 'content-type': 'application/json' };
		const create = (id: string, value: unknown) => api.fetch(new Request('http://share.test/api/shares', {
			method: 'POST', headers: { ...headers, 'idempotency-key': id }, body: JSON.stringify(value)
		}));
		const lookup = (value: unknown) => api.fetch(new Request('http://share.test/api/shares/reuse', {
			method: 'POST', headers, body: JSON.stringify(value)
		}));
		const light = { background: '#eeeedd', primary: '#222222', secondary: '#334455', accent: '#AA4321' };
		const dark = { background: '#152333', primary: '#fff5da', secondary: '#a4c3d4', accent: '#f8ba62' };
		const stageTheme = { light, dark, wordColors: [{ word: 'Blue', color: '#3399ff' }], lyricsIcons: ['Moon'] };
		const stage = { stageStyle: '', stageAppearance: 'light', stageTheme,
			stageBg: 'monet', stageTuning: { cameraSpeed: 1.2, portrait: { offsetX: -0.2, mirror: false } }, stageBgTuning: { blur: 8 } };
		const snapshot = { ...metadata, defaultView: 'stage', ...stage };
		const created = await create('stage-snapshot', snapshot);
		expect(created.status).toBe(201);
		const { id } = await created.json();
		await api.fetch(new Request(`http://share.test/api/shares/${id}/audio`, {
			method: 'PUT', headers: { ...headers, 'content-type': 'audio/mpeg' }, body: new Uint8Array([1, 2, 3, 4])
		}));
		await expect.poll(async () => (await lookup(snapshot)).status).toBe(200);
		const { url } = await (await lookup(snapshot)).json();
		const token = new URL(url).pathname.split('/').at(-1);
		const published = await (await api.fetch(new Request(`http://share.test/api/public/${token}`))).json();
		expect(published).toMatchObject({ ...stage });
		expect((await lookup({ ...snapshot, stageAppearance: 'dark' })).status).toBe(204);

		const invalid = [
			{ stageStyle: 'classic' },
			{ stageAppearance: 'system' },
			{ stageTheme: { ...stageTheme, light: { ...light, accent: '#aa4321\n' } } },
			{ stageTheme: { ...stageTheme, lyricsIcons: ['NotAnIcon'] } },
			{ stageTheme: { ...stageTheme, lyricsIcons: Array(13).fill('Moon') } },
			{ stageTheme: { ...stageTheme, wordColors: Array(21).fill(stageTheme.wordColors[0]) } },
			{ stageTheme: { ...stageTheme, wordColors: [{ word: ' ', color: '#3399ff' }] } }
		];
		for (const [index, patch] of invalid.entries()) {
			const response = await create(`stage-invalid-${index}`, { ...snapshot, ...patch });
			expect(response.status).toBe(201);
			const stored = (await response.json()).metadata;
			for (const key of Object.keys(stage)) expect(stored).not.toHaveProperty(key);
		}
		// 背景和参数是独立字段：坏掉只丢自己，其余舞台字段照常留下。
		const invalidLook: Array<[Record<string, unknown>, string]> = [
			// 嵌入网页背景是上传者的私人地址，不是可分享的背景类型。
			[{ stageBg: 'url' }, 'stageBg'],
			[{ stageBg: 'unknown' }, 'stageBg'],
			// 参数只认对象和标量：非对象、数组、超过三层、过长的键都让整份参数作废。
			[{ stageTuning: 'nope' }, 'stageTuning'],
			[{ stageTuning: { list: [1, 2] } }, 'stageTuning'],
			[{ stageTuning: { deep: { a: { b: { c: 1 } } } } }, 'stageTuning'],
			[{ stageTuning: { ['x'.repeat(65)]: 1 } }, 'stageTuning']
		];
		for (const [index, [patch, dropped]] of invalidLook.entries()) {
			const response = await create(`stage-look-invalid-${index}`, { ...snapshot, ...patch });
			expect(response.status).toBe(201);
			const stored = (await response.json()).metadata;
			expect(stored).not.toHaveProperty(dropped);
			expect(stored).toMatchObject({ stageStyle: '', stageAppearance: 'light' });
		}
	});

	// 桌面模板及旧移动端标识继续可用；未知标识不能静默换成默认样式。
	it('accepts every card template name and rejects unknown ones', async () => {
		const headers = { authorization: 'Bearer local-test-token', 'content-type': 'application/json' };
		const lookup = (template: string) => api.fetch(new Request('http://share.test/api/shares/reuse', {
			method: 'POST', headers, body: JSON.stringify({ ...metadata, template })
		}));
		const desktop = [
			'minimal', 'swiss', 'magazine', 'poster',
			'vinyl', 'cd', 'polaroid', 'ticket', 'receipt', 'cassette',
			'journal', 'note', 'walkman', 'tiles', 'retro', 'chat',
			'cinema', 'cyber', 'story', 'ink', 'book', 'bamboo', 'dunhuang',
		];
		const mobile = [
			'spotify', 'rushed', 'vertical', 'couplet', 'album-art', 'hypnotic', 'quote', 'messy', 'brat', 'player'
		];
		for (const template of [...desktop, ...mobile]) {
			// 没有同快照的已发布分享时返回 204；能走到这一步就说明模板名通过了校验
			expect((await lookup(template)).status, template).toBe(204);
		}
		const layout = {
			version: 1,
			variant: '',
			palette: '',
			font: '',
			alignment: '',
			textSize: '',
			showTranslation: false
		};
		for (const template of desktop) {
			const response = await api.fetch(new Request('http://share.test/api/shares/reuse', {
				method: 'POST', headers,
				body: JSON.stringify({ ...metadata, template, cardLayout: layout })
			}));
			expect(response.status, template).toBe(204);
			expect(response.headers.get('X-MyGo-Card-Layout')).toBe('1');
		}
		for (const [template, variant] of [['note', 'sticker'], ['retro', 'pixel'], ['chat', 'mint'], ['chat', 'night'], ['chat', 'pop'], ['chat', 'mono']]) {
			const response = await api.fetch(new Request('http://share.test/api/shares/reuse', {
				method: 'POST', headers,
				body: JSON.stringify({ ...metadata, template, cardLayout: { ...layout, variant } })
			}));
			expect(response.status, `${template}:${variant}`).toBe(204);
			expect(response.headers.get('X-MyGo-Card-Layout')).toBe('1');
		}
		const invalid = await lookup('unknown');
		expect(invalid.status).toBe(400);
		expect(await invalid.json()).toEqual({ error: 'invalid_metadata', field: 'template' });
	});

	it('rejects illegal card layout fields, variant ownership, row references and grapheme splits', async () => {
		const headers = { authorization: 'Bearer local-test-token', 'content-type': 'application/json' };
		const layout = {
			version: 1,
			variant: '',
			palette: '',
			font: '',
			alignment: '',
			textSize: '',
			showTranslation: true
		};
		const valid = {
			...metadata,
			lyrics: [{ text: 'ábc', atMs: 1000, endMs: 2000 }],
			selectedLineIndexes: [0],
			cardLayout: layout
		};
		const invalid: Array<[Record<string, unknown>, string]> = [
			// 旧移动端模板可以照常分享，但不能确认网页无法呈现的新版排版。
			[{ ...valid, template: 'vertical' }, 'cardLayout.variant'],
			[{ ...valid, template: 'vinyl', cardLayout: { ...layout, variant: 'sticker' } }, 'cardLayout.variant'],
			[{ ...valid, cardLayout: { ...layout, privateText: 'must not persist' } }, 'cardLayout'],
			[{ ...valid, cardLayout: { ...layout, highlight: 1 } }, 'cardLayout.highlight'],
			[{ ...valid, cardLayout: { ...layout, breaks: [{ line: 1, positions: [1] }] } }, 'cardLayout.breaks'],
			[{ ...valid, cardLayout: { ...layout, breaks: [{ line: 0, positions: [3, 2] }] } }, 'cardLayout.breaks'],
			[{ ...valid, cardLayout: { ...layout, breaks: [{ line: 0, positions: [1] }] } }, 'cardLayout.breaks'],
			[{ ...valid, privateText: 'must not persist' }, 'privateText']
		];
		for (const [body, field] of invalid) {
			for (const endpoint of ['shares/reuse', 'shares']) {
				const response = await api.fetch(new Request('http://share.test/api/' + endpoint, {
					method: 'POST', headers: { ...headers, 'idempotency-key': 'invalid-layout' }, body: JSON.stringify(body)
				}));
				expect(response.status).toBe(400);
				expect(await response.json()).toEqual({ error: 'invalid_metadata', field });
			}
		}
	});

	it('confirms card layout capability and remaps only the public clip card lines', async () => {
		await api.close();
		api = createShareApi({
			databasePath: join(directory, 'shares.sqlite'), mediaDirectory: join(directory, 'media'),
			adminToken: 'local-test-token',
			mediaProcessor: async (source, output) => {
				await copyFile(source, output);
				return { mimeType: 'audio/mpeg', durationMs: 3000 };
			}
		});
		const headers = { authorization: 'Bearer local-test-token', 'content-type': 'application/json' };
		const body = {
			...metadata,
			template: 'note',
			mode: 'clip',
			durationMs: 10_000,
			clipStartMs: 2000,
			clipEndMs: 5000,
			lyrics: [
				{ text: 'Outside before', atMs: 0, endMs: 1000 },
				{ text: 'Outside too', atMs: 1000, endMs: 2000 },
				{ text: 'hello world', translation: 'hidden translation', atMs: 2500, endMs: 3000 },
				{ text: 'middle', atMs: 3000, endMs: 3500 },
				{ text: 'next', atMs: 3500, endMs: 4000 },
				{ text: 'hello world', atMs: 4000, endMs: 4500 },
				{ text: 'Outside after', atMs: 6000, endMs: 7000 }
			],
			selectedLineIndexes: [2, 5],
			cardLayout: {
				version: 1,
				variant: 'sticker',
				palette: 'light',
				font: 'serif',
				alignment: 'left',
				textSize: 'large',
				showTranslation: false,
				highlight: 5,
				breaks: [{ line: 5, positions: [5] }]
			}
		};
		const lookup = (snapshot: unknown) => api.fetch(new Request('http://share.test/api/shares/reuse', {
			method: 'POST', headers, body: JSON.stringify(snapshot)
		}));
		const noMatch = await lookup(body);
		expect(noMatch.status).toBe(204);
		expect(noMatch.headers.get('X-MyGo-Card-Layout')).toBe('1');
		const created = await api.fetch(new Request('http://share.test/api/shares', {
			method: 'POST', headers: { ...headers, 'idempotency-key': 'card-layout-clip' }, body: JSON.stringify(body)
		}));
		expect(created.status).toBe(201);
		expect(created.headers.get('X-MyGo-Card-Layout')).toBe('1');
		const share = await created.json();
		const reordered = await api.fetch(new Request('http://share.test/api/shares', {
			method: 'POST', headers: { ...headers, 'idempotency-key': 'card-layout-clip' },
			body: JSON.stringify({ ...body, selectedLineIndexes: [5, 2] })
		}));
		expect(reordered.status).toBe(200);
		const conflict = await api.fetch(new Request('http://share.test/api/shares', {
			method: 'POST', headers: { ...headers, 'idempotency-key': 'card-layout-clip' },
			body: JSON.stringify({ ...body, cardLayout: { ...body.cardLayout, variant: '' } })
		}));
		expect(conflict.status).toBe(409);
		await api.fetch(new Request(`http://share.test/api/shares/${share.id}/audio`, {
			method: 'PUT', headers: { ...headers, 'content-type': 'audio/mpeg' }, body: new Uint8Array([1, 2, 3, 4])
		}));
		let detail: { url?: string; status?: string } = {};
		await expect.poll(async () => {
			const response = await api.fetch(new Request(`http://share.test/api/shares/${share.id}`, { headers }));
			expect(response.headers.get('X-MyGo-Card-Layout')).toBe('1');
			detail = await response.json();
			return detail.status;
		}).toBe('ready');
		await api.close();
		api = createShareApi({
			databasePath: join(directory, 'shares.sqlite'), mediaDirectory: join(directory, 'media'),
			adminToken: 'local-test-token',
			mediaProcessor: async (source, output) => {
				await copyFile(source, output);
				return { mimeType: 'audio/mpeg', durationMs: 3000 };
			}
		});
		const restored = await api.fetch(new Request(`http://share.test/api/shares/${share.id}`, { headers }));
		expect(restored.headers.get('X-MyGo-Card-Layout')).toBe('1');
		detail = await restored.json();
		expect(detail.status).toBe('ready');
		const reused = await lookup(body);
		expect(reused.status).toBe(200);
		expect(reused.headers.get('X-MyGo-Card-Layout')).toBe('1');
		// 私人寄语没有线上字段，B 仍取 A；改重点、样式或断行则不得复用。
		expect(await reused.json()).toMatchObject({ id: share.id, url: detail.url });
		for (const edit of [{ highlight: 2 }, { showTranslation: true }, { font: '' }]) {
			expect((await lookup({ ...body, cardLayout: { ...body.cardLayout, ...edit } })).status).toBe(204);
		}
		expect((await lookup({ ...body, cardSquare: true })).status).toBe(204);
		expect((await lookup({ ...body, cardLayout: { ...body.cardLayout, variant: '' } })).status).toBe(204);
		const token = new URL(detail.url!).pathname.split('/').at(-1);
		const publicResponse = await api.fetch(new Request(`http://share.test/api/public/${token}`));
		expect(publicResponse.headers.get('X-MyGo-Card-Layout')).toBe('1');
		const published = await publicResponse.json();
		expect(published).toMatchObject({
			template: 'note',
			cardSquare: false,
			cardLayout: { ...body.cardLayout, highlight: 3, breaks: [{ line: 3, positions: [5] }] },
			lyrics: [
				{ text: 'hello world', atMs: 500, endMs: 1000, selected: true },
				{ text: 'middle', atMs: 1000 },
				{ text: 'next', atMs: 1500 },
				{ text: 'hello world', atMs: 2000, endMs: 2500, selected: true }
			]
		});
		expect(published.lyrics).toHaveLength(4);
		expect(published).not.toHaveProperty('selectedLineIndexes');
		expect(published).not.toHaveProperty('clipStartMs');
		expect(JSON.stringify(published)).not.toContain('Outside before');
		expect(JSON.stringify(published)).not.toContain('Outside after');

		const revised = { ...body, cardLayout: { ...body.cardLayout, breaks: [{ line: 5, positions: [6] }] } };
		const urls = new Set([detail.url]);
		// C 仅改断行，F 再挪起点；每次都重新读取 A，防止服务原地改写先前的分享。
		for (const snapshot of [revised, { ...revised, clipStartMs: 2250 }]) {
			expect((await lookup(snapshot)).status).toBe(204);
			const created = await api.fetch(new Request('http://share.test/api/shares', {
				method: 'POST', headers: { ...headers, 'idempotency-key': 'revision-' + snapshot.clipStartMs },
				body: JSON.stringify(snapshot)
			}));
			expect(created.status).toBe(201);
			const { id } = await created.json();
			await api.fetch(new Request(`http://share.test/api/shares/${id}/audio`, {
				method: 'PUT', headers: { ...headers, 'content-type': 'audio/mpeg' }, body: new Uint8Array([1, 2, 3, 4])
			}));
			await expect.poll(async () => (await lookup(snapshot)).status).toBe(200);
			const { url } = await (await lookup(snapshot)).json();
			expect(urls.has(url)).toBe(false);
			urls.add(url);
			const publicURL = 'http://share.test/api/public/' + new URL(url).pathname.split('/').at(-1);
			const next = await (await api.fetch(new Request(publicURL))).json();
			expect(next.cardLayout).toMatchObject({ highlight: 3, breaks: [{ line: 3, positions: [6] }] });
			expect(next.lyrics[3]).toMatchObject({ text: 'hello world', atMs: 4000 - snapshot.clipStartMs });
			expect(await (await api.fetch(new Request('http://share.test/api/public/' + token))).json()).toEqual(published);
		}
	});

	it('validates clip fades and includes them in the idempotency snapshot', async () => {
		const headers = { authorization: 'Bearer local-test-token', 'content-type': 'application/json' };
		const clip = {
			...metadata,
			mode: 'clip',
			durationMs: 5000,
			clipStartMs: 0,
			clipEndMs: 3000,
			lyrics: [{ text: 'Selected line', atMs: 500, endMs: 1500 }],
			selectedLineIndexes: [0]
		};
		const lookup = (body: unknown) => api.fetch(new Request('http://share.test/api/shares/reuse', {
			method: 'POST', headers, body: JSON.stringify(body)
		}));
		for (const [patch, field] of [
			[{ fadeInMs: 3001 }, 'fadeInMs'],
			[{ fadeOutMs: -1 }, 'fadeOutMs'],
			[{ fadeInMs: 2000, fadeOutMs: 1001 }, 'fadeInMs'],
			[{ mode: 'full', clipStartMs: undefined, clipEndMs: undefined, fadeInMs: 1 }, 'fadeInMs']
		] as const) {
			const response = await lookup({ ...clip, ...patch });
			expect(response.status).toBe(400);
			expect((await response.json()).field).toBe(field);
		}
		const valid = { ...clip, fadeInMs: 1500, fadeOutMs: 1500 };
		const response = await api.fetch(new Request('http://share.test/api/shares', {
			method: 'POST', headers: { ...headers, 'idempotency-key': 'fade-snapshot-1' }, body: JSON.stringify(valid)
		}));
		expect(response.status).toBe(201);
		expect((await response.json()).metadata).toMatchObject({ fadeInMs: 1500, fadeOutMs: 1500 });
		const conflict = await api.fetch(new Request('http://share.test/api/shares', {
			method: 'POST', headers: { ...headers, 'idempotency-key': 'fade-snapshot-1' },
			body: JSON.stringify({ ...valid, fadeInMs: 1499 })
		}));
		expect(conflict.status).toBe(409);
	});

	it('reuses an identical published snapshot without renewing or opening it', async () => {
		await api.close();
		let clock = new Date('2026-11-17T00:00:00Z');
		const options = {
			databasePath: join(directory, 'shares.sqlite'), mediaDirectory: join(directory, 'media'),
			adminToken: 'local-test-token', now: () => new Date(clock),
			mediaProcessor: async (source: string, output: string) => {
				await copyFile(source, output);
				return { mimeType: 'audio/mpeg', durationMs: 180_000 };
			}
		};
		api = createShareApi(options);
		const headers = { authorization: 'Bearer local-test-token', 'content-type': 'application/json' };
		const lookup = (authorized = true) => api.fetch(new Request('http://share.test/api/shares/reuse', {
			method: 'POST', headers: authorized ? headers : { 'content-type': 'application/json' },
			body: JSON.stringify(metadata)
		}));
		expect((await lookup(false)).status).toBe(401);
		expect((await lookup()).status).toBe(204);
		const created = await api.fetch(new Request('http://share.test/api/shares', {
			method: 'POST', headers: { ...headers, 'idempotency-key': 'reusable-snapshot' },
			body: JSON.stringify(metadata)
		}));
		const share = await created.json();
		await api.fetch(new Request(`http://share.test/api/shares/${share.id}/audio`, {
			method: 'PUT', headers: { ...headers, 'content-type': 'audio/mpeg' }, body: new Uint8Array([1, 2, 3, 4])
		}));
		await expect.poll(async () => (await lookup()).status).toBe(200);
		const original = await (await lookup()).json();
		await api.close();
		clock = new Date('2026-11-17T01:00:00Z');
		api = createShareApi(options);
		const reused = await (await lookup()).json();
		expect(reused.id).toBe(share.id);
		expect(reused.url).toBe(original.url);
		expect(reused.expiresAt).toBe(original.expiresAt);
		expect(reused.lastOpenedAt).toBeUndefined();
		const listing = await (await api.fetch(new Request('http://share.test/api/shares', { headers }))).json();
		expect(listing.shares).toHaveLength(1);
	});

	it('never reuses changed, unfinished, revoked or expired shares', async () => {
		await api.close();
		let clock = new Date('2026-11-17T00:00:00Z');
		api = createShareApi({
			databasePath: join(directory, 'shares.sqlite'), mediaDirectory: join(directory, 'media'),
			adminToken: 'local-test-token', now: () => new Date(clock),
			mediaProcessor: async (source, output) => {
				await copyFile(source, output);
				return { mimeType: 'audio/mpeg', durationMs: 180_000 };
			}
		});
		const headers = { authorization: 'Bearer local-test-token', 'content-type': 'application/json' };
		const lookup = (snapshot: unknown = metadata) => api.fetch(new Request('http://share.test/api/shares/reuse', {
			method: 'POST', headers, body: JSON.stringify(snapshot)
		}));
		const create = async (key: string) => (await api.fetch(new Request('http://share.test/api/shares', {
			method: 'POST', headers: { ...headers, 'idempotency-key': key }, body: JSON.stringify(metadata)
		}))).json();
		const publish = async (id: string) => {
			await api.fetch(new Request(`http://share.test/api/shares/${id}/audio`, {
				method: 'PUT', headers: { ...headers, 'content-type': 'audio/mpeg' }, body: new Uint8Array([1, 2, 3])
			}));
			await expect.poll(async () => (await lookup()).status).toBe(200);
		};
		const first = await create('reuse-lifecycle-1');
		expect((await lookup()).status).toBe(204);
		await publish(first.id);
		for (const change of [
			{ quality: 'lossless' }, { trackId: 'another' }, { accountId: 'another' },
			{ playbackId: 'another' }, { template: 'minimal' }, { cardSquare: true },
			{ coverHash: 'a'.repeat(64) }, { sourceId: 'another' },
			{ lyrics: [{ text: 'Changed lyrics', atMs: 1000, endMs: 2000 }], selectedLineIndexes: [0] },
			{ mode: 'clip', clipStartMs: 0, clipEndMs: 3000,
				lyrics: [{ text: 'Clip', atMs: 1000, endMs: 2000 }], selectedLineIndexes: [0] }
		]) {
			expect((await lookup({ ...metadata, ...change })).status, JSON.stringify(change)).toBe(204);
		}
		await api.fetch(new Request(`http://share.test/api/shares/${first.id}`, { method: 'DELETE', headers }));
		expect((await lookup()).status).toBe(204);
		const second = await create('reuse-lifecycle-2');
		await publish(second.id);
		clock = new Date('2026-11-18T00:00:00Z');
		expect((await lookup()).status).toBe(204);
		expect((await api.fetch(new Request('http://share.test/api/shares/reuse', {
			method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(metadata)
		}))).status).toBe(401);
		expect((await lookup({ title: 'invalid' })).status).toBe(400);
	});

	it('keeps original word timing in published lyrics for the web stage', async () => {
		await api.close();
		api = createShareApi({
			databasePath: join(directory, 'shares.sqlite'), mediaDirectory: join(directory, 'media'),
			adminToken: 'local-test-token',
			mediaProcessor: async (source, output) => {
				await copyFile(source, output);
				return { mimeType: 'audio/mpeg', durationMs: 180_000 };
			}
		});
		const words = [{ text: 'Blue ', startMs: 1100, endMs: 1800 }, { text: 'hour', startMs: 2400, endMs: 3800 }];
		const hotComments = [{ text: 'Keep this moment', author: 'Listener', likes: 12 }];
		const headers = { authorization: 'Bearer local-test-token', 'content-type': 'application/json' };
		const created = await api.fetch(new Request('http://share.test/api/shares', {
			method: 'POST', headers: { ...headers, 'idempotency-key': 'stage-timing' },
			body: JSON.stringify({ ...metadata, hotComments, lyrics: [{ text: 'Blue hour', atMs: 1000, endMs: 4000, words }] })
		}));
		expect(created.status).toBe(201);
		const share = await created.json();
		await api.fetch(new Request(`http://share.test/api/shares/${share.id}/audio`, {
			method: 'PUT', headers: { ...headers, 'content-type': 'audio/mpeg' }, body: new Uint8Array([1, 2, 3, 4])
		}));
		let detail: { url?: string; status?: string } = {};
		await expect.poll(async () => {
			detail = await (await api.fetch(new Request(`http://share.test/api/shares/${share.id}`, { headers }))).json();
			return detail.status;
		}).toBe('ready');
		const token = new URL(detail.url!).pathname.split('/').at(-1);
		const published = await (await api.fetch(new Request(`http://share.test/api/public/${token}`))).json();
		expect(published.lyrics[0].words).toEqual(words);
		expect(published.hotComments).toEqual(hotComments);
	});

	it('does not keep a paused session alive with repeated pause events or range reads', async () => {
		await api.close();
		let clock = new Date('2026-11-17T00:00:00Z');
		api = createShareApi({
			databasePath: join(directory, 'shares.sqlite'), mediaDirectory: join(directory, 'media'),
			adminToken: 'local-test-token', now: () => new Date(clock),
			mediaProcessor: async (source, output) => {
				await copyFile(source, output);
				return { mimeType: 'audio/mpeg', durationMs: 180_000 };
			}
		});
		const headers = { authorization: 'Bearer local-test-token', 'content-type': 'application/json' };
		const created = await api.fetch(new Request('http://share.test/api/shares', {
			method: 'POST', headers: { ...headers, 'idempotency-key': 'paused-session-regression' }, body: JSON.stringify(metadata)
		}));
		const share = await created.json();
		await api.fetch(new Request(`http://share.test/api/shares/${share.id}/audio`, {
			method: 'PUT', headers: { ...headers, 'content-type': 'audio/mpeg' }, body: new Uint8Array([1, 2, 3, 4])
		}));
		let detail: { status?: string; url?: string } = {};
		await expect.poll(async () => {
			detail = await (await api.fetch(new Request(`http://share.test/api/shares/${share.id}`, { headers }))).json();
			return detail.status;
		}).toBe('ready');
		const token = new URL(detail.url!).pathname.split('/').at(-1);
		const base = `http://share.test/api/public/${token}`;
		const session = await (await api.fetch(new Request(`${base}/sessions`, { method: 'POST' }))).json();
		const pause = () => api.fetch(new Request(`${base}/sessions/${session.sessionId}/activity`, {
			method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ playing: false })
		}));
		expect((await pause()).status).toBe(204);
		clock = new Date('2026-11-17T00:14:00Z');
		expect((await pause()).status).toBe(204);
		const ranged = await api.fetch(new Request(`${base}/audio?session=${session.sessionId}`, { headers: { range: 'bytes=0-1' } }));
		expect(ranged.status).toBe(206);
		await ranged.arrayBuffer();
		clock = new Date('2026-11-17T00:15:00Z');
		expect((await pause()).status).toBe(410);
	});

	it('clips word timestamps to the published audio and rejects invalid word order', async () => {
		const headers = { authorization: 'Bearer local-test-token', 'content-type': 'application/json' };
		const create = (body: unknown, key: string) => api.fetch(new Request('http://share.test/api/shares', {
			method: 'POST', headers: { ...headers, 'idempotency-key': key }, body: JSON.stringify(body)
		}));
		const invalid = await create({ ...metadata, lyrics: [{
			text: 'Invalid', atMs: 1000, endMs: 4000,
			words: [{ text: 'later', startMs: 2400, endMs: 3000 }, { text: 'earlier', startMs: 1200, endMs: 1800 }]
		}] }, 'invalid-stage-order');
		expect(invalid.status).toBe(400);
		await api.close();
		api = createShareApi({
			databasePath: join(directory, 'shares.sqlite'), mediaDirectory: join(directory, 'media'),
			adminToken: 'local-test-token',
			mediaProcessor: async (source, output) => {
				await copyFile(source, output);
				return { mimeType: 'audio/mpeg', durationMs: 3000 };
			}
		});
		const clip = {
			...metadata, mode: 'clip', clipStartMs: 2100, clipEndMs: 5100, selectedLineIndexes: [0, 1],
			cardLayout: { version: 1, variant: '', palette: '', font: '', alignment: '', textSize: '', showTranslation: true,
				highlight: 0, breaks: [{ line: 0, positions: [7, 16] }] },
			lyrics: [
				{ text: 'outside crossing inside', translation: 'do not expose', atMs: 1000, endMs: 3500, words: [
					{ text: 'outside ', startMs: 1200, endMs: 1800 },
					{ text: 'crossing ', startMs: 1900, endMs: 2300 },
					{ text: 'inside', startMs: 3100, endMs: 3400 }
				] },
				{ text: 'Selected', atMs: 3000, endMs: 4000 }
			]
		};
		const created = await create(clip, 'clip-stage-timing');
		expect(created.status).toBe(201);
		const share = await created.json();
		await api.fetch(new Request(`http://share.test/api/shares/${share.id}/audio`, {
			method: 'PUT', headers: { ...headers, 'content-type': 'audio/mpeg' }, body: new Uint8Array([1, 2, 3, 4])
		}));
		let detail: { url?: string; status?: string } = {};
		await expect.poll(async () => {
			detail = await (await api.fetch(new Request(`http://share.test/api/shares/${share.id}`, { headers }))).json();
			return detail.status;
		}).toBe('ready');
		const token = new URL(detail.url!).pathname.split('/').at(-1);
		const published = await (await api.fetch(new Request(`http://share.test/api/public/${token}`))).json();
		expect(published.lyrics[0].text).toBe('crossing inside');
		expect(published.lyrics[0]).not.toHaveProperty('translation');
		expect(published.cardLayout).toMatchObject({ highlight: 0, breaks: [{ line: 0, positions: [8] }] });
		expect(JSON.stringify(published)).not.toContain('outside ');
		expect(published.lyrics[0].words).toEqual([
			{ text: 'crossing ', startMs: 0, endMs: 200 }, { text: 'inside', startMs: 1000, endMs: 1300 }
		]);
		const lookup = (snapshot: unknown) => api.fetch(new Request('http://share.test/api/shares/reuse', {
			method: 'POST', headers, body: JSON.stringify(snapshot)
		}));
		expect((await lookup(clip)).status).toBe(200);
		expect((await lookup({ ...clip, clipEndMs: 5101 })).status).toBe(204);
	});

	it('refuses share creation without the service management token', async () => {
		const response = await api.fetch(
			new Request('http://share.test/api/shares', {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					'idempotency-key': 'request-1'
				},
				body: JSON.stringify(metadata)
			})
		);

		expect(response.status).toBe(401);
		expect(await response.json()).toEqual({ error: 'unauthorized' });
	});

	it('refuses audio that cannot fit the configured storage budget before processing', async () => {
		await api.close();
		api = createShareApi({ databasePath: join(directory, 'shares.sqlite'), mediaDirectory: join(directory, 'media'), adminToken: 'local-test-token', maxStorageBytes: 4 });
		const headers = { authorization: 'Bearer local-test-token' };
		const created = await api.fetch(new Request('http://share.test/api/shares', {
			method: 'POST', headers: { ...headers, 'content-type': 'application/json', 'idempotency-key': 'storage-limit-regression' }, body: JSON.stringify(metadata)
		}));
		const share = await created.json();
		const response = await api.fetch(new Request(`http://share.test/api/shares/${share.id}/audio`, {
			method: 'PUT', headers: { ...headers, 'content-type': 'audio/mpeg', 'content-length': '5' }, body: new Uint8Array([1, 2, 3, 4, 5])
		}));
		expect(response.status).toBe(507);
		expect(await response.json()).toEqual({ error: 'storage_limit_exceeded' });
		expect(await readdir(join(directory, 'media'))).toEqual([]);
	});

	it('refuses a second upload while the configured processor slot is occupied', async () => {
		await api.close();
		let finish!: () => void;
		const blocked = new Promise<void>((resolve) => { finish = resolve; });
		api = createShareApi({ databasePath: join(directory, 'shares.sqlite'), mediaDirectory: join(directory, 'media'), adminToken: 'local-test-token', maxConcurrentJobs: 1,
			mediaProcessor: async (source, output) => { await blocked; await copyFile(source, output); return { mimeType: 'audio/mpeg', durationMs: 180000 }; }
		});
		try {
			const headers = { authorization: 'Bearer local-test-token', 'content-type': 'application/json' };
			const upload = async (key: string) => {
				const created = await api.fetch(new Request('http://share.test/api/shares', { method: 'POST', headers: { ...headers, 'idempotency-key': key }, body: JSON.stringify(metadata) }));
				const share = await created.json();
				return api.fetch(new Request(`http://share.test/api/shares/${share.id}/audio`, { method: 'PUT', headers: { ...headers, 'content-type': 'audio/mpeg' }, body: new Uint8Array([1,2,3,4]) }));
			};
			expect((await upload('concurrency-first')).status).toBe(202);
			const refused = await upload('concurrency-second');
			expect(refused.status).toBe(429);
			expect(await refused.json()).toEqual({ error: 'processing_busy' });
		} finally { finish(); }
	});

	it('rejects invalid clip bounds regardless of selected lyrics', async () => {
		const clip = {
			...metadata,
			mode: 'clip',
			durationMs: 30_000,
			lyrics: [
				{ text: 'First selected line', atMs: 2_000, endMs: 3_000 },
				{ text: 'Between selected lines', atMs: 4_000, endMs: 5_000 },
				{ text: 'Last selected line', atMs: 8_000, endMs: 9_000 }
			],
			selectedLineIndexes: [0, 2],
			clipStartMs: 1_001,
			clipEndMs: 10_000
		};
		for (const [start, end, field] of [
			[-1, 10000, 'clipStartMs'],
			[1000.5, 10000, 'clipStartMs'],
			[2000, 1000, 'clipEndMs'],
			[1000, 1000, 'clipEndMs'],
			[1000, 30001, 'clipEndMs']
		] as const) {
			const response = await api.fetch(new Request('http://share.test/api/shares', {
				method: 'POST',
				headers: {
					authorization: 'Bearer local-test-token',
					'content-type': 'application/json',
					'idempotency-key': 'invalid-clip-1'
				},
				body: JSON.stringify({ ...clip, clipStartMs: start, clipEndMs: end })
			}));
			expect(response.status).toBe(400);
			expect(await response.json()).toEqual({ error: 'invalid_metadata', field });
		}
	});

	it('accepts a continuous clip that spans unselected lines with one second padding', async () => {
		const clip = {
			...metadata,
			mode: 'clip',
			durationMs: 30_000,
			lyrics: [
				{ text: 'First selected line', atMs: 2_000, endMs: 3_000 },
				{ text: 'Between selected lines', atMs: 4_000, endMs: 5_000 },
				{ text: 'Last selected line', atMs: 8_000, endMs: 9_000 }
			],
			selectedLineIndexes: [0, 2],
			clipStartMs: 1_000,
			clipEndMs: 10_000
		};
		const response = await api.fetch(
			new Request('http://share.test/api/shares', {
				method: 'POST',
				headers: {
					authorization: 'Bearer local-test-token',
					'content-type': 'application/json',
					'idempotency-key': 'valid-clip-1'
				},
				body: JSON.stringify(clip)
			})
		);

		expect(response.status).toBe(201);
		expect(await response.json()).toMatchObject({
			status: 'awaiting_upload',
			metadata: { mode: 'clip', clipStartMs: 1000, clipEndMs: 10000 }
		});
	});

	it('accepts a full-song share before probing supplies the actual media duration', async () => {
		const metadataWithoutDuration = {
			...metadata,
			durationMs: 0,
			lyrics: [{ text: 'Timed lyric', atMs: 1_000, endMs: 6_000 }]
		};
		const response = await api.fetch(
			new Request('http://share.test/api/shares', {
				method: 'POST',
				headers: {
					authorization: 'Bearer local-test-token',
					'content-type': 'application/json',
					'idempotency-key': 'full-without-duration'
				},
				body: JSON.stringify(metadataWithoutDuration)
			})
		);

		expect(response.status).toBe(201);
		expect(await response.json()).toMatchObject({
			status: 'awaiting_upload',
			metadata: { mode: 'full', durationMs: 0 }
		});
	});

	it('creates a share once when the client retries the same request', async () => {
		const request = () =>
			api.fetch(
				new Request('http://share.test/api/shares', {
					method: 'POST',
					headers: {
						authorization: 'Bearer local-test-token',
						'content-type': 'application/json',
						'idempotency-key': 'request-2'
					},
					body: JSON.stringify(metadata)
				})
			);

		const first = await request();
		const retried = await request();
		const firstBody = await first.json();

		expect(first.status).toBe(201);
		expect(retried.status).toBe(200);
		expect(await retried.json()).toEqual(firstBody);
		expect(firstBody).toMatchObject({
			status: 'awaiting_upload',
			metadata
		});
		const changedQuality = await api.fetch(
			new Request('http://share.test/api/shares', {
				method: 'POST',
				headers: {
					authorization: 'Bearer local-test-token',
					'content-type': 'application/json',
					'idempotency-key': 'request-2'
				},
				body: JSON.stringify({ ...metadata, quality: 'lossless' })
			})
		);
		expect(changedQuality.status).toBe(409);
	});

	it('lists shares and lets the owner revoke a pending share', async () => {
		const created = await api.fetch(
			new Request('http://share.test/api/shares', {
				method: 'POST',
				headers: {
					authorization: 'Bearer local-test-token',
					'content-type': 'application/json',
					'idempotency-key': 'management-request-1'
				},
				body: JSON.stringify(metadata)
			})
		);
		const share = await created.json();

		const list = await api.fetch(
			new Request('http://share.test/api/shares', {
				headers: { authorization: 'Bearer local-test-token' }
			})
		);
		expect(list.status).toBe(200);
		expect(await list.json()).toMatchObject({
			shares: [{ id: share.id, status: 'awaiting_upload' }]
		});

		const revoked = await api.fetch(
			new Request(`http://share.test/api/shares/${share.id}`, {
				method: 'DELETE',
				headers: { authorization: 'Bearer local-test-token' }
			})
		);
		expect(revoked.status).toBe(204);

		const detail = await api.fetch(
			new Request(`http://share.test/api/shares/${share.id}`, {
				headers: { authorization: 'Bearer local-test-token' }
			})
		);
		expect((await detail.json()).status).toBe('revoked');
	});

	it('publishes the listen page only after its uploaded audio is processed', async () => {
		const directory = await mkdtemp(join(tmpdir(), 'oh-mygo-share-upload-'));
		let currentTime = new Date('2026-11-16T00:00:00.000Z');
		const uploadApi = createShareApi({
			databasePath: join(directory, 'shares.sqlite'),
			mediaDirectory: join(directory, 'media'),
			adminToken: 'local-test-token',
			publicOrigin: 'https://share.example',
			now: () => new Date(currentTime),
			maxUploadBytes: 16,
			mediaProcessor: async (sourcePath: string, outputPath: string) => {
				await copyFile(sourcePath, outputPath);
				return { mimeType: 'audio/mpeg', durationMs: 180_000 };
			}
		});

		try {
			const created = await uploadApi.fetch(
				new Request('http://share.test/api/shares', {
					method: 'POST',
					headers: {
						authorization: 'Bearer local-test-token',
						'content-type': 'application/json',
						'idempotency-key': 'upload-request-1'
					},
					body: JSON.stringify(metadata)
				})
			);
			const share = await created.json();
			const coverBytes = new Uint8Array([
				0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00
			]);
			const coverUpload = await uploadApi.fetch(
				new Request(`http://share.test/api/shares/${share.id}/cover`, {
					method: 'PUT',
					headers: {
						authorization: 'Bearer local-test-token',
						'content-type': 'image/png'
					},
					body: coverBytes
				})
			);
			expect(coverUpload.status).toBe(201);
			const repeatedCover = await uploadApi.fetch(
				new Request(`http://share.test/api/shares/${share.id}/cover`, {
					method: 'PUT',
					headers: {
						authorization: 'Bearer local-test-token',
						'content-type': 'image/png'
					},
					body: coverBytes
				})
			);
			expect(repeatedCover.status).toBe(200);
			const changedCover = await uploadApi.fetch(
				new Request(`http://share.test/api/shares/${share.id}/cover`, {
					method: 'PUT',
					headers: {
						authorization: 'Bearer local-test-token',
						'content-type': 'image/png'
					},
					body: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01])
				})
			);
			expect(changedCover.status).toBe(409);

			const uploaded = await uploadApi.fetch(
				new Request(`http://share.test/api/shares/${share.id}/audio`, {
					method: 'PUT',
					headers: {
						authorization: 'Bearer local-test-token',
						'content-type': 'audio/mpeg'
					},
					body: new Uint8Array([1, 2, 3, 4])
				})
			);
			expect(uploaded.status).toBe(202);
			expect(await uploaded.json()).toEqual({ id: share.id, status: 'processing' });

			let detailResponse: Response | undefined;
			for (let attempt = 0; attempt < 100; attempt++) {
				await new Promise<void>((resolve) => setTimeout(resolve, 5));
				detailResponse = await uploadApi.fetch(
					new Request(`http://share.test/api/shares/${share.id}`, {
						headers: { authorization: 'Bearer local-test-token' }
					})
				);
				if ((await detailResponse.clone().json()).status === 'ready') break;
			}

			expect(detailResponse?.status).toBe(200);
			const detail = await detailResponse?.json();
			expect(detail).toMatchObject({ status: 'ready' });
			expect(detail.url).toMatch(/^https:\/\/share\.example\/s\//);
			expect(detail).not.toHaveProperty('mediaPath');

			const token = new URL(detail.url).pathname.split('/').at(-1);
			const page = await uploadApi.fetch(
				new Request(`http://share.test/api/public/${token}`)
			);
			expect(page.status).toBe(200);
			expect(await page.json()).toMatchObject({
				title: metadata.title,
				artists: metadata.artists,
				mode: 'full',
				coverUrl: `/api/public/${token}/cover`,
				audioUrl: `/api/public/${token}/audio`
			});
			const idempotentRetry = await uploadApi.fetch(
				new Request('http://share.test/api/shares', {
					method: 'POST',
					headers: {
						authorization: 'Bearer local-test-token',
						'content-type': 'application/json',
						'idempotency-key': 'upload-request-1'
					},
					body: JSON.stringify(metadata)
				})
			);
			expect(idempotentRetry.status).toBe(200);
			expect((await idempotentRetry.json()).url).toBe(detail.url);
			const coverResponse = await uploadApi.fetch(
				new Request(`http://share.test/api/public/${token}/cover`)
			);
			expect(coverResponse.status).toBe(200);
			expect(coverResponse.headers.get('content-type')).toBe('image/png');
			expect(new Uint8Array(await coverResponse.arrayBuffer())).toEqual(coverBytes);

			const opened = await uploadApi.fetch(
				new Request(`http://share.test/api/public/${token}/sessions`, { method: 'POST' })
			);
			expect(opened.status).toBe(201);
			const session = await opened.json();

			const unboundAudio = await uploadApi.fetch(
				new Request(`http://share.test/api/public/${token}/audio`)
			);
			expect(unboundAudio.status).toBe(401);

			const rangedAudio = await uploadApi.fetch(
				new Request(`http://share.test/api/public/${token}/audio?session=${session.sessionId}`, {
					headers: { range: 'bytes=1-2' }
				})
			);
			expect(rangedAudio.status).toBe(206);
			expect(rangedAudio.headers.get('content-range')).toBe('bytes 1-2/4');
			expect([...new Uint8Array(await rangedAudio.arrayBuffer())]).toEqual([2, 3]);

			const revoked = await uploadApi.fetch(
				new Request(`http://share.test/api/shares/${share.id}`, {
					method: 'DELETE',
					headers: { authorization: 'Bearer local-test-token' }
				})
			);
			expect(revoked.status).toBe(204);

			const newSession = await uploadApi.fetch(
				new Request(`http://share.test/api/public/${token}/sessions`, { method: 'POST' })
			);
			expect(newSession.status).toBe(410);

			currentTime = new Date('2026-11-16T00:14:59.000Z');
			const activity = await uploadApi.fetch(
				new Request(`http://share.test/api/public/${token}/sessions/${session.sessionId}/activity`, {
					method: 'POST',
					body: JSON.stringify({ playing: true }),
					headers: { 'content-type': 'application/json' }
				})
			);
			expect(activity.status).toBe(204);

			currentTime = new Date('2026-11-16T00:14:59.000Z');
			const activeAudio = await uploadApi.fetch(
				new Request(`http://share.test/api/public/${token}/audio?session=${session.sessionId}`, {
					headers: { range: 'bytes=0-1' }
				})
			);
			expect(activeAudio.status).toBe(206);

			currentTime = new Date('2026-11-16T00:29:59.000Z');
			const idleAudio = await uploadApi.fetch(
				new Request(`http://share.test/api/public/${token}/audio?session=${session.sessionId}`)
			);
			expect(idleAudio.status).toBe(410);
		} finally {
			await uploadApi.close();
			await rm(directory, { recursive: true, force: true });
		}
	});

	it('renews expiry only after an explicit page-open event and cannot revive an expired link', async () => {
		const directory = await mkdtemp(join(tmpdir(), 'oh-mygo-share-expiry-'));
		let currentTime = new Date('2026-11-16T00:00:00.000Z');
		let resolveProcessing!: () => void;
		const processingComplete = new Promise<void>((resolve) => {
			resolveProcessing = resolve;
		});
		const expiryApi = createShareApi({
			databasePath: join(directory, 'shares.sqlite'),
			mediaDirectory: join(directory, 'media'),
			adminToken: 'local-test-token',
			publicOrigin: 'https://share.example',
			now: () => new Date(currentTime),
			mediaProcessor: async (sourcePath: string, outputPath: string) => {
				await copyFile(sourcePath, outputPath);
				resolveProcessing();
				return { mimeType: 'audio/mpeg', durationMs: 180_000 };
			}
		});

		try {
			const created = await expiryApi.fetch(
				new Request('http://share.test/api/shares', {
					method: 'POST',
					headers: {
						authorization: 'Bearer local-test-token',
						'content-type': 'application/json',
						'idempotency-key': 'expiry-request-1'
					},
					body: JSON.stringify(metadata)
				})
			);
			const share = await created.json();
			await expiryApi.fetch(
				new Request(`http://share.test/api/shares/${share.id}/audio`, {
					method: 'PUT',
					headers: {
						authorization: 'Bearer local-test-token',
						'content-type': 'audio/mpeg'
					},
					body: new Uint8Array([1, 2, 3, 4])
				})
			);

			await processingComplete;
			await new Promise<void>((resolve) => setImmediate(resolve));
			let detail: Record<string, unknown> = {};
			for (let attempt = 0; attempt < 5; attempt++) {
				const response = await expiryApi.fetch(
					new Request(`http://share.test/api/shares/${share.id}`, {
						headers: { authorization: 'Bearer local-test-token' }
					})
				);
				detail = await response.json();
				if (detail.status === 'ready') break;
				await new Promise<void>((resolve) => setImmediate(resolve));
			}

			expect(detail?.expiresAt).toBe('2026-11-17T00:00:00.000Z');
			const token = new URL(String(detail?.url)).pathname.split('/').at(-1);
			const preview = await expiryApi.fetch(
				new Request(`http://share.test/api/public/${token}`)
			);
			expect(preview.status).toBe(200);
			expect((await preview.json()).expiresAt).toBe('2026-11-17T00:00:00.000Z');

			currentTime = new Date('2026-11-16T23:00:00.000Z');
			const opened = await expiryApi.fetch(
				new Request(`http://share.test/api/public/${token}/open`, { method: 'POST' })
			);
			expect(opened.status).toBe(204);

			const extended = await expiryApi.fetch(
				new Request(`http://share.test/api/shares/${share.id}`, {
					headers: { authorization: 'Bearer local-test-token' }
				})
			);
			expect((await extended.json()).expiresAt).toBe('2026-11-17T23:00:00.000Z');

			currentTime = new Date('2026-11-17T23:00:00.000Z');
			// 清理器尚未运行时，重发原键也不能拿到已到期的 URL。
			const replay = await expiryApi.fetch(new Request('http://share.test/api/shares', {
				method: 'POST', headers: { authorization: 'Bearer local-test-token', 'content-type': 'application/json',
					'idempotency-key': 'expiry-request-1' }, body: JSON.stringify(metadata)
			}));
			expect(replay.status).toBe(200);
			const expired = await replay.json();
			expect(expired.status).toBe('expired');
			expect(expired).not.toHaveProperty('url');
			const lateOpen = await expiryApi.fetch(
				new Request(`http://share.test/api/public/${token}/open`, { method: 'POST' })
			);
			expect(lateOpen.status).toBe(410);
			const expiredPage = await expiryApi.fetch(
				new Request(`http://share.test/api/public/${token}`)
			);
			expect(expiredPage.status).toBe(410);
			const expiredDetail = await expiryApi.fetch(
				new Request(`http://share.test/api/shares/${share.id}`, {
					headers: { authorization: 'Bearer local-test-token' }
				})
			);
			expect((await expiredDetail.json()).status).toBe('expired');
		} finally {
			await expiryApi.close();
			await rm(directory, { recursive: true, force: true });
		}
	});

	it('removes expired audio during the scheduled sweep', async () => {
		const directory = await mkdtemp(join(tmpdir(), 'oh-mygo-share-sweep-'));
		let currentTime = new Date('2026-11-16T00:00:00.000Z');
		let resolveProcessing!: () => void;
		const processingComplete = new Promise<void>((resolve) => {
			resolveProcessing = resolve;
		});
		const mediaDirectory = join(directory, 'media');
		const sweepApi = createShareApi({
			databasePath: join(directory, 'shares.sqlite'),
			mediaDirectory,
			adminToken: 'local-test-token',
			publicOrigin: 'https://share.example',
			now: () => new Date(currentTime),
			mediaProcessor: async (sourcePath: string, outputPath: string) => {
				await copyFile(sourcePath, outputPath);
				resolveProcessing();
				return { mimeType: 'audio/mpeg', durationMs: 180_000 };
			}
		});

		try {
			const created = await sweepApi.fetch(
				new Request('http://share.test/api/shares', {
					method: 'POST',
					headers: {
						authorization: 'Bearer local-test-token',
						'content-type': 'application/json',
						'idempotency-key': 'sweep-request-1'
					},
					body: JSON.stringify(metadata)
				})
			);
			const share = await created.json();
			await sweepApi.fetch(
				new Request(`http://share.test/api/shares/${share.id}/audio`, {
					method: 'PUT',
					headers: {
						authorization: 'Bearer local-test-token',
						'content-type': 'audio/mpeg'
					},
					body: new Uint8Array([1, 2, 3, 4])
				})
			);
			await processingComplete;
			for (let attempt = 0; attempt < 10; attempt++) {
				const detail = await sweepApi.fetch(
					new Request(`http://share.test/api/shares/${share.id}`, {
						headers: { authorization: 'Bearer local-test-token' }
					})
				);
				if ((await detail.json()).status === 'ready') break;
				await new Promise<void>((resolve) => setTimeout(resolve, 2));
			}
			expect((await readdir(mediaDirectory)).some((name) => name.endsWith('.mp3'))).toBe(true);

			currentTime = new Date('2026-11-17T00:00:00.000Z');
			await sweepApi.sweep();

			const detail = await sweepApi.fetch(
				new Request(`http://share.test/api/shares/${share.id}`, {
					headers: { authorization: 'Bearer local-test-token' }
				})
			);
			expect((await detail.json()).status).toBe('expired');
			expect(await readdir(mediaDirectory)).toEqual([]);
		} finally {
			await sweepApi.close();
			await rm(directory, { recursive: true, force: true });
		}
	});
});

describe('remote audio download', () => {
	let directory: string;

	beforeEach(async () => {
		directory = await mkdtemp(join(tmpdir(), 'oh-mygo-share-remote-'));
	});

	afterEach(async () => {
		await rm(directory, { recursive: true, force: true });
	});

	const createApi = (allowPrivateAudioHosts = true) => {
		let copies = 0;
		const api = createShareApi({
			databasePath: join(directory, 'shares.sqlite'),
			mediaDirectory: join(directory, 'media'),
			adminToken: 'local-test-token',
			allowPrivateAudioHosts,
			mediaProcessor: async (sourcePath: string, outputPath: string) => {
				copies++;
				await copyFile(sourcePath, outputPath);
				return { mimeType: 'audio/mpeg', durationMs: 180_000 };
			}
		});
		return { api, copies: () => copies };
	};

	const createRemote = (api: ReturnType<typeof createShareApi>, body: Record<string, unknown>, key: string) =>
		api.fetch(
			new Request('http://share.test/api/shares', {
				method: 'POST',
				headers: {
					authorization: 'Bearer local-test-token',
					'content-type': 'application/json',
					'idempotency-key': key
				},
				body: JSON.stringify(body)
			})
		);

	const waitForStatus = async (api: ReturnType<typeof createShareApi>, id: string, want: string) => {
		for (let attempt = 0; attempt < 100; attempt++) {
			const response = await api.fetch(
				new Request(`http://share.test/api/shares/${id}`, {
					headers: { authorization: 'Bearer local-test-token' }
				})
			);
			const detail = await response.json();
			if (detail.status === want) return detail;
			await new Promise<void>((resolve) => setTimeout(resolve, 5));
		}
		return { status: 'timeout' };
	};

	const serveAudio = async (handler: RequestListener) => {
		const server = createServer(handler);
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
		const { port } = server.address() as AddressInfo;
		return { server, port };
	};

	// 客户端只发直链，服务端下载后走同一套裁剪与发布流程；直链不进入分享快照。
	it('downloads the song and publishes it without storing the URL', async () => {
		const seen: Array<Record<string, string | string[] | undefined>> = [];
		const { server, port } = await serveAudio((request, response) => {
			seen.push(request.headers);
			response.writeHead(200, { 'content-type': 'audio/mpeg' });
			response.end(Buffer.from('remote audio bytes'));
		});
		const { api } = createApi();
		try {
			const created = await createRemote(
				api,
				{
					...metadata,
					audioUrl: `http://127.0.0.1:${port}/song.mp3`,
					audioType: 'mp3',
					audioHeaders: { referer: 'https://music.example/', 'user-agent': 'MyGo/1.0' }
				},
				'remote-success'
			);
			expect(created.status).toBe(201);
			const share = await created.json();
			expect(share.status).toBe('fetching');

			const detail = await waitForStatus(api, share.id, 'ready');
			expect(detail.status).toBe('ready');
			expect(detail.metadata).not.toHaveProperty('audioUrl');
			expect(detail.metadata).not.toHaveProperty('audioHeaders');
			expect(seen[0]?.referer).toBe('https://music.example/');
			expect(seen[0]?.['user-agent']).toBe('MyGo/1.0');
		} finally {
			await api.close();
			server.close();
		}
	});

	// 代下和校验可能先于封面完成，已发布的分享只能补齐创建时指定的那张封面。
	it('accepts only the promised cover when remote audio finishes first', async () => {
		const { server, port } = await serveAudio((_, response) => response.end('audio'));
		const { api } = createApi();
		try {
			const cover = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
			const created = await createRemote(api, {
				...metadata, audioUrl: `http://127.0.0.1:${port}/song.mp3`, audioType: 'mp3',
				coverHash: createHash('sha256').update(cover).digest('hex')
			}, 'late-cover');
			const { id } = await created.json();
			const ready = await waitForStatus(api, id, 'ready');
			expect(ready.status).toBe('ready');
			const upload = (body: Uint8Array<ArrayBuffer>) => api.fetch(new Request(`http://share.test/api/shares/${id}/cover`, {
				method: 'PUT', headers: { authorization: 'Bearer local-test-token', 'content-type': 'image/png' }, body
			}));
			expect((await upload(cover.slice(0, 8))).status).toBe(409);
			expect((await upload(cover)).status).toBe(201);
			const token = ready.url.split('/').at(-1);
			const page = await api.fetch(new Request(`http://share.test/api/public/${token}`));
			expect(await page.json()).toMatchObject({ coverUrl: `/api/public/${token}/cover`, expiresAt: ready.expiresAt });
		} finally {
			await api.close();
			server.close();
		}
	});

	// 直链失效不能被当作分享失败：状态回到 awaiting_upload，客户端还能走上传兜底。
	it('falls back to awaiting_upload when the download fails', async () => {
		const { server, port } = await serveAudio((_request, response) => {
			response.writeHead(404);
			response.end();
		});
		const { api, copies } = createApi();
		try {
			const created = await createRemote(
				api,
				{ ...metadata, audioUrl: `http://127.0.0.1:${port}/missing.mp3`, audioType: 'mp3' },
				'remote-fallback'
			);
			const share = await created.json();
			const detail = await waitForStatus(api, share.id, 'awaiting_upload');
			expect(detail.status).toBe('awaiting_upload');
			expect(copies()).toBe(0);

			const uploaded = await api.fetch(
				new Request(`http://share.test/api/shares/${share.id}/audio`, {
					method: 'PUT',
					headers: { authorization: 'Bearer local-test-token', 'content-type': 'audio/mpeg' },
					body: new Uint8Array([1, 2, 3, 4])
				})
			);
			expect(uploaded.status).toBe(202);
		} finally {
			await api.close();
			server.close();
		}
	});

	// 账号凭据不能借代下链路离开客户端。
	it('rejects credentials in the fetch headers', async () => {
		const { api } = createApi();
		try {
			const response = await createRemote(
				api,
				{
					...metadata,
					audioUrl: 'https://music.example/song.mp3',
					audioType: 'mp3',
					audioHeaders: { cookie: 'token=secret' }
				},
				'remote-secret-header'
			);
			expect(response.status).toBe(400);
			expect(await response.json()).toEqual({ error: 'invalid_metadata', field: 'audioHeaders' });
		} finally {
			await api.close();
		}
	});

	// 生产模式挡住私网与明文地址，避免服务端变成内网探测跳板。
	it('refuses private and plain-http addresses outside development', async () => {
		const { server, port } = await serveAudio((_request, response) => {
			response.writeHead(200, { 'content-type': 'audio/mpeg' });
			response.end(Buffer.from('should not be fetched'));
		});
		const { api } = createApi(false);
		try {
			const created = await createRemote(
				api,
				{ ...metadata, audioUrl: `http://127.0.0.1:${port}/song.mp3`, audioType: 'mp3' },
				'remote-private'
			);
			const share = await created.json();
			const detail = await waitForStatus(api, share.id, 'awaiting_upload');
			expect(detail.status).toBe('awaiting_upload');
		} finally {
			await api.close();
			server.close();
		}
	});

	// 直链长时间没有数据时也要回退上传，不能把任务永久留在 fetching。
	it('falls back when the download stalls', async () => {
		const { server, port } = await serveAudio(() => {
			// 故意不响应，让客户端等到 socket 空闲超时。
		});
		const api = createShareApi({
			databasePath: join(directory, 'shares.sqlite'),
			mediaDirectory: join(directory, 'media'),
			adminToken: 'local-test-token',
			allowPrivateAudioHosts: true,
			remoteFetchTimeoutMs: 100,
			mediaProcessor: async (sourcePath: string, outputPath: string) => {
				await copyFile(sourcePath, outputPath);
				return { mimeType: 'audio/mpeg', durationMs: 180_000 };
			}
		});
		try {
			const created = await createRemote(
				api,
				{ ...metadata, audioUrl: `http://127.0.0.1:${port}/song.mp3`, audioType: 'mp3' },
				'remote-stall'
			);
			const share = await created.json();
			const detail = await waitForStatus(api, share.id, 'awaiting_upload');
			expect(detail.status).toBe('awaiting_upload');
		} finally {
			await api.close();
			server.closeAllConnections();
			server.close();
		}
	});
});
