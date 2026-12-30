import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { get as httpGet, type IncomingMessage } from 'node:http';
import { get as httpsGet } from 'node:https';
import { isIP } from 'node:net';
import Database from 'better-sqlite3';
import { constants, createReadStream, createWriteStream, mkdirSync } from 'node:fs';
import { copyFile, readFile, readdir, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { processMediaFile } from './media-processor';
import type { ShareCardLayout, ShareHotComment, ShareLyricWord, ShareStagePalette, ShareStageSnapshot, ShareStageTheme, ShareStageTuning, ShareTemplate } from '../types';
import { SHARE_TEMPLATES, supportsCardVariant } from '../types';
import { SHARED_STAGE_STYLES } from '../shared-stage-styles';

const templates = new Set<string>(SHARE_TEMPLATES);
const stageStyles = new Set<string>(SHARED_STAGE_STYLES);
// 与桌面舞台的背景清单一致；url 只用于本机嵌入网页，不进分享。
const stageBackgrounds = new Set(['latent', 'common', 'monet', 'nomand', 'sora']);
// 与桌面 ai.StageTheme 的本地图标白名单一致，不能使用外部素材地址。
const stageIcons = new Set('Sun Moon Star Cloud Waves Music Heart Flower Snowflake Flame Wind Sparkles Umbrella Feather Leaf Rainbow'.split(' '));
const maxMetadataBytes = 1024 * 1024;
const maxLyrics = 5000;
const maxDurationMs = 24 * 60 * 60 * 1000;
const defaultMaxUploadBytes = 512 * 1024 * 1024;
const maxCoverBytes = 10 * 1024 * 1024;
const acceptedImageTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);
const acceptedMediaTypes = new Set([
	'audio/aac',
	'audio/flac',
	'audio/mp4',
	'audio/mpeg',
	'audio/ogg',
	'audio/wav',
	'audio/x-wav'
]);
// 客户端只解析音源，把短时效直链交给服务端代下；这些字段不进入分享快照与数据库。
const remoteAudioTypes: Record<string, string> = {
	mp3: 'audio/mpeg',
	flac: 'audio/flac',
	ogg: 'audio/ogg',
	wav: 'audio/wav',
	m4a: 'audio/mp4',
	aac: 'audio/aac'
};
// 直链只需要这几个取流头；账号 Cookie、Authorization 等凭据永远不接收。
const remoteHeaderNames = new Set(['referer', 'user-agent', 'origin', 'accept', 'accept-language']);
// 根字段沿用既有协议；defaultView 只为旧客户端兼容接收，仍不进入快照。
const metadataFields = new Set([
	'title', 'artists', 'sourceId', 'accountId', 'trackId', 'playbackId', 'quality',
	'albumTracks',
	'template', 'cardSquare', 'cardLayout', 'mode', 'durationMs', 'lyrics', 'selectedLineIndexes',
	'hotComments', 'clipStartMs', 'clipEndMs', 'fadeInMs', 'fadeOutMs', 'sourceUrl', 'coverHash',
	'stageStyle', 'stageAppearance', 'stageTheme', 'stageBg', 'stageTuning', 'stageBgTuning',
	'audioUrl', 'audioType', 'audioHeaders', 'defaultView'
]);
const cardLayoutFields = new Set([
	'version', 'variant', 'palette', 'font', 'alignment', 'textSize', 'showTranslation', 'highlight', 'breaks'
]);
const graphemeSegmenter = new Intl.Segmenter('und', { granularity: 'grapheme' });
const maxRemoteHeaders = 8;
const maxRemoteHeaderLength = 1024;
// 下载超时按整曲无损算；超时即回退客户端上传，不能让请求无限挂着。
const defaultRemoteFetchTimeoutMs = 3 * 60 * 1000;
const maxRemoteRedirects = 3;

export type ShareMetadata = ShareStageSnapshot & {
	title: string;
	artists: string;
	sourceId: string;
	accountId?: string;
	trackId: string;
	albumTracks?: Array<{ trackId: string; title: string; artists: string; durationMs: number }>;
	playbackId?: string;
	quality: 'standard' | 'high' | 'lossless';
	template: ShareTemplate;
	cardSquare: boolean;
	cardLayout?: ShareCardLayout;
	mode: 'full' | 'clip';
	durationMs: number;
	lyrics: Array<{
		text: string;
		translation?: string;
		atMs: number;
		endMs: number;
		words?: ShareLyricWord[];
		stageEndMs?: number;
	}>;
	selectedLineIndexes: number[];
	hotComments?: ShareHotComment[];
	clipStartMs?: number;
	clipEndMs?: number;
	fadeInMs?: number;
	fadeOutMs?: number;
	sourceUrl?: string;
	coverHash?: string;
};

export type ShareApiOptions = {
	databasePath: string;
	mediaDirectory: string;
	adminToken: string;
	publicOrigin?: string;
	maxUploadBytes?: number;
	maxStorageBytes?: number;
	maxConcurrentJobs?: number;
	maxAudioDurationMs?: number;
	mediaProcessor?: MediaProcessor;
	// 仅测试与本地联调允许 http 和私网地址；生产必须为 false 以挡住 SSRF。
	allowPrivateAudioHosts?: boolean;
	// 代下无数据的等待上限；测试可缩短。
	remoteFetchTimeoutMs?: number;
	now?: () => Date;
};

// RemoteAudio 是客户端解析出的音源直链，只用于本次下载，不写库、不进日志。
export type RemoteAudio = {
	url: string;
	type: string;
	headers: Record<string, string>;
};

export type ProcessedMedia = { mimeType: string; durationMs: number };
export type MediaProcessor = (
	inputPath: string,
	outputPath: string,
	metadata: ShareMetadata,
	inputMimeType: string
) => Promise<ProcessedMedia>;

export function createShareApi(options: ShareApiOptions) {
	mkdirSync(dirname(options.databasePath), { recursive: true });
	mkdirSync(options.mediaDirectory, { recursive: true });

	const db = new Database(options.databasePath);
	db.pragma('journal_mode = WAL');
	db.pragma('busy_timeout = 5000');
	db.pragma('foreign_keys = ON');
	db.exec(`
		CREATE TABLE IF NOT EXISTS shares (
			id TEXT PRIMARY KEY,
			public_token TEXT NOT NULL UNIQUE,
			status TEXT NOT NULL,
			metadata_json TEXT NOT NULL,
			idempotency_key TEXT NOT NULL UNIQUE,
			request_hash TEXT NOT NULL,
			created_at TEXT NOT NULL,
			updated_at TEXT NOT NULL,
			expires_at TEXT,
			last_opened_at TEXT,
			revoked_at TEXT,
			media_path TEXT,
			mime_type TEXT,
			input_mime_type TEXT,
			duration_ms INTEGER,
			error_code TEXT,
			cover_path TEXT,
			cover_mime_type TEXT,
			cover_hash TEXT
		)
	`);
	for (const statement of [
		'ALTER TABLE shares ADD COLUMN album_media TEXT',
		'ALTER TABLE shares ADD COLUMN input_mime_type TEXT',
		'ALTER TABLE shares ADD COLUMN error_code TEXT',
		'ALTER TABLE shares ADD COLUMN cover_path TEXT',
		'ALTER TABLE shares ADD COLUMN cover_mime_type TEXT',
		'ALTER TABLE shares ADD COLUMN cover_hash TEXT'
	]) {
		try {
			db.exec(statement);
		} catch (error) {
			if (!isDuplicateColumnError(error)) throw error;
		}
	}
	db.exec(`
		CREATE TABLE IF NOT EXISTS listen_sessions (
			id TEXT PRIMARY KEY,
			share_id TEXT NOT NULL REFERENCES shares(id),
			started_at TEXT NOT NULL,
			last_active_at TEXT NOT NULL,
			closed_at TEXT
		)
	`);
	try {
		db.exec('ALTER TABLE listen_sessions ADD COLUMN paused_at TEXT');
	} catch (error) {
		if (!isDuplicateColumnError(error)) throw error;
	}

	const findById = db.prepare<{ id: string }>('SELECT * FROM shares WHERE id = @id');
	db.exec('CREATE INDEX IF NOT EXISTS shares_reuse ON shares(request_hash, status, expires_at)');
	const findReusableShare = db.prepare<[string, string]>(`
		SELECT * FROM shares
		WHERE request_hash = ? AND status = 'ready' AND expires_at > ?
		ORDER BY expires_at DESC, id DESC LIMIT 1
	`);
	const findByPublicToken = db.prepare<{ token: string }>(
		'SELECT * FROM shares WHERE public_token = @token'
	);
	const listShares = db.prepare<[number]>(
		'SELECT * FROM shares ORDER BY updated_at DESC, id DESC LIMIT ?'
	);
	const findByIdempotencyKey = db.prepare<[{ key: string }]>(
		'SELECT id, status, metadata_json, request_hash FROM shares WHERE idempotency_key = @key'
	);
	const insertShare = db.prepare<{
		id: string;
		publicToken: string;
		status: string;
		metadata: string;
		idempotencyKey: string;
		requestHash: string;
		createdAt: string;
	}>(`
		INSERT INTO shares (
			id, public_token, status, metadata_json, idempotency_key, request_hash, created_at, updated_at
		) VALUES (
			@id, @publicToken, @status, @metadata, @idempotencyKey, @requestHash, @createdAt, @createdAt
		)
	`);
	// 等待容量期间上一份上传可能已经提交，预留时再次校验序号，防止重试写到下一首。
	const reserveUpload = db.prepare<[string, string, string, number]>(
		`UPDATE shares SET status = 'uploading', input_mime_type = ?, error_code = NULL, updated_at = ?
		 WHERE id = ? AND status IN ('awaiting_upload', 'failed') AND coalesce(json_array_length(album_media), 0) = ?`
	);
	const setProcessing = db.prepare<[string, string]>(
		"UPDATE shares SET status = 'processing', updated_at = ? WHERE id = ? AND status IN ('uploading', 'fetching')"
	);
	const setReady = db.prepare(`
		UPDATE shares SET status = @status, media_path = @path, mime_type = @mime, album_media = @files,
		input_mime_type = NULL, duration_ms = @duration, expires_at = @expiry, updated_at = @at, error_code = NULL
		WHERE id = @id AND status = 'processing'
	`);
	const markFailed = db.prepare<[string, string, string]>(`
		UPDATE shares SET status = 'failed', input_mime_type = NULL, error_code = ?, updated_at = ?
		WHERE id = ? AND status = 'processing'
	`);
	const findInterruptedJobs = db.prepare(
		"SELECT id, status, input_mime_type, metadata_json, album_media FROM shares WHERE status IN ('uploading', 'fetching', 'processing')"
	);
	const resetInterruptedUpload = db.prepare<[string, string]>(`
		UPDATE shares SET status = 'awaiting_upload', input_mime_type = NULL, error_code = NULL, updated_at = ?
		WHERE id = ? AND status = 'uploading'
	`);
	// 代下失败或服务重启都回到 awaiting_upload，由客户端接管上传。
	const resetFetching = db.prepare<[string, string]>(`
		UPDATE shares SET status = 'awaiting_upload', input_mime_type = NULL, error_code = NULL, updated_at = ?
		WHERE id = ? AND status = 'fetching'
	`);
	const setCover = db.prepare<{ id: string; path: string; mimeType: string; hash: string; at: string }>(`
		UPDATE shares SET cover_path = @path, cover_mime_type = @mimeType, cover_hash = @hash, updated_at = @at
		WHERE id = @id AND cover_path IS NULL AND (
			status IN ('awaiting_upload', 'fetching', 'processing', 'failed') OR
			(status = 'ready' AND expires_at > @at AND json_extract(metadata_json, '$.coverHash') = @hash)
		)
	`);
	const revokeShare = db.prepare<[string, string, string]>(`
		UPDATE shares SET status = 'revoked', revoked_at = ?, updated_at = ?
		WHERE id = ? AND status IN ('awaiting_upload', 'fetching', 'uploading', 'processing', 'ready', 'failed')
	`);
	const touchShare = db.prepare<[string, string, string, string, string]>(`
		UPDATE shares SET last_opened_at = ?, expires_at = ?, updated_at = ?
		WHERE public_token = ? AND status = 'ready' AND expires_at > ?
	`);
	const expireShare = db.prepare<[string, string]>(`
		UPDATE shares SET status = 'expired', updated_at = ?
		WHERE id = ? AND status = 'ready'
	`);
	const createListenSession = db.prepare<[string, string, string, string]>(`
		INSERT INTO listen_sessions (id, share_id, started_at, last_active_at) VALUES (?, ?, ?, ?)
	`);
	const findListenSession = db.prepare<[string, string]>(`
		SELECT listen_sessions.id, listen_sessions.last_active_at, listen_sessions.paused_at, listen_sessions.closed_at, shares.id AS share_id
		FROM listen_sessions
		JOIN shares ON shares.id = listen_sessions.share_id
		WHERE shares.public_token = ? AND listen_sessions.id = ?
	`);
	const touchListenSession = db.prepare<[string, string]>(
		'UPDATE listen_sessions SET last_active_at = ?, paused_at = NULL WHERE id = ? AND closed_at IS NULL'
	);
	const pauseListenSession = db.prepare<[string, string, string]>(
		'UPDATE listen_sessions SET last_active_at = ?, paused_at = ? WHERE id = ? AND closed_at IS NULL AND paused_at IS NULL'
	);
	const closeListenSession = db.prepare<[string, string]>(
		'UPDATE listen_sessions SET closed_at = ? WHERE id = ? AND closed_at IS NULL'
	);
	const closeIdleListenSessions = db.prepare<[string, string]>(`
		UPDATE listen_sessions SET closed_at = ?
		WHERE closed_at IS NULL AND last_active_at <= ?
	`);
	const findTerminalShares = db.prepare(
		"SELECT id, media_path, cover_path, album_media FROM shares WHERE status IN ('revoked', 'expired') AND (media_path IS NOT NULL OR cover_path IS NOT NULL OR album_media IS NOT NULL)"
	);
	const activeSessionExists = db.prepare<[string, string]>(`
		SELECT 1 FROM listen_sessions
		WHERE share_id = ? AND closed_at IS NULL AND last_active_at > ?
		LIMIT 1
	`);
	const clearShareFiles = db.prepare<[string, string]>(`
		UPDATE shares SET album_media = NULL, media_path = NULL, cover_path = NULL, updated_at = ?
		WHERE id = ? AND status IN ('revoked', 'expired')
	`);

	const now = options.now ?? (() => new Date());
	const maxUploadBytes = options.maxUploadBytes ?? defaultMaxUploadBytes;
	const maxStorageBytes = options.maxStorageBytes ?? 10 * 1024 * 1024 * 1024;
	const maxConcurrentJobs = options.maxConcurrentJobs ?? 2;
	const remoteFetchTimeoutMs = options.remoteFetchTimeoutMs ?? defaultRemoteFetchTimeoutMs;
	let admittedUploads = 0;
	let reservedStorage = 0;
	let admissionLock = Promise.resolve();
	let runningProcessors = 0;
	const processorWaiters: Array<() => void> = [];
	const mediaProcessor = options.mediaProcessor ?? processMediaFile;
	const publicOrigin = parsePublicOrigin(options.publicOrigin ?? 'http://localhost:3000');
	const processingJobs = new Set<Promise<void>>();
	const recoveryTask = recoverInterruptedJobs();

	return {
		async fetch(request: Request): Promise<Response> {
			await recoveryTask;
			const url = new URL(request.url);
			const parts = url.pathname.split('/').filter(Boolean);
			if (url.pathname === '/healthz' && request.method === 'GET') {
				return json({ status: 'ok' }, 200);
			}
			if (parts[0] === 'api' && parts[1] === 'shares') {
				if (!authorized(request, options.adminToken)) return json({ error: 'unauthorized' }, 401);
				if (parts.length === 3 && parts[2] === 'reuse' && request.method === 'POST') return reuseShare(request);
				if (parts.length === 2 && request.method === 'POST') return createShare(request);
				if (parts.length === 2 && request.method === 'GET') return getShares(url);
				if (parts.length === 3 && request.method === 'GET') return getShare(parts[2]);
				if (parts.length === 3 && request.method === 'DELETE') return deleteShare(parts[2]);
				if (parts.length === 4 && parts[3] === 'audio' && request.method === 'PUT') {
					return uploadAudio(request, parts[2]);
				}
				if (parts.length === 4 && parts[3] === 'cover' && request.method === 'PUT') {
					return uploadCover(request, parts[2]);
				}
				return json({ error: 'not_found' }, 404);
			}

			if (parts[0] === 'api' && parts[1] === 'public' && parts.length === 3) {
				if (request.method === 'GET') return getPublicShare(parts[2]);
			}
			if (parts[0] === 'api' && parts[1] === 'public' && parts.length === 4) {
				if (parts[3] === 'open' && request.method === 'POST') return openPublicShare(parts[2]);
				if (parts[3] === 'sessions' && request.method === 'POST') return createListenSessionFor(parts[2]);
				if (parts[3] === 'audio' && request.method === 'GET') {
					return streamPublicAudio(request, parts[2], url);
				}
				if (parts[3] === 'cover' && request.method === 'GET') {
					return streamPublicCover(parts[2]);
				}
			}
			if (
				parts[0] === 'api' &&
				parts[1] === 'public' &&
				parts.length === 6 &&
				parts[3] === 'sessions' &&
				parts[5] === 'activity' &&
				request.method === 'POST'
			) {
				return updateListenActivity(request, parts[2], parts[4]);
			}
			if (
				parts[0] === 'api' &&
				parts[1] === 'public' &&
				parts.length === 6 &&
				parts[3] === 'sessions' &&
				parts[5] === 'close' &&
				request.method === 'POST'
			) {
				return endListenSession(parts[2], parts[4]);
			}
			return json({ error: 'not_found' }, 404);
		},
		async close() {
			await recoveryTask;
			while (processingJobs.size > 0) {
				await Promise.allSettled([...processingJobs]);
			}
			await cleanupTerminalMedia();
			db.close();
		},
		async sweep() {
			await recoveryTask;
			return cleanupTerminalMedia();
		}
	};

	async function reuseShare(request: Request): Promise<Response> {
		let raw: unknown;
		try {
			raw = await readJson(request);
		} catch (error) {
			return json(
				{ error: error instanceof RangeError ? 'metadata_too_large' : 'invalid_json' },
				error instanceof RangeError ? 413 : 400
			);
		}
		const parsed = parseMetadata(raw);
		if (!parsed.ok) return json({ error: 'invalid_metadata', field: parsed.field }, 400);
		const hash = createHash('sha256').update(JSON.stringify(parsed.value)).digest('hex');
		// 复用只查询完整快照，不算一次听歌访问，也不延长原分享有效期。
		const row = findReusableShare.get(hash, now().toISOString()) as ShareRow | undefined;
		return row
			? json(shareDetails(row, publicOrigin), 200, cardLayoutHeaders(JSON.parse(row.metadata_json)))
			: new Response(null, { status: 204, headers: { 'cache-control': 'no-store', ...cardLayoutHeaders(parsed.value) } });
	}

	async function createShare(request: Request): Promise<Response> {
			const idempotencyKey = request.headers.get('idempotency-key')?.trim() ?? '';
			if (!/^[\w-]{8,128}$/.test(idempotencyKey)) {
				return json({ error: 'invalid_idempotency_key' }, 400);
			}

			let raw: unknown;
			try {
				raw = await readJson(request);
			} catch (error) {
				return json(
					{ error: error instanceof RangeError ? 'metadata_too_large' : 'invalid_json' },
					error instanceof RangeError ? 413 : 400
				);
			}

			const parsed = parseMetadata(raw);
			if (!parsed.ok) return json({ error: 'invalid_metadata', field: parsed.field }, 400);
			const remote = parsed.audio;

			const metadata = JSON.stringify(parsed.value);
			const requestHash = createHash('sha256').update(metadata).digest('hex');
			const createdAt = now().toISOString();
			const status = remote ? 'fetching' : 'awaiting_upload';
			// 事务里不能发起网络请求；先记下代下任务，提交后再启动。
			const pendingFetches: Array<{ id: string; audio: RemoteAudio; metadata: ShareMetadata }> = [];
			const outcome = db.transaction(() => {
				const existing = findByIdempotencyKey.get({ key: idempotencyKey }) as
					| { id: string; status: string; metadata_json: string; request_hash: string }
					| undefined;
				if (existing) {
					return existing.request_hash === requestHash
						? { kind: 'existing' as const, row: existing }
						: { kind: 'conflict' as const };
				}

				const id = randomUUID();
				insertShare.run({
					id,
					publicToken: randomBytes(32).toString('base64url'),
					status,
					metadata,
					idempotencyKey,
					requestHash,
					createdAt
				});
				if (remote) pendingFetches.push({ id, audio: remote, metadata: parsed.value });
				return json(
					{ id, status, metadata: parsed.value },
					201,
					{ location: `/api/shares/${id}`, ...cardLayoutHeaders(parsed.value) }
				);
			}).immediate();

			if (outcome instanceof Response) {
				for (const pending of pendingFetches) {
					startRemoteAudio(pending.id, pending.audio, pending.metadata);
				}
				return outcome;
			}
			if (outcome.kind === 'conflict') return json({ error: 'idempotency_conflict' }, 409);
			// 幂等回放也要在清理器运行前拦住刚过期的链接。
			if (outcome.row.status === 'ready') return getShare(outcome.row.id);
			return json(
				{
					id: outcome.row.id,
					status: outcome.row.status,
					metadata: JSON.parse(outcome.row.metadata_json)
				},
				200,
				cardLayoutHeaders(JSON.parse(outcome.row.metadata_json))
			);
	}

	function getShare(id: string): Response {
		const row = findById.get({ id }) as ShareRow | undefined;
		if (row?.status === 'ready' && (!row.expires_at || Date.parse(row.expires_at) <= now().getTime())) {
			expireShare.run(now().toISOString(), id);
			row.status = 'expired';
			scheduleCleanup();
		}
		return row
			? json(shareDetails(row, publicOrigin), 200, cardLayoutHeaders(JSON.parse(row.metadata_json)))
			: json({ error: 'not_found' }, 404);
	}

	function getShares(url: URL): Response {
		const requestedLimit = Number(url.searchParams.get('limit') ?? 50);
		if (!Number.isInteger(requestedLimit) || requestedLimit < 1 || requestedLimit > 100) {
			return json({ error: 'invalid_limit' }, 400);
		}
		const timestamp = now().toISOString();
		db.prepare(`
			UPDATE shares SET status = 'expired', updated_at = ?
			WHERE status = 'ready' AND expires_at <= ?
		`).run(timestamp, timestamp);
		scheduleCleanup();

		const rows = listShares.all(requestedLimit) as ShareRow[];
		return json(
			{
				shares: rows.map((row) => {
					const metadata = JSON.parse(row.metadata_json) as ShareMetadata;
					return {
						id: row.id,
						status: row.status,
						title: metadata.title,
						artists: metadata.artists,
						mode: metadata.mode,
						template: metadata.template,
						cardSquare: metadata.cardSquare,
						createdAt: row.created_at,
						...(row.status === 'ready' ? { url: `${publicOrigin}/s/${row.public_token}` } : {}),
						...(row.expires_at ? { expiresAt: row.expires_at } : {}),
						...(row.last_opened_at ? { lastOpenedAt: row.last_opened_at } : {}),
						...(row.error_code ? { error: row.error_code } : {})
					};
				})
			},
			200
		);
	}

	function deleteShare(id: string): Response {
		const timestamp = now().toISOString();
		if (revokeShare.run(timestamp, timestamp, id).changes === 1) {
			scheduleCleanup();
			return new Response(null, { status: 204 });
		}

		const row = findById.get({ id }) as ShareRow | undefined;
		if (!row) return json({ error: 'not_found' }, 404);
		return json({ error: row.status === 'revoked' ? 'already_revoked' : 'cannot_revoke' }, 409);
	}

	// 上传和代下共用同一份并发与磁盘预留，代下不能绕过既有上限。
	async function reserveJob(contentLength: number): Promise<Response | { release: () => void; maxBytes: number }> {
		const previousAdmission = admissionLock;
		let unlockAdmission!: () => void;
		admissionLock = new Promise<void>((resolve) => { unlockAdmission = resolve; });
		await previousAdmission;
		let reservation = 0;
		try {
			if (admittedUploads >= maxConcurrentJobs) return json({ error: 'processing_busy' }, 429, { 'retry-after': '5' });
			// 同时预留输入和输出空间；拒绝新任务，不清除仍有效的分享。
			reservation = 2 * (Number.isSafeInteger(contentLength) && contentLength > 0 ? contentLength : maxUploadBytes);
			if (await mediaStorageBytes() + reservedStorage + reservation > maxStorageBytes) {
				return json({ error: 'storage_limit_exceeded' }, 507);
			}
			admittedUploads++;
			reservedStorage += reservation;
		} finally { unlockAdmission(); }
		let released = false;
		return {
			maxBytes: Math.min(maxUploadBytes, reservation / 2),
			release: () => {
				if (released) return;
				released = true;
				admittedUploads--;
				reservedStorage -= reservation;
			}
		};
	}

	function startRemoteAudio(id: string, audio: RemoteAudio, metadata: ShareMetadata): void {
		trackProcessing(fetchRemoteAudio(id, audio, metadata));
	}

	async function fetchRemoteAudio(id: string, audio: RemoteAudio, metadata: ShareMetadata): Promise<void> {
		const mimeType = remoteAudioTypes[audio.type];
		const inputPath = join(options.mediaDirectory, `.${id}.upload`);
		if (!mimeType) {
			resetFetching.run(now().toISOString(), id);
			return;
		}
		let admitted: { release: () => void; maxBytes: number };
		try {
			const reservation = await reserveJob(0);
			if (reservation instanceof Response) {
				// 忙或空间不足时不占住这次请求，直接交回客户端上传。
				console.error('share remote fetch skipped', id, reservation.status);
				resetFetching.run(now().toISOString(), id);
				return;
			}
			admitted = reservation;
		} catch {
			resetFetching.run(now().toISOString(), id);
			return;
		}
		try {
			const bytes = await downloadRemoteAudio(audio, inputPath, admitted.maxBytes, options.allowPrivateAudioHosts === true);
			if (bytes === 0) throw new Error('empty_audio');
			setProcessing.run(now().toISOString(), id);
			trackProcessing(processUpload(id, inputPath, mimeType, metadata).finally(admitted.release));
		} catch (error) {
			// 直链过期、CDN 拒绝、超时或地址校验不通过都不算最终失败，让客户端走上传兜底。
			// 只记录原因，不打印直链。
			console.error('share remote fetch failed', id, error instanceof Error ? error.message : String(error));
			await rm(inputPath, { force: true }).catch(() => undefined);
			resetFetching.run(now().toISOString(), id);
			admitted.release();
		}
	}

	async function downloadRemoteAudio(
		audio: RemoteAudio,
		destination: string,
		maxBytes: number,
		allowPrivate: boolean
	): Promise<number> {
		let current = new URL(audio.url);
		// 用 node:http(s) 而不是全局 fetch：SvelteKit 会在请求上下文里包装 fetch，
		// 代下必须脱离请求生命周期，超时和中断才可靠。
		const deadline = Date.now() + remoteFetchTimeoutMs;
		for (let hop = 0; hop <= maxRemoteRedirects; hop++) {
			// 每一跳都重新校验，重定向不能把请求带去内网地址。
			await assertRemoteAddress(current, allowPrivate);
			const remaining = deadline - Date.now();
			if (remaining <= 0) throw new Error('audio_fetch_timeout');
			const response = await getRemote(current, audio.headers, remaining);
			if (response.statusCode && response.statusCode >= 300 && response.statusCode < 400) {
				const location = response.headers.location;
				response.resume();
				if (!location) throw new Error('audio_redirect_missing');
				current = new URL(location, current);
				continue;
			}
			if (!response.statusCode || response.statusCode < 200 || response.statusCode >= 300) {
				response.resume();
				throw new Error('audio_fetch_failed');
			}
			return await writeBoundedUpload(
				Readable.toWeb(response) as unknown as ReadableStream<Uint8Array>,
				destination,
				maxBytes
			);
		}
		throw new Error('audio_redirect_limit');
	}

	// socket 空闲超时按无新数据计算，避免慢连接把代下任务一直挂在 fetching。
	function getRemote(url: URL, headers: Record<string, string>, timeoutMs: number): Promise<IncomingMessage> {
		return new Promise((resolve, reject) => {
			const client = url.protocol === 'https:' ? httpsGet : httpGet;
			const request = client(url, { headers, timeout: timeoutMs });
			request.setTimeout(timeoutMs, () => request.destroy(new Error('audio_fetch_timeout')));
			request.on('response', resolve);
			request.on('error', reject);
		});
	}

	function uploadPath(id: string, files: AlbumFile[]) {
		// 上传完成和临时文件回收可能交错，下一首不能复用上一首的输入文件。
		return join(options.mediaDirectory, `.${id}${files.length ? '-' + files.length : ''}.upload`);
	}
	async function uploadAudio(request: Request, id: string): Promise<Response> {
		const row = findById.get({ id }) as ShareRow | undefined;
		if (!row) return json({ error: 'not_found' }, 404);
		const metadata = JSON.parse(row.metadata_json) as ShareMetadata;
		const files = albumFiles(row);
		const index = new URL(request.url).searchParams.get('track');
		if (metadata.albumTracks ? index !== String(files.length) || files.length >= metadata.albumTracks.length : index !== null) {
			return json({ error: 'unexpected_track' }, 409);
		}
		if (row.status !== 'awaiting_upload' && row.status !== 'failed') {
			return json({ error: 'upload_not_allowed' }, 409);
		}

		const mimeType = normalizeMediaType(request.headers.get('content-type'));
		if (!mimeType || !acceptedMediaTypes.has(mimeType)) {
			return json({ error: 'unsupported_media_type' }, 415);
		}
		const contentLength = Number(request.headers.get('content-length') ?? 0);
		if (Number.isFinite(contentLength) && contentLength > maxUploadBytes) {
			return json({ error: 'upload_too_large' }, 413);
		}
		if (!request.body) return json({ error: 'missing_audio' }, 400);
		const admitted = await reserveJob(contentLength);
		if (admitted instanceof Response) return admitted;
		const releaseReservation = admitted.release;

		if (reserveUpload.run(mimeType, now().toISOString(), id, files.length).changes !== 1) {
			releaseReservation();
			return json({ error: 'upload_not_allowed' }, 409);
		}

		const inputPath = uploadPath(id, files);
		try {
			const uploadedBytes = await writeBoundedUpload(request.body, inputPath, admitted.maxBytes);
			if (uploadedBytes === 0) throw new Error('empty_audio');
			setProcessing.run(now().toISOString(), id);
			trackProcessing(processUpload(id, inputPath, mimeType, metadata, files).finally(releaseReservation));
			return json({ id, status: 'processing' }, 202);
		} catch (error) {
			releaseReservation();
			await rm(inputPath, { force: true }).catch(() => undefined);
			resetInterruptedUpload.run(now().toISOString(), id);
			if (error instanceof UploadTooLargeError) return json({ error: 'upload_too_large' }, 413);
			if (error instanceof Error && error.message === 'empty_audio') {
				return json({ error: 'empty_audio' }, 400);
			}
			return json({ error: 'upload_failed' }, 400);
		}
	}

	async function uploadCover(request: Request, id: string): Promise<Response> {
		const row = findById.get({ id }) as ShareRow | undefined;
		if (!row) return json({ error: 'not_found' }, 404);
		// 音频可能抢在封面前就绪；只收创建时约定的封面，落库时再检查一次过期与撤销。
		const expectedHash = (JSON.parse(row.metadata_json) as ShareMetadata).coverHash;
		const acceptsCover = (share: ShareRow) => share.status === 'ready'
			? expectedHash && share.expires_at && share.expires_at > now().toISOString()
			: ['awaiting_upload', 'fetching', 'processing', 'failed'].includes(share.status);
		if (!acceptsCover(row)) {
			return json({ error: 'cover_not_allowed' }, 409);
		}

		const mimeType = request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
		if (!mimeType || !acceptedImageTypes.has(mimeType)) {
			return json({ error: 'unsupported_media_type' }, 415);
		}
		const contentLength = Number(request.headers.get('content-length') ?? 0);
		if (Number.isFinite(contentLength) && contentLength > maxCoverBytes) {
			return json({ error: 'cover_too_large' }, 413);
		}
		if (!request.body) return json({ error: 'missing_cover' }, 400);
		const previousAdmission = admissionLock;
		let unlockAdmission!: () => void;
		admissionLock = new Promise<void>((resolve) => { unlockAdmission = resolve; });
		await previousAdmission;
		const coverReservation = 2 * (Number.isSafeInteger(contentLength) && contentLength > 0 ? contentLength : maxCoverBytes);
		try {
			if (await mediaStorageBytes() + reservedStorage + coverReservation > maxStorageBytes) return json({ error: 'storage_limit_exceeded' }, 507);
			reservedStorage += coverReservation;
		} finally { unlockAdmission(); }

		const temporaryPath = join(options.mediaDirectory, `.${id}.${randomUUID()}.cover-upload`);
		try {
			const bytesWritten = await writeBoundedUpload(request.body, temporaryPath, Math.min(maxCoverBytes, coverReservation / 2));
			const bytes = await readFile(temporaryPath);
			if (bytesWritten === 0 || !validImageSignature(mimeType, bytes)) {
				throw new Error('invalid_cover');
			}
			const hash = createHash('sha256').update(bytes).digest('hex');
			const current = findById.get({ id }) as ShareRow | undefined;
			if (!current || !acceptsCover(current)) {
				return json({ error: 'cover_not_allowed' }, 409);
			}
			if (expectedHash && hash !== expectedHash) return json({ error: 'cover_conflict' }, 409);
			if (current.cover_hash) {
				return current.cover_hash === hash
					? json({ id, status: 'cover_uploaded' }, 200)
					: json({ error: 'cover_conflict' }, 409);
			}

			const coverPath = join(options.mediaDirectory, `${id}.cover-${hash}`);
			try {
				await copyFile(temporaryPath, coverPath, constants.COPYFILE_EXCL);
			} catch (error) {
				if (!(isNodeError(error) && error.code === 'EEXIST')) throw error;
			}
			if (setCover.run({ id, path: coverPath, mimeType, hash, at: now().toISOString() }).changes !== 1) {
				const winner = findById.get({ id }) as ShareRow | undefined;
				if (winner?.cover_hash === hash) {
					return json({ id, status: 'cover_uploaded' }, 200);
				}
				await rm(coverPath, { force: true });
				return json({ error: 'cover_not_allowed' }, 409);
			}
			return json({ id, status: 'cover_uploaded' }, 201);
		} catch (error) {
			if (error instanceof UploadTooLargeError) return json({ error: 'cover_too_large' }, 413);
			return json({ error: 'invalid_cover' }, 400);
		} finally {
			reservedStorage -= coverReservation;
			await rm(temporaryPath, { force: true }).catch(() => undefined);
		}
	}

	async function processUpload(
		id: string,
		inputPath: string,
		mimeType: string,
		metadata: ShareMetadata,
		files: AlbumFile[] = []
	): Promise<void> {
		// 重启恢复的持久任务也经过同一个并发门禁，避免一次拉起全部 FFmpeg。
		if (runningProcessors >= maxConcurrentJobs) await new Promise<void>((resolve) => processorWaiters.push(resolve));
		else runningProcessors++;
		const outputPath = join(options.mediaDirectory, `${id}${metadata.albumTracks ? '-' + files.length : ''}${mediaExtension(mimeType)}`);
		try {
			const processed = await mediaProcessor(inputPath, outputPath, metadata, mimeType);
			const outputStat = await stat(outputPath);
			if (
				outputStat.size === 0 ||
				!acceptedMediaTypes.has(processed.mimeType) ||
				!Number.isSafeInteger(processed.durationMs) ||
				processed.durationMs <= 0 ||
				processed.durationMs > (options.maxAudioDurationMs ?? maxDurationMs) ||
				outputStat.size > maxUploadBytes
			) {
				throw new Error('invalid_processed_audio');
			}

			const timestamp = now();
			const expiresAt = new Date(timestamp.getTime() + 24 * 60 * 60 * 1000).toISOString();
			if (metadata.albumTracks) files.push({ path: outputPath, mimeType: processed.mimeType, durationMs: processed.durationMs });
			const duration = metadata.albumTracks ? files.reduce((sum, file) => sum + file.durationMs, 0) : processed.durationMs;
			if (duration > (options.maxAudioDurationMs ?? maxDurationMs)) throw new Error('album_too_long');
			// 在同一次写入中记录曲目和发布状态。最后一首之前既没有公开链接，也不能创建会话。
			const complete = !metadata.albumTracks || files.length === metadata.albumTracks.length;
			const updated = setReady.run({
				status: complete ? 'ready' : 'awaiting_upload', duration, expiry: complete ? expiresAt : null,
				path: metadata.albumTracks ? null : outputPath, mime: metadata.albumTracks ? null : processed.mimeType,
				files: metadata.albumTracks ? JSON.stringify(files) : null, at: timestamp.toISOString(), id
			}).changes;
			if (updated === 0) {
				await rm(outputPath, { force: true });
				await cleanupTerminalMedia();
			}
		} catch (error) {
			// 只记录原因，不打印直链；缺了这条线上失败只能看到笼统的 processing_failed。
			console.error('share media processing failed', id, error instanceof Error ? error.message : String(error));
			await rm(outputPath, { force: true }).catch(() => undefined);
			markFailed.run('media_processing_failed', now().toISOString(), id);
		} finally {
			await rm(inputPath, { force: true }).catch(() => undefined);
			const next = processorWaiters.shift();
			if (next) next();
			else runningProcessors--;
		}
	}

	async function mediaStorageBytes(): Promise<number> {
		let total = 0;
		for (const entry of await readdir(options.mediaDirectory, { withFileTypes: true })) {
			if (entry.isFile()) total += (await stat(join(options.mediaDirectory, entry.name)).catch(() => null))?.size ?? 0;
		}
		return total;
	}

	function getPublicShare(token: string): Response {
		const row = findByPublicToken.get({ token }) as ShareRow | undefined;
		if (!row) return json({ error: 'not_found' }, 404);
		const accessError = publicAccessError(row);
		if (accessError) return accessError;

		const metadata = JSON.parse(row.metadata_json) as ShareMetadata;
		const files = albumFiles(row);
		// 公开页只需要曲序与实测时长，不下发来源 ID、文件路径或其他管理字段。
		const albumTracks = metadata.albumTracks?.map(({ title, artists }, i) => ({
			title, artists, durationMs: files[i].durationMs
		}));
		const selected = new Set(metadata.selectedLineIndexes);
		const sourceLyrics = metadata.lyrics.flatMap((source, index) => {
			const clipped = metadata.mode === 'clip'
				? clipLyric(source, metadata.clipStartMs!, metadata.clipEndMs!)
				: { line: source, offset: 0 };
			return clipped ? [{ ...clipped, index }] : [];
		});
		const publicIndex = new Map(sourceLyrics.map(({ index }, position) => [index, position]));
		const lyrics = sourceLyrics.map(({ line, index }) => ({
			...line,
			selected: selected.has(index)
		}));
		const cardLayout = metadata.cardLayout && {
			...metadata.cardLayout,
			...(metadata.cardLayout.highlight === undefined ? {} : { highlight: publicIndex.get(metadata.cardLayout.highlight) }),
			...(metadata.cardLayout.breaks === undefined ? {} : {
				breaks: metadata.cardLayout.breaks.flatMap(({ line, positions }) => {
					const index = publicIndex.get(line);
					if (index === undefined) return [];
					const { line: lyric, offset } = sourceLyrics[index];
					if (offset === null) return [];
					const length = [...lyric.text.replace(/[\r\n\u2028\u2029]/g, '')].length;
					const visible = positions.map(at => at - offset).filter(at => at > 0 && at < length);
					return visible.length ? [{ line: index, positions: visible }] : [];
				})
			})
		};

		return json({
			token,
			title: metadata.title,
			artists: metadata.artists,
			template: metadata.template,
			cardSquare: metadata.cardSquare,
			...(cardLayout ? { cardLayout } : {}),
			...parseStageSnapshot(metadata),
			mode: metadata.mode,
			durationMs: row.duration_ms,
			...(albumTracks ? { albumTracks } : {}),
			lyrics,
			...(metadata.hotComments?.length ? { hotComments: metadata.hotComments } : {}),
			...(row.cover_path ? { coverUrl: `/api/public/${token}/cover` } : {}),
			...(metadata.sourceUrl ? { sourceUrl: metadata.sourceUrl } : {}),
			audioUrl: `/api/public/${token}/audio`,
			expiresAt: row.expires_at,
			available: true
		}, 200, cardLayoutHeaders(metadata));
	}

	function openPublicShare(token: string): Response {
		const row = findByPublicToken.get({ token }) as ShareRow | undefined;
		if (!row) return json({ error: 'not_found' }, 404);
		const accessError = publicAccessError(row);
		if (accessError) return accessError;

		const timestamp = now();
		const at = timestamp.toISOString();
		const expiresAt = new Date(timestamp.getTime() + 24 * 60 * 60 * 1000).toISOString();
		const changed = touchShare.run(at, expiresAt, at, token, at).changes;
		return changed === 1
			? new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } })
			: json({ error: 'expired' }, 410);
	}

	function createListenSessionFor(token: string): Response {
		const row = findByPublicToken.get({ token }) as ShareRow | undefined;
		if (!row) return json({ error: 'not_found' }, 404);
		const accessError = publicAccessError(row);
		if (accessError) return accessError;

		const sessionId = randomBytes(24).toString('base64url');
		const timestamp = now().toISOString();
		createListenSession.run(sessionId, row.id, timestamp, timestamp);
		return json(
			{
				sessionId,
				audioUrl: `/api/public/${token}/audio?session=${sessionId}`
			},
			201
		);
	}

	async function updateListenActivity(request: Request, token: string, sessionId: string): Promise<Response> {
		const session = validListenSession(token, sessionId);
		if (!session) return json({ error: 'session_expired' }, 410);
		let state: unknown;
		try {
			state = await readJson(request);
		} catch {
			return json({ error: 'invalid_json' }, 400);
		}
		if (!isRecord(state) || typeof state.playing !== 'boolean') {
			return json({ error: 'invalid_activity' }, 400);
		}

		const timestamp = now().toISOString();
		// 重复暂停消息不能把连续暂停的十五分钟重新计时。
		if (state.playing) touchListenSession.run(timestamp, sessionId);
		else pauseListenSession.run(timestamp, timestamp, sessionId);
		return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
	}

	function endListenSession(token: string, sessionId: string): Response {
		const session = validListenSession(token, sessionId);
		if (!session) return json({ error: 'session_expired' }, 410);
		closeListenSession.run(now().toISOString(), sessionId);
		scheduleCleanup();
		return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
	}

	async function streamPublicAudio(request: Request, token: string, url: URL): Promise<Response> {
		const sessionId = url.searchParams.get('session');
		if (!sessionId) return json({ error: 'session_required' }, 401);
		const session = validListenSession(token, sessionId);
		if (!session) return json({ error: 'session_expired' }, 410);

		const row = findByPublicToken.get({ token }) as ShareRow | undefined;
		if (!row) return json({ error: 'media_unavailable' }, 404);
		const index = url.searchParams.get('track') ?? '0';
		if (!/^(0|[1-9]\d{0,2})$/.test(index)) return json({ error: 'invalid_track' }, 400);
		const file = row.album_media ? albumFiles(row)[Number(index)] :
			index === '0' ? { path: row.media_path, mimeType: row.mime_type } : undefined;
		if (!file?.path || !file.mimeType) return json({ error: 'media_unavailable' }, 404);
		let mediaStat;
		try {
			mediaStat = await stat(file.path);
		} catch {
			return json({ error: 'media_unavailable' }, 404);
		}
		if (!mediaStat.isFile() || mediaStat.size <= 0) return json({ error: 'media_unavailable' }, 404);

		const range = parseRange(request.headers.get('range'), mediaStat.size);
		if (range === 'invalid') {
			return new Response(null, {
				status: 416,
				headers: { 'content-range': `bytes */${mediaStat.size}`, 'cache-control': 'no-store' }
			});
		}

		const start = range?.start ?? 0;
		const end = range?.end ?? mediaStat.size - 1;
		const stream = createReadStream(file.path, { start, end });
		const headers = new Headers({
			'accept-ranges': 'bytes',
			'cache-control': 'no-store',
			'content-type': file.mimeType,
			'content-length': String(end - start + 1),
			'etag': `"${row.id}-${index}-${mediaStat.size}"`
		});
		if (range) headers.set('content-range', `bytes ${start}-${end}/${mediaStat.size}`);
		return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, {
			status: range ? 206 : 200,
			headers
		});
	}

	async function streamPublicCover(token: string): Promise<Response> {
		const row = findByPublicToken.get({ token }) as ShareRow | undefined;
		if (!row) return json({ error: 'not_found' }, 404);
		const accessError = publicAccessError(row);
		if (accessError) return accessError;
		if (!row.cover_path || !row.cover_mime_type) return json({ error: 'cover_unavailable' }, 404);

		try {
			const coverStat = await stat(row.cover_path);
			const stream = createReadStream(row.cover_path);
			return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, {
				status: 200,
				headers: {
					'cache-control': 'no-store',
					'content-length': String(coverStat.size),
					'content-security-policy': "default-src 'none'",
					'content-type': row.cover_mime_type,
					'x-content-type-options': 'nosniff'
				}
			});
		} catch {
			return json({ error: 'cover_unavailable' }, 404);
		}
	}

	function validListenSession(token: string, sessionId: string) {
		const session = findListenSession.get(token, sessionId) as
			| { id: string; last_active_at: string; closed_at: string | null; share_id: string }
			| undefined;
		if (!session || session.closed_at) return null;

		const cutoff = now().getTime() - 15 * 60 * 1000;
		if (Date.parse(session.last_active_at) <= cutoff) {
			closeListenSession.run(now().toISOString(), sessionId);
			scheduleCleanup();
			return null;
		}

		const share = findById.get({ id: session.share_id }) as ShareRow | undefined;
		if (!share || (share.status !== 'ready' && share.status !== 'revoked' && share.status !== 'expired')) {
			return null;
		}
		if (share.status === 'ready' && share.expires_at && Date.parse(share.expires_at) <= now().getTime()) {
			expireShare.run(now().toISOString(), share.id);
			scheduleCleanup();
		}
		return session;
	}

	function trackProcessing(job: Promise<void>): void {
		processingJobs.add(job);
		void job.then(
			() => processingJobs.delete(job),
			() => processingJobs.delete(job)
		);
	}

	function scheduleCleanup(): void {
		trackProcessing(cleanupTerminalMedia().then(() => undefined));
	}

	async function recoverInterruptedJobs(): Promise<void> {
		const timestamp = now().toISOString();
		const rows = findInterruptedJobs.all() as Array<{
			id: string;
			status: string;
			input_mime_type: string | null;
			album_media: string | null;
			metadata_json: string;
		}>;

		for (const row of rows) {
			const inputPath = uploadPath(row.id, albumFiles(row));
			if (row.status === 'uploading') {
				await rm(inputPath, { force: true }).catch(() => undefined);
				resetInterruptedUpload.run(timestamp, row.id);
				continue;
			}

			// 代下无法从中断处续传，重启后一律交回客户端上传。
			if (row.status === 'fetching') {
				await rm(inputPath, { force: true }).catch(() => undefined);
				resetFetching.run(timestamp, row.id);
				continue;
			}

			if (!row.input_mime_type || !acceptedMediaTypes.has(row.input_mime_type)) {
				markFailed.run('processing_interrupted', timestamp, row.id);
				continue;
			}

			try {
				const inputStat = await stat(inputPath);
				if (!inputStat.isFile() || inputStat.size === 0) throw new Error('upload_missing');
				trackProcessing(
					processUpload(
						row.id,
						inputPath,
						row.input_mime_type,
						JSON.parse(row.metadata_json) as ShareMetadata, albumFiles(row)
					)
				);
			} catch {
				await rm(inputPath, { force: true }).catch(() => undefined);
				markFailed.run('processing_interrupted', now().toISOString(), row.id);
			}
		}
	}

	async function cleanupTerminalMedia(): Promise<number> {
		const timestamp = now();
		const timestampText = timestamp.toISOString();
		const cutoffText = new Date(timestamp.getTime() - 15 * 60 * 1000).toISOString();
		db.prepare(`
			UPDATE shares SET status = 'expired', updated_at = ?
			WHERE status = 'ready' AND expires_at <= ?
		`).run(timestampText, timestampText);
		// 取消或断线后未交齐的专辑也要释放空间，给重试保留一天。
		db.prepare(`UPDATE shares SET status = 'expired', updated_at = ?
			WHERE status IN ('awaiting_upload','failed') AND updated_at <= ?
			AND json_type(metadata_json, '$.albumTracks') = 'array'`).run(timestampText, new Date(timestamp.getTime() - 86400000).toISOString());
		closeIdleListenSessions.run(timestampText, cutoffText);

		const rows = findTerminalShares.all() as Array<{
			id: string;
			media_path: string | null;
			album_media: string | null;
			cover_path: string | null;
		}>;
		let cleaned = 0;
		for (const row of rows) {
			if (activeSessionExists.get(row.id, cutoffText)) continue;
			const removed = await Promise.all([
				...albumFiles(row).map(file => rm(file.path, { force: true }).then(() => true, () => false)),
				row.media_path ? rm(row.media_path, { force: true }).then(() => true, () => false) : true,
				row.cover_path ? rm(row.cover_path, { force: true }).then(() => true, () => false) : true
			]);
			if (!removed.every(Boolean)) continue;
			clearShareFiles.run(timestampText, row.id);
			cleaned++;
		}
		return cleaned;
	}

	function publicAccessError(row: ShareRow): Response | null {
		if (row.status === 'revoked') return json({ error: 'revoked' }, 410);
		if (row.status === 'expired') return json({ error: 'expired' }, 410);
		if (row.status !== 'ready') return json({ error: 'not_found' }, 404);
		if (!row.expires_at || Date.parse(row.expires_at) <= now().getTime()) {
			expireShare.run(now().toISOString(), row.id);
			scheduleCleanup();
			return json({ error: 'expired' }, 410);
		}
		return null;
	}
}

type AlbumFile = { path: string; mimeType: string; durationMs: number };

function albumFiles(row: { album_media: string | null }): AlbumFile[] {
	return row.album_media ? JSON.parse(row.album_media) : [];
}
type ShareRow = {
	id: string;
	public_token: string;
	status: string;
	metadata_json: string;
	idempotency_key: string;
	request_hash: string;
	created_at: string;
	updated_at: string;
	expires_at: string | null;
	last_opened_at: string | null;
	revoked_at: string | null;
	media_path: string | null;
	album_media: string | null;
	mime_type: string | null;
	duration_ms: number | null;
	error_code: string | null;
	cover_path: string | null;
	cover_mime_type: string | null;
	cover_hash: string | null;
};

class UploadTooLargeError extends Error {}

type ByteRange = { start: number; end: number };

function parseRange(header: string | null, size: number): ByteRange | null | 'invalid' {
	if (header === null) return null;
	const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
	if (!match || (!match[1] && !match[2])) return 'invalid';

	if (!match[1]) {
		const suffixLength = Number(match[2]);
		if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) return 'invalid';
		return { start: Math.max(0, size - suffixLength), end: size - 1 };
	}

	const start = Number(match[1]);
	const requestedEnd = match[2] ? Number(match[2]) : size - 1;
	if (
		!Number.isSafeInteger(start) ||
		!Number.isSafeInteger(requestedEnd) ||
		start < 0 ||
		start >= size ||
		requestedEnd < start
	) {
		return 'invalid';
	}
	return { start, end: Math.min(requestedEnd, size - 1) };
}

async function writeBoundedUpload(
	body: ReadableStream<Uint8Array>,
	destination: string,
	maxBytes: number
): Promise<number> {
	let total = 0;
	const limiter = new Transform({
		transform(chunk: Buffer, _encoding, callback) {
			total += chunk.byteLength;
			if (total > maxBytes) callback(new UploadTooLargeError());
			else callback(null, chunk);
		}
	});
	await pipeline(
		Readable.from(body as unknown as AsyncIterable<Uint8Array>),
		limiter,
		createWriteStream(destination, { flags: 'wx', mode: 0o600 })
	);
	return total;
}

function shareDetails(row: ShareRow, publicOrigin: string): Record<string, unknown> {
	return {
		id: row.id,
		status: row.status,
		metadata: JSON.parse(row.metadata_json),
		...(row.album_media ? { completedTracks: albumFiles(row).length } : {}),
		...(row.status === 'ready' ? { url: `${publicOrigin}/s/${row.public_token}` } : {}),
		...(row.expires_at ? { expiresAt: row.expires_at } : {}),
		...(row.last_opened_at ? { lastOpenedAt: row.last_opened_at } : {}),
		...(row.error_code ? { error: row.error_code } : {})
	};
}

function parsePublicOrigin(value: string): string {
	const parsed = new URL(value);
	if (
		(parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
		parsed.username.length > 0 ||
		parsed.pathname !== '/' ||
		parsed.search.length > 0 ||
		parsed.hash.length > 0
	) {
		throw new Error('PUBLIC_ORIGIN must be an HTTP(S) origin');
	}
	return parsed.origin;
}

function normalizeMediaType(value: string | null): string | null {
	if (!value) return null;
	const normalized = value.split(';', 1)[0].trim().toLowerCase();
	return acceptedMediaTypes.has(normalized) ? normalized : null;
}

function mediaExtension(mimeType: string): string {
	const extensions: Record<string, string> = {
		'audio/aac': '.aac',
		'audio/flac': '.flac',
		'audio/mp4': '.m4a',
		'audio/mpeg': '.mp3',
		'audio/ogg': '.ogg',
		'audio/wav': '.wav',
		'audio/x-wav': '.wav'
	};
	return extensions[mimeType];
}

function validImageSignature(mimeType: string, bytes: Uint8Array): boolean {
	if (mimeType === 'image/jpeg') {
		return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
	}
	if (mimeType === 'image/png') {
		return (
			bytes.length >= 8 &&
			bytes[0] === 0x89 &&
			bytes[1] === 0x50 &&
			bytes[2] === 0x4e &&
			bytes[3] === 0x47 &&
			bytes[4] === 0x0d &&
			bytes[5] === 0x0a &&
			bytes[6] === 0x1a &&
			bytes[7] === 0x0a
		);
	}
	return (
		mimeType === 'image/webp' &&
		bytes.length >= 12 &&
		String.fromCharCode(...bytes.subarray(0, 4)) === 'RIFF' &&
		String.fromCharCode(...bytes.subarray(8, 12)) === 'WEBP'
	);
}

// 代下的 SSRF 边界：生产只允许 HTTPS 公网地址；测试可显式放开私网。
async function assertRemoteAddress(url: URL, allowPrivate: boolean): Promise<void> {
	if (url.protocol !== 'https:' && !(allowPrivate && url.protocol === 'http:')) {
		throw new Error('audio_url_unsafe');
	}
	if (url.username.length > 0 || url.password.length > 0) throw new Error('audio_url_unsafe');
	if (allowPrivate) return;
	// URL.hostname 对 IPv6 带方括号，lookup 不认。
	const hostname = url.hostname.replace(/^\[|\]$/g, '');
	const addresses = await lookup(hostname, { all: true, verbatim: true });
	if (addresses.length === 0 || addresses.some(({ address }) => !isPublicAddress(address))) {
		throw new Error('audio_url_unsafe');
	}
}

function isPublicAddress(address: string): boolean {
	if (isIP(address) === 4) {
		const parts = address.split('.');
		const a = Number(parts[0]);
		const b = Number(parts[1]);
		return !(
			a === 0 || a === 10 || a === 127 || a >= 224 ||
			(a === 100 && b >= 64 && b <= 127) ||
			(a === 169 && b === 254) ||
			(a === 172 && b >= 16 && b <= 31) ||
			(a === 192 && (b === 0 || b === 168)) ||
			(a === 198 && (b === 18 || b === 19))
		);
	}
	if (isIP(address) === 6) {
		const normalized = address.toLowerCase();
		if (normalized === '::' || normalized === '::1') return false;
		const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(normalized);
		if (mapped) return isPublicAddress(mapped[1]);
		return !/^(fc|fd|fe8|fe9|fea|feb)/.test(normalized);
	}
	return false;
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
	return error instanceof Error && 'code' in error;
}

function isDuplicateColumnError(error: unknown): boolean {
	return error instanceof Error && /duplicate column name/i.test(error.message);
}

function authorized(request: Request, expectedToken: string): boolean {
	const match = /^Bearer (.+)$/.exec(request.headers.get('authorization') ?? '');
	if (!match || expectedToken.length === 0) return false;
	const provided = Buffer.from(match[1]);
	const expected = Buffer.from(expectedToken);
	return provided.length === expected.length && timingSafeEqual(provided, expected);
}

async function readJson(request: Request): Promise<unknown> {
	const contentLength = Number(request.headers.get('content-length') ?? 0);
	if (Number.isFinite(contentLength) && contentLength > maxMetadataBytes) {
		throw new RangeError('metadata too large');
	}
	if (!request.body) throw new SyntaxError('missing body');

	const reader = request.body.getReader();
	const chunks: Uint8Array[] = [];
	let length = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			length += value.byteLength;
			if (length > maxMetadataBytes) {
				await reader.cancel();
				throw new RangeError('metadata too large');
			}
			chunks.push(value);
		}
	} finally {
		reader.releaseLock();
	}
	return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function parseMetadata(
	value: unknown
): { ok: true; value: ShareMetadata; audio?: RemoteAudio } | { ok: false; field: string } {
	if (!isRecord(value)) return { ok: false, field: 'body' };
	const unknownField = Object.keys(value).find((field) => !metadataFields.has(field));
	if (unknownField) return { ok: false, field: unknownField };
	const title = boundedText(value.title, 500);
	const artists =
		typeof value.artists === 'string' && value.artists.length <= 1000 ? value.artists.trim() : null;
	const sourceId = boundedText(value.sourceId, 128);
	const accountId =
		value.accountId === undefined
			? undefined
			: typeof value.accountId === 'string' && value.accountId.length <= 512
				? value.accountId.trim()
				: null;
	const trackId = boundedText(value.trackId, 512);
	const playbackId =
		value.playbackId === undefined
			? undefined
			: typeof value.playbackId === 'string' && value.playbackId.length <= 512
				? value.playbackId.trim()
				: null;
	const quality = value.quality;
	const template = value.template;
	const cardSquare = value.cardSquare;
	const mode = value.mode;
	const durationMs = value.durationMs;
	if (!title) return { ok: false, field: 'title' };
	if (artists === null) return { ok: false, field: 'artists' };
	if (!sourceId) return { ok: false, field: 'sourceId' };
	if (accountId === null) return { ok: false, field: 'accountId' };
	if (!trackId) return { ok: false, field: 'trackId' };
	if (playbackId === null) return { ok: false, field: 'playbackId' };
	if (quality !== 'standard' && quality !== 'high' && quality !== 'lossless') {
		return { ok: false, field: 'quality' };
	}
	if (typeof template !== 'string' || !templates.has(template)) return { ok: false, field: 'template' };
	if (typeof cardSquare !== 'boolean') return { ok: false, field: 'cardSquare' };
	if (mode !== 'full' && mode !== 'clip') return { ok: false, field: 'mode' };
	if (!isIntegerInRange(durationMs, 0, maxDurationMs)) return { ok: false, field: 'durationMs' };
	if (mode === 'clip' && durationMs === 0) return { ok: false, field: 'durationMs' };
	if (!Array.isArray(value.lyrics) || value.lyrics.length > maxLyrics) {
		return { ok: false, field: 'lyrics' };
	}

	const lyrics: ShareMetadata['lyrics'] = [];
	for (const line of value.lyrics) {
		if (!isRecord(line)) return { ok: false, field: 'lyrics' };
		const text = boundedText(line.text, 4000);
		const translation =
			line.translation === undefined
				? undefined
				: typeof line.translation === 'string' && line.translation.length <= 4000
					? line.translation.trim()
					: null;
		if (
			!text ||
			translation === null ||
			!isIntegerInRange(line.atMs, 0, durationMs || maxDurationMs) ||
			!isIntegerInRange(line.endMs, line.atMs + 1, durationMs || maxDurationMs)
		) {
			return { ok: false, field: 'lyrics' };
		}
		const stageEndMs = line.stageEndMs;
		if (stageEndMs !== undefined && !isIntegerInRange(stageEndMs, line.atMs + 1, line.endMs)) return { ok: false, field: 'stageEndMs' };
		let words: ShareLyricWord[] | undefined;
		if (line.words !== undefined) {
			if (!Array.isArray(line.words) || line.words.length > 2000) return { ok: false, field: 'words' };
			words = [];
			for (const word of line.words) {
				if (!isRecord(word) || typeof word.text !== 'string' || !word.text.trim() || word.text.length > 4000 ||
					!isIntegerInRange(word.startMs, line.atMs, line.endMs - 1) ||
					!isIntegerInRange(word.endMs, word.startMs + 1, line.endMs) ||
					(words.length > 0 && word.startMs < words[words.length - 1].startMs)) {
					return { ok: false, field: 'words' };
				}
				words.push({ text: word.text, startMs: word.startMs, endMs: word.endMs });
			}
		}
		lyrics.push({
			text,
			...(translation ? { translation } : {}),
			atMs: line.atMs,
			endMs: line.endMs,
			...(stageEndMs !== undefined ? { stageEndMs } : {}),
			...(words ? { words } : {})
		});
	}

	if (!Array.isArray(value.selectedLineIndexes)) return { ok: false, field: 'selectedLineIndexes' };
	const selectedLineIndexes: number[] = [];
	const seen = new Set<number>();
	for (const index of value.selectedLineIndexes) {
		if (!isIntegerInRange(index, 0, maxLyrics) || index >= lyrics.length || seen.has(index)) {
			return { ok: false, field: 'selectedLineIndexes' };
		}
		seen.add(index);
		selectedLineIndexes.push(index);
	}
	selectedLineIndexes.sort((left, right) => left - right);

	let hotComments: ShareHotComment[] | undefined;
	if (value.hotComments !== undefined) {
		if (!Array.isArray(value.hotComments) || value.hotComments.length > 10) return { ok: false, field: 'hotComments' };
		hotComments = [];
		for (const comment of value.hotComments) {
			if (!isRecord(comment) || typeof comment.text !== 'string' || !comment.text.trim() ||
				[...comment.text].length > 140 || typeof comment.author !== 'string' || comment.author.length > 128 ||
				!isIntegerInRange(comment.likes, 0, Number.MAX_SAFE_INTEGER)) return { ok: false, field: 'hotComments' };
			hotComments.push({ text: comment.text.trim(), author: comment.author, likes: comment.likes });
		}
	}

	let clipStartMs: number | undefined;
	let clipEndMs: number | undefined;
	if (mode === 'clip') {
		if (selectedLineIndexes.length === 0) return { ok: false, field: 'selectedLineIndexes' };
		if (!isIntegerInRange(value.clipStartMs, 0, durationMs)) return { ok: false, field: 'clipStartMs' };
		if (!isIntegerInRange(value.clipEndMs, value.clipStartMs + 1, durationMs)) {
			return { ok: false, field: 'clipEndMs' };
		}
		// 选句用于歌词展示，音频按分享者确认的起止点裁切。
		clipStartMs = value.clipStartMs;
		clipEndMs = value.clipEndMs;
	} else if (value.clipStartMs !== undefined || value.clipEndMs !== undefined) {
		return { ok: false, field: 'clipRange' };
	}
	let fadeInMs: number | undefined;
	let fadeOutMs: number | undefined;
	if (mode === 'clip') {
		if (value.fadeInMs !== undefined && !isIntegerInRange(value.fadeInMs, 0, 3000)) return { ok: false, field: 'fadeInMs' };
		if (value.fadeOutMs !== undefined && !isIntegerInRange(value.fadeOutMs, 0, 3000)) return { ok: false, field: 'fadeOutMs' };
		if ((value.fadeInMs ?? 0) + (value.fadeOutMs ?? 0) > clipEndMs! - clipStartMs!) return { ok: false, field: 'fadeInMs' };
		if (value.fadeInMs) fadeInMs = value.fadeInMs;
		if (value.fadeOutMs) fadeOutMs = value.fadeOutMs;
	} else if (value.fadeInMs !== undefined || value.fadeOutMs !== undefined) {
		return { ok: false, field: 'fadeInMs' };
	}

	let cardLayout: ShareCardLayout | undefined;
	if (value.cardLayout !== undefined) {
		const parsedLayout = parseCardLayout(value.cardLayout, template as ShareTemplate, lyrics, selectedLineIndexes, clipStartMs, clipEndMs);
		if (!parsedLayout.ok) return { ok: false, field: parsedLayout.field };
		cardLayout = parsedLayout.value;
	}

	let sourceUrl: string | undefined;
	if (value.sourceUrl !== undefined) {
		if (typeof value.sourceUrl !== 'string' || value.sourceUrl.length > 2048) {
			return { ok: false, field: 'sourceUrl' };
		}
		try {
			const source = new URL(value.sourceUrl);
			if (
				(source.protocol !== 'http:' && source.protocol !== 'https:') ||
				source.username.length > 0 ||
				source.href.includes('@')
			) {
				return { ok: false, field: 'sourceUrl' };
			}
			sourceUrl = source.toString();
		} catch {
			return { ok: false, field: 'sourceUrl' };
		}
	}
	// 直链只随本次请求进来，不放进 metadata：快照哈希和复用记录都保持稳定。
	let audio: RemoteAudio | undefined;
	if (value.audioUrl !== undefined) {
		if (typeof value.audioUrl !== 'string' || value.audioUrl.length > 4096) {
			return { ok: false, field: 'audioUrl' };
		}
		let parsedURL: URL;
		try {
			parsedURL = new URL(value.audioUrl);
		} catch {
			return { ok: false, field: 'audioUrl' };
		}
		if (
			(parsedURL.protocol !== 'https:' && parsedURL.protocol !== 'http:') ||
			parsedURL.username.length > 0 ||
			parsedURL.password.length > 0
		) {
			return { ok: false, field: 'audioUrl' };
		}
		if (typeof value.audioType !== 'string' || !remoteAudioTypes[value.audioType]) {
			return { ok: false, field: 'audioType' };
		}
		const headers = parseRemoteHeaders(value.audioHeaders);
		if (headers === null) return { ok: false, field: 'audioHeaders' };
		audio = { url: parsedURL.toString(), type: value.audioType, headers };
	} else if (value.audioType !== undefined || value.audioHeaders !== undefined) {
		return { ok: false, field: 'audioUrl' };
	}

	let coverHash: string | undefined;
	if (value.coverHash !== undefined) {
		if (typeof value.coverHash !== 'string' || !/^[a-f0-9]{64}$/.test(value.coverHash)) {
			return { ok: false, field: 'coverHash' };
		}
		coverHash = value.coverHash;
	}

	let albumTracks: ShareMetadata['albumTracks'];
	if (value.albumTracks !== undefined) {
		// 专辑只接受逐首上传，不把整张专辑当成一条直链或一段剪辑。
		if (mode !== 'full' || audio || lyrics.length || !Array.isArray(value.albumTracks) ||
			!value.albumTracks.length || value.albumTracks.length > 200) return { ok: false, field: 'albumTracks' };
		albumTracks = [];
		for (const item of value.albumTracks) {
			if (!isRecord(item)) return { ok: false, field: 'albumTracks' };
			const trackId = boundedText(item.trackId, 512), title = boundedText(item.title, 500);
			if (!trackId || !title || typeof item.artists !== 'string' || item.artists.length > 1000 ||
				!isIntegerInRange(item.durationMs, 0, maxDurationMs)) return { ok: false, field: 'albumTracks' };
			albumTracks.push({ trackId, title, artists: item.artists.trim(), durationMs: item.durationMs });
		}
	}
	return {
		ok: true,
		value: {
			title,
			artists,
			sourceId,
			...(accountId ? { accountId } : {}),
			trackId,
			...(albumTracks ? { albumTracks } : {}),
			...(playbackId ? { playbackId } : {}),
			quality,
			template: template as ShareMetadata['template'],
			cardSquare,
			...parseStageSnapshot(value),
			mode,
			...(cardLayout ? { cardLayout } : {}),
			durationMs,
			lyrics,
			selectedLineIndexes,
			...(hotComments?.length ? { hotComments } : {}),
			...(clipStartMs === undefined ? {} : { clipStartMs, clipEndMs }),
			...(fadeInMs === undefined ? {} : { fadeInMs }),
			...(fadeOutMs === undefined ? {} : { fadeOutMs }),
			...(sourceUrl ? { sourceUrl } : {}),
			...(coverHash ? { coverHash } : {})
		},
		...(audio ? { audio } : {})
	};
}

type SourceLine = ShareMetadata['lyrics'][number];

// 校验与公开读取共用同一半开区间；不可把间奏或两个词之间的空档当成选中的歌词。
function lineInClip(line: SourceLine, start: number, end: number): boolean {
	return (line.stageEndMs ?? line.endMs) > start && line.atMs < end &&
		(!line.words?.length || line.words.some(w => w.endMs > start && w.startMs < end));
}

function clipLyric(source: SourceLine, start: number, end: number) {
	if (!lineInClip(source, start, end)) return null;
	const line: SourceLine = {
		...source,
		atMs: Math.max(0, source.atMs - start),
		endMs: Math.min(end, source.endMs) - start
	};
	if (source.stageEndMs !== undefined) line.stageEndMs = Math.min(end, source.stageEndMs) - start;
	let offset: number | null = 0;
	if (source.words?.length) {
		const kept = source.words.filter(w => w.endMs > start && w.startMs < end);
		line.words = kept.map(w => ({
			text: w.text, startMs: Math.max(0, w.startMs - start), endMs: Math.min(w.endMs, end) - start
		}));
		if (kept.length !== source.words.length || source.atMs < start || (source.stageEndMs ?? source.endMs) > end) {
			// 截去的词不能从整句或整行译文中再次出现。只在能逐字对齐时迁移原断点。
			delete line.translation;
			const joined = kept.map(w => w.text).join('');
			line.text = joined.trim();
			const before = source.words.slice(0, source.words.indexOf(kept[0])).map(w => w.text).join('');
			const original = source.words.map(w => w.text).join('');
			const prefix = before + joined.slice(0, joined.length - joined.trimStart().length);
			offset = original.trim() === source.text && original.startsWith(joined, before.length)
				? [...prefix.trimStart().replace(/[\r\n\u2028\u2029]/g, '')].length : null;
		}
	}
	return { line, offset };
}
function parseCardLayout(
	value: unknown,
	template: ShareTemplate,
	lyrics: ShareMetadata['lyrics'],
	selectedLineIndexes: number[],
	clipStartMs?: number,
	clipEndMs?: number
): { ok: true; value: ShareCardLayout } | { ok: false; field: string } {
	if (!isRecord(value) || Object.keys(value).some((field) => !cardLayoutFields.has(field))) {
		return { ok: false, field: 'cardLayout' };
	}
	if (value.version !== 1) return { ok: false, field: 'cardLayout.version' };
	if (typeof value.variant !== 'string' || !supportsCardVariant(template, value.variant)) return { ok: false, field: 'cardLayout.variant' };
	if (value.palette !== '' && value.palette !== 'light' && value.palette !== 'dark' && value.palette !== 'monochrome') {
		return { ok: false, field: 'cardLayout.palette' };
	}
	if (value.font !== '' && value.font !== 'serif') return { ok: false, field: 'cardLayout.font' };
	if (value.alignment !== '' && value.alignment !== 'left') return { ok: false, field: 'cardLayout.alignment' };
	if (value.textSize !== '' && value.textSize !== 'small' && value.textSize !== 'large') {
		return { ok: false, field: 'cardLayout.textSize' };
	}
	if (typeof value.showTranslation !== 'boolean') return { ok: false, field: 'cardLayout.showTranslation' };

	const selected = new Set(selectedLineIndexes);
	const inClip = (index: number) => clipStartMs === undefined ||
		lineInClip(lyrics[index], clipStartMs, clipEndMs!);
	if (clipStartMs !== undefined && selectedLineIndexes.some((index) => !inClip(index))) {
		return { ok: false, field: 'selectedLineIndexes' };
	}
	let highlight: number | undefined;
	if (value.highlight !== undefined) {
		if (!isIntegerInRange(value.highlight, 0, lyrics.length - 1) || !selected.has(value.highlight) || !inClip(value.highlight)) {
			return { ok: false, field: 'cardLayout.highlight' };
		}
		highlight = value.highlight;
	}

	let breaks: ShareCardLayout['breaks'];
	if (value.breaks !== undefined) {
		if (!Array.isArray(value.breaks) || value.breaks.length > lyrics.length) return { ok: false, field: 'cardLayout.breaks' };
		breaks = [];
		const seenLines = new Set<number>();
		for (const entry of value.breaks) {
			if (!isRecord(entry) || Object.keys(entry).some((field) => field !== 'line' && field !== 'positions') ||
				!isIntegerInRange(entry.line, 0, lyrics.length - 1) || !selected.has(entry.line) || !inClip(entry.line) ||
				seenLines.has(entry.line) || !Array.isArray(entry.positions)) {
				return { ok: false, field: 'cardLayout.breaks' };
			}
			seenLines.add(entry.line);
			const text = lyrics[entry.line].text.replace(/\r\n|[\r\n\u2028\u2029]/g, '');
			const codePoints = [...text];
			const boundaries = new Set<number>([0]);
			let offset = 0;
			for (const segment of graphemeSegmenter.segment(text)) {
				offset += [...segment.segment].length;
				boundaries.add(offset);
			}
			let previous = 0;
			for (const position of entry.positions) {
				if (!isIntegerInRange(position, 1, codePoints.length - 1) || position <= previous || !boundaries.has(position)) {
					return { ok: false, field: 'cardLayout.breaks' };
				}
				previous = position;
			}
			if (entry.positions.length) breaks.push({ line: entry.line, positions: [...entry.positions] as number[] });
		}
		breaks.sort((left, right) => left.line - right.line);
	}

	return {
		ok: true,
		value: {
			version: 1,
			variant: value.variant,
			palette: value.palette,
			font: value.font,
			alignment: value.alignment,
			textSize: value.textSize,
			showTranslation: value.showTranslation,
			...(highlight === undefined ? {} : { highlight }),
			...(breaks?.length ? { breaks } : {})
		}
	};
}

// 只接受取流必需的头；遇到 Cookie、Authorization 等凭据直接拒绝整个请求。
function parseRemoteHeaders(value: unknown): Record<string, string> | null {
	if (value === undefined) return {};
	if (!isRecord(value)) return null;
	const entries = Object.entries(value);
	if (entries.length > maxRemoteHeaders) return null;
	const headers: Record<string, string> = {};
	for (const [name, raw] of entries) {
		const key = name.toLowerCase();
		if (!remoteHeaderNames.has(key) || typeof raw !== 'string' || raw.length > maxRemoteHeaderLength) return null;
		// 换行会把一个头拆成两个，必须挡在写入请求之前。
		if (/[\r\n\0]/.test(raw)) return null;
		headers[key] = raw;
	}
	return headers;
}

// 舞台是可选快照；任何字段无效都丢弃整块，保留分享并由播放器做封面取色。
function parseStageSnapshot(value: Record<string, unknown>): ShareStageSnapshot {
	const { stageStyle, stageAppearance, stageTheme, stageBg, stageTuning, stageBgTuning } = value;
	if (stageStyle !== undefined && (typeof stageStyle !== 'string' || !stageStyles.has(stageStyle))) return {};
	if (stageAppearance !== undefined && stageAppearance !== 'light' && stageAppearance !== 'dark') return {};
	const theme = stageTheme === undefined ? undefined : parseStageTheme(stageTheme);
	if (theme === null) return {};
	// 嵌入网页背景是上传者的私人地址，分享端已经降级过，这里再挡一次。
	const bg = typeof stageBg === 'string' && stageBackgrounds.has(stageBg) && stageBg !== 'url' ? stageBg : undefined;
	const tuning = stageTuning === undefined ? undefined : parseStageTuning(stageTuning);
	const bgTuning = stageBgTuning === undefined ? undefined : parseStageTuning(stageBgTuning);
	return {
		...(stageStyle === undefined ? {} : { stageStyle }),
		...(stageAppearance === undefined ? {} : { stageAppearance }),
		...(theme === undefined ? {} : { stageTheme: theme }),
		...(bg === undefined ? {} : { stageBg: bg }),
		...(tuning === undefined ? {} : { stageTuning: tuning }),
		...(bgTuning === undefined ? {} : { stageBgTuning: bgTuning })
	};
}

// 样式参数的结构属于舞台包，服务端不认字段名，只守住体量、层数和值类型：
// 舞台对缺字段有默认值、对多余字段直接忽略，所以这里丢掉违规项比丢掉整套参数更划算。
function parseStageTuning(value: unknown): ShareStageTuning | undefined {
	if (!isRecord(value)) return undefined;
	const tuning = pruneStageTuning(value, 1);
	if (!tuning || !Object.keys(tuning).length) return undefined;
	return JSON.stringify(tuning).length > 16 * 1024 ? undefined : tuning;
}

function pruneStageTuning(value: Record<string, unknown>, depth: number): ShareStageTuning | undefined {
	if (depth > 3 || Object.keys(value).length > 64) return undefined;
	const tuning: ShareStageTuning = {};
	for (const [key, item] of Object.entries(value)) {
		if (!key || key.length > 64) continue;
		if (item === null || typeof item === 'boolean') tuning[key] = item;
		else if (typeof item === 'number') { if (Number.isFinite(item)) tuning[key] = item; }
		else if (typeof item === 'string') tuning[key] = item.slice(0, 200);
		else if (isRecord(item)) {
			const nested = pruneStageTuning(item, depth + 1);
			if (nested) tuning[key] = nested;
		}
		// 数组、函数和其余类型一律丢弃：舞台参数里没有它们的合法用途。
	}
	return Object.keys(tuning).length ? tuning : undefined;
}

function parseStageTheme(value: unknown): ShareStageTheme | null {
	if (!isRecord(value) || Object.keys(value).some((key) => !['light', 'dark', 'wordColors', 'lyricsIcons'].includes(key))) return null;
	const light = parseStagePalette(value.light);
	const dark = parseStagePalette(value.dark);
	if (!light || !dark) return null;
	const theme: ShareStageTheme = { light, dark };
	if (value.wordColors !== undefined) {
		if (!Array.isArray(value.wordColors) || value.wordColors.length > 20) return null;
		theme.wordColors = [];
		for (const entry of value.wordColors) {
			if (!isRecord(entry) || Object.keys(entry).length !== 2 || typeof entry.word !== 'string' ||
				!entry.word.trim() || [...entry.word].length > 48 || !isStageColor(entry.color)) return null;
			theme.wordColors.push({ word: entry.word, color: entry.color });
		}
	}
	if (value.lyricsIcons !== undefined) {
		if (!Array.isArray(value.lyricsIcons) || value.lyricsIcons.length > 12) return null;
		theme.lyricsIcons = [];
		for (const icon of value.lyricsIcons) {
			if (typeof icon !== 'string' || !stageIcons.has(icon)) return null;
			theme.lyricsIcons.push(icon);
		}
	}
	return theme;
}

function parseStagePalette(value: unknown): ShareStagePalette | null {
	if (!isRecord(value) || Object.keys(value).length !== 4) return null;
	const { background, primary, secondary, accent } = value;
	return isStageColor(background) && isStageColor(primary) && isStageColor(secondary) && isStageColor(accent)
		? { background, primary, secondary, accent }
		: null;
}

function isStageColor(value: unknown): value is string {
	return typeof value === 'string' && value.length === 7 && /^#[a-f0-9]{6}$/i.test(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function boundedText(value: unknown, maximum: number): string | null {
	if (typeof value !== 'string') return null;
	const text = value.trim();
	return text.length > 0 && text.length <= maximum ? text : null;
}

function isIntegerInRange(value: unknown, minimum: number, maximum: number): value is number {
	return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum && value <= maximum;
}

function cardLayoutHeaders(metadata: Pick<ShareMetadata, 'cardLayout' | 'albumTracks'>): Record<string, string> {
	return {
		...(metadata.cardLayout?.version === 1 ? { 'X-MyGo-Card-Layout': '1' } : {}),
		...(metadata.albumTracks ? { 'X-MyGo-Album': '1' } : {})
	};
}

function json(
	body: Record<string, unknown>,
	status: number,
	headers: Record<string, string> = {}
): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: {
			'content-type': 'application/json; charset=utf-8',
			'cache-control': 'no-store',
			...headers
		}
	});
}
