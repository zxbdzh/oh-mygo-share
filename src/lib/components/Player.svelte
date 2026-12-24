<script lang="ts">
	import { onDestroy, onMount, tick, untrack } from 'svelte';
	import LyricCard from './LyricCard.svelte';
	import { lyricCard } from '../lyric-card';
	import mark from '../assets/favicon.svg';
	import SharedStage from './SharedStage.svelte';
	import StageSettings from './StageSettings.svelte';
	import { SHARED_STAGE_STYLES } from '../shared-stage-styles';
	import { createAudioSpectrum } from '../stage-audio';
	import { stagePreferences, type StageIntensity, type StageLanguage } from '../stage';
	import type { Session, ShareMetadata } from '../types';

	type Props = {
		share: ShareMetadata;
		token: string;
	};

	let { share, token }: Props = $props();
	// 路由按 token 创建实例，旧请求迟到时只关闭原链接下的会话。
	const publicPath = untrack(() => `/api/public/${token}`);
	let shell: HTMLDivElement;
	let canFullscreen = $state(false);
	let fullscreen = $state(false);
	let controlsHidden = $state(false);
	let settingsOpen = $state(false);
	let hideTimer: ReturnType<typeof setTimeout> | undefined;
	let audio = $state<HTMLAudioElement | null>(null);
	let sessionId = $state<string | null>(null);
	let audioUrl = $state('');
	let playing = $state(false);
	let currentTimeMs = $state(0);
	let pendingSeekMs: number | undefined;
	let durationMs = $state(untrack(() => share.durationMs));
	let volume = $state(0.85);
	let busy = $state(false);
	let errorMessage = $state('');
	const card = $derived(lyricCard(share));
	const playLabel = $derived(share.mode === 'clip' ? '播放片段' : '播放整首');
	// 首次真正开始播放才挂载舞台，之后只切可见性，不重建舞台、音频或会话。
	let view = $state<'intro' | 'stage' | 'card'>(untrack(() => card ? 'intro' : 'stage'));
	let unavailable = $state(untrack(() => share.available === false));
	let disposed = false;
	let stageButton = $state<HTMLButtonElement>();
	let cardButton = $state<HTMLButtonElement>();
	// 样式默认莫奈；空串在样式列表里代表经典 Flow，与「未指定」同值，因此显式排除。
	let stageStyle = $state<string>(untrack(() => {
		const style = share.stageStyle;
		return style && SHARED_STAGE_STYLES.some((id) => id === style) ? style : 'monet';
	}));
	let stageIntensity = $state<StageIntensity>('standard');
	let stageLanguage = $state<StageLanguage>('bilingual');
	let stageSparks = $state(false);
	let sparksAvailable = $state(false);
	let stageHotComments = $state(true);
	let preferencesLoaded = $state(false);
	let spectrum: ReturnType<typeof createAudioSpectrum> | undefined;
	const getLevels = () => spectrum?.levels() ?? null;
	let activityInterval: ReturnType<typeof setInterval> | undefined;
	const chromeHidden = $derived(controlsHidden && !settingsOpen && !errorMessage);

	onMount(() => {
		if (unavailable) return;
		try {
			const saved = stagePreferences(JSON.parse(localStorage.getItem('oh-mygo-share:stage:v1') ?? '{}'));
			stageIntensity = saved.intensity;
			stageLanguage = saved.language;
			stageSparks = saved.sparks;
			stageHotComments = saved.hotComments;
		} catch {
			// 禁用存储或旧数据损坏时仍可正常收听，只是不记住显示偏好。
		}
		preferencesLoaded = true;
		void fetch(`${publicPath}/open`, { method: 'POST' })
			.then((response) => {
				if (disposed || response.ok) return;
				if (response.status === 410 || response.status === 404) markUnavailable();
				else if (!busy && !sessionId) errorMessage = '未能更新有效期，播放时将重新检查。';
			})
			.catch(() => {
				if (!busy && !sessionId) errorMessage = '网络暂不可用，播放时将重新检查。';
			});
		canFullscreen = document.fullscreenEnabled;
		const syncFullscreen = () => { fullscreen = document.fullscreenElement === shell; };
		document.addEventListener('fullscreenchange', syncFullscreen);
		return () => document.removeEventListener('fullscreenchange', syncFullscreen);
	});

	onDestroy(() => {
		disposed = true;
		audio?.pause();
		closeSession();
		spectrum?.destroy();
	});

	function markUnavailable() {
		unavailable = true;
		audio?.pause();
		closeSession();
	}

	async function switchView(next: 'stage' | 'card') {
		view = next;
		revealControls();
		await tick();
		// 触发切换的按钮已不可见，键盘焦点随视图落到对应的切回入口。
		(next === 'stage' ? cardButton : stageButton)?.focus({ preventScroll: true });
	}

	function revealControls(event?: PointerEvent) {
		clearTimeout(hideTimer);
		controlsHidden = false;
		// 暂停时保留播放入口，按住进度条期间也要一直能看到当前位置。
		if (view === 'stage' && playing && !settingsOpen && !event?.buttons) {
			hideTimer = setTimeout(() => {
				// 键盘正操作控件时，播放条和为它让位的字幕必须保持同一个可见状态。
				controlsHidden = !shell?.querySelector(':is(.stage-toolbar, .identity) :focus-visible');
			}, 3000);
		}
	}

	$effect(() => {
		revealControls();
		return () => clearTimeout(hideTimer);
	});

	async function toggleFullscreen() {
		try {
			if (document.fullscreenElement === shell) await document.exitFullscreen();
			else await shell.requestFullscreen();
		} catch {
			errorMessage = document.fullscreenElement === shell ? '无法退出全屏，请使用浏览器的退出操作。' : '浏览器未能进入全屏。';
		}
	}

	$effect(() => {
		if (!preferencesLoaded) return;
		const saved = { style: stageStyle, intensity: stageIntensity, language: stageLanguage, sparks: stageSparks, hotComments: stageHotComments };
		try { localStorage.setItem('oh-mygo-share:stage:v1', JSON.stringify(saved)); } catch {}
	});

	async function ensureSession(): Promise<boolean> {
		if (sessionId && audioUrl) return true;
		try {
			const response = await fetch(`${publicPath}/sessions`, { method: 'POST' });
			if (response.status === 410 || response.status === 404) {
				markUnavailable();
				return false;
			}
			if (!response.ok) throw new Error('session_failed');
			const result = (await response.json()) as Session;
			if (typeof result.sessionId !== 'string' || !result.sessionId || typeof result.audioUrl !== 'string' || !result.audioUrl) {
				throw new Error('invalid_session');
			}
			sessionId = result.sessionId;
			if (disposed || unavailable || !audio) {
				closeSession();
				return false;
			}
			audioUrl = result.audioUrl;
			audio.src = result.audioUrl;
			return true;
		} catch {
			errorMessage = '暂时无法开始收听，请检查网络后点击播放重试。';
			return false;
		}
	}

	async function togglePlayback() {
		if (!audio || busy || unavailable || disposed) return;
		if (playing) {
			audio.pause();
			return;
		}
		// 锁住整个准备阶段，避免在会话已创建、媒体还未就绪时重复点击。
		busy = true;
		errorMessage = '';
		try {
			spectrum ??= createAudioSpectrum(audio);
			const preparingSpectrum = spectrum.prepare();
			if (!(await ensureSession())) return;
			// 恢复前由服务端核验，不能依靠浏览器已缓冲的音频绕过暂停到期。
			if (!(await sendActivity(true))) return;
			await preparingSpectrum;
			if (disposed || unavailable || !sessionId || !audio) return;
			if (audio.error) {
				pendingSeekMs = currentTimeMs;
				audio.load();
			}
			await audio.play();
		} catch {
			if (!errorMessage) errorMessage = '播放被阻止，请点击播放重试。';
			if (!playing && sessionId) void sendActivity(false);
		} finally {
			busy = false;
		}
	}

	async function sendActivity(isPlaying: boolean): Promise<boolean> {
		const id = sessionId;
		if (!id) return false;
		try {
			const response = await fetch(`${publicPath}/sessions/${id}/activity`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ playing: isPlaying })
			});
			if (sessionId !== id) return false;
			if ([401, 404, 410].includes(response.status)) {
				audio?.pause();
				closeSession();
				errorMessage = '本次收听已结束，请再次点击播放；失效链接需重新分享。';
				return false;
			}
			if (!response.ok) throw new Error('activity_failed');
			return true;
		} catch {
			if (sessionId === id) errorMessage = '无法连接分享服务，请检查网络后重试。';
			return false;
		}
	}

	function startActivity() {
		stopActivity();
		if (!busy) void sendActivity(true);
		activityInterval = setInterval(() => {
			if (playing && audio && !audio.paused && !audio.ended && audio.readyState >= 3) void sendActivity(true);
		}, 30_000);
	}

	function stopActivity() {
		if (activityInterval) clearInterval(activityInterval);
		activityInterval = undefined;
	}

	function onPlay() {
		if (!sessionId || unavailable || disposed) {
			audio?.pause();
			return;
		}
		if (playing || audio?.paused) return;
		if (view === 'intro') void switchView('stage');
		playing = true;
		errorMessage = '';
		startActivity();
	}

	function onAudioError() {
		onPause();
		errorMessage = '音频加载失败，请点击播放重试。';
	}

	function onPause() {
		if (!playing) return;
		playing = false;
		stopActivity();
		sendActivity(false);
	}

	function onEnded() {
		playing = false;
		stopActivity();
		sendActivity(false);
		closeSession();
	}

	function closeSession() {
		stopActivity();
		const id = sessionId;
		sessionId = null;
		audioUrl = '';
		playing = false;
		if (id) {
			void fetch(`${publicPath}/sessions/${id}/close`, { method: 'POST' }).catch(
				() => undefined
			);
		}
	}

	function updateTime() {
		if (audio && pendingSeekMs === undefined) currentTimeMs = audio.currentTime * 1000;
	}

	function updateDuration() {
		if (audio && Number.isFinite(audio.duration) && audio.duration > 0) {
			durationMs = audio.duration * 1000;
			if (pendingSeekMs !== undefined) seekTo(pendingSeekMs);
		}
	}

	function seekTo(milliseconds: number) {
		if (!Number.isFinite(milliseconds)) return;
		// 片段歌词已由服务端换算成片内时间，和进度条一样按当前音频的边界定位。
		currentTimeMs = Math.max(0, Math.min(milliseconds, durationMs));
		if (audioUrl && audio && audio.readyState >= audio.HAVE_METADATA) {
			pendingSeekMs = undefined;
			audio.currentTime = currentTimeMs / 1000;
		} else {
			// 初次播放才有音源，保留最后一次选的歌词，直到新音源载入。
			pendingSeekMs = currentTimeMs;
			if (audio && !audio.hasAttribute('src')) audio.currentTime = currentTimeMs / 1000;
		}
	}

	function setVolume(event: Event) {
		volume = Number((event.currentTarget as HTMLInputElement).value);
		if (audio) audio.volume = volume;
	}

	function formatTime(milliseconds: number): string {
		const seconds = Math.max(0, Math.floor(milliseconds / 1000));
		return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
	}
</script>

<svelte:window onpointermove={revealControls} onpointerdown={revealControls} onpointerup={revealControls}
	onpointercancel={revealControls} onkeydown={() => revealControls()} onfocusin={() => revealControls()} />

<div bind:this={shell} class="player-shell stage-mode"
	class:controls-hidden={chromeHidden} class:card-mode={view !== 'stage'} data-theme={share.template}>
	{#if unavailable}
		<main class="unavailable">
			<img src={mark} width="36" height="36" alt="Oh MyGo Share" />
			<h1>分享不可用</h1>
			<p role="alert">此链接已过期、被撤销，或无法播放。请联系分享者重新生成链接。</p>
		</main>
	{:else}
	<div
		class="ambient"
		style:background-image={share.coverUrl ? `url("${share.coverUrl}")` : undefined}
	></div>

	{#if card}
		<div class="card-view" role="main" hidden={view === 'stage'} aria-label="歌词卡">
			<header class="card-header">
				<span>Oh MyGo Music</span>
				{#if share.sourceUrl}<a href={share.sourceUrl} target="_blank" rel="noreferrer">查看原曲</a>{/if}
			</header>
			<!-- svelte-ignore a11y_no_noninteractive_tabindex (长卡片需要键盘可滚动，播放按钮始终在滚动区外) -->
			<section class="card-reader" aria-label="卡面内容" tabindex="0">
				<LyricCard {share} {card} />
			</section>
			<div class="card-actions">
				{#if errorMessage}<p class="error" role="alert">{errorMessage}</p>{/if}
				<button class="card-play" type="button" onclick={togglePlayback} aria-busy={busy} aria-disabled={busy}>
					<svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
						{#if playing}
							<rect x="5" y="3" width="5" height="18" rx="1" />
							<rect x="14" y="3" width="5" height="18" rx="1" />
						{:else}
							<polygon points="5,2 5,22 21,12" />
						{/if}
					</svg>
					{busy ? '准备中…' : playing ? '暂停' : playLabel}
				</button>
				{#if view === 'intro'}
					<p class="card-hint">播放后进入律动，随时可以切回卡片</p>
				{:else}
					<button class="view-button" type="button" bind:this={stageButton} onclick={() => switchView('stage')}>返回律动</button>
				{/if}
			</div>
		</div>
	{/if}

	{#if view !== 'intro'}
	<header class="stage-toolbar" inert={view === 'card'}>
		<img src={mark} width="24" height="24" alt="Oh MyGo Music" />
		{#if card}
			<button class="view-button" type="button" bind:this={cardButton} onclick={() => switchView('card')}>切回卡面</button>
		{/if}
		<StageSettings bind:style={stageStyle} bind:intensity={stageIntensity} bind:language={stageLanguage}
			bind:sparks={stageSparks} bind:hotComments={stageHotComments} bind:open={settingsOpen}
			{sparksAvailable} hasHotComments={Boolean(share.hotComments?.length)} />
		<div class="stage-source">
			<span>{share.mode === 'clip' ? '歌词片段' : '整首分享'}</span>
			{#if share.sourceUrl}<a href={share.sourceUrl} target="_blank" rel="noreferrer">原曲</a>{/if}
		</div>
		{#if canFullscreen}
			<button type="button" class="fullscreen-button" aria-label={fullscreen ? '退出全屏' : '全屏'}
				title={fullscreen ? '退出全屏' : '全屏'} onclick={toggleFullscreen}>
				<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
					<path d={fullscreen ? 'M3 9h6V3m6 0v6h6M3 15h6v6m6 0v-6h6' : 'M9 3H3v6m12-6h6v6M3 15v6h6m6 0h6v-6'} />
				</svg>
			</button>
		{/if}
	</header>

	<main class="stage" inert={view === 'card'}>
		<section class="identity" aria-label="正在播放">
			<div class="cover-frame">
				{#if share.coverUrl}
					<img src={share.coverUrl} alt={`${share.title}的封面`} />
				{:else}
					<div class="cover-placeholder" aria-label="暂无封面">
						<svg viewBox="0 0 24 24" width="56" height="56" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
							<ellipse cx="7" cy="17" rx="3" ry="2.5" />
							<ellipse cx="18" cy="15" rx="3" ry="2.5" />
							<path d="M10 17V5l11-2v12M10 8l11-2" stroke-linejoin="round" />
						</svg>
					</div>
				{/if}
			</div>

			<div class="song-info">
				<h1 title={share.title}>{share.title}</h1>
				<p class="artists" title={share.artists}>{share.artists}</p>
				<div class="share-info">
					<span>{share.mode === 'clip' ? '歌词片段' : '整首分享'}</span>
					{#if share.sourceUrl}
						<a href={share.sourceUrl} target="_blank" rel="noreferrer">查看歌曲原页</a>
					{/if}
				</div>
			</div>

			<div class="controls">
				<div class="timeline">
					<input
						aria-label="播放进度"
						type="range"
						min="0"
						max={durationMs}
						step="10"
						value={currentTimeMs}
						style:--fill={`${durationMs > 0 ? Math.min(100, currentTimeMs / durationMs * 100) : 0}%`}
						oninput={(event) => seekTo(event.currentTarget.valueAsNumber)}
					/>
					<div class="time-row">
						<span>{formatTime(currentTimeMs)}</span>
						<span>-{formatTime(durationMs - currentTimeMs)}</span>
					</div>
				</div>

				<div class="transport">
					<button
						class="play-button"
						type="button"
						onclick={togglePlayback}
						aria-label={playing ? '暂停' : '播放'}
						aria-busy={busy}
						disabled={busy}
					>
						{#if playing}
							<svg viewBox="0 0 24 24" width="35" height="35" fill="currentColor" aria-hidden="true">
								<rect x="5" y="3" width="5" height="18" rx="1.5" />
								<rect x="14" y="3" width="5" height="18" rx="1.5" />
							</svg>
						{:else}
							<svg viewBox="0 0 24 24" width="35" height="35" fill="currentColor" aria-hidden="true">
								<path d="M6.5 3.8c0-.8.9-1.3 1.6-.9l13 8.2a1 1 0 0 1 0 1.8l-13 8.2c-.7.4-1.6-.1-1.6-.9V3.8Z" />
							</svg>
						{/if}
						<span class="sr-only">{busy ? '准备中' : playing ? '暂停' : '播放'}</span>
					</button>
				</div>

				<label class="volume-control">
					<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true">
						<path d="M11 5 6 9H3v6h3l5 4V5Z" stroke-linejoin="round" />
						<path d="M15 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14" stroke-linecap="round" />
					</svg>
					<span class="sr-only">音量</span>
					<input
						aria-label="音量"
						type="range"
						min="0"
						max="1"
						step="0.01"
						bind:value={volume}
						style:--fill={`${volume * 100}%`}
						oninput={setVolume}
					/>
				</label>
				{#if errorMessage}
					<p class="error" role="alert">{errorMessage}</p>
				{/if}
			</div>
		</section>

		<section class="rhythm-stage" aria-label="律动">
			<SharedStage share={share} lyrics={share.lyrics} {currentTimeMs} {durationMs} {playing} {audio}
				coverUrl={share.coverUrl} title={share.title} style={stageStyle} intensity={stageIntensity}
				sparks={stageSparks} language={stageLanguage} hotComments={share.hotComments}
				showHotComments={stageHotComments} onSparksAvailable={(available) => { sparksAvailable = available; }}
				onStageActivity={revealControls} onLyricSeek={seekTo} onTogglePlay={togglePlayback}
				onExitFullscreen={() => { if (fullscreen) void toggleFullscreen(); }}
				{chromeHidden} {getLevels} />
		</section>
	</main>
	{/if}

	<audio
		bind:this={audio}
		bind:volume
		preload="none"
		onplaying={onPlay}
		onpause={onPause}
		onended={onEnded}
		ontimeupdate={updateTime}
		onloadedmetadata={updateDuration}
		onerror={onAudioError}
	></audio>
	{/if}
</div>

<style>
	.player-shell {
		--ink: #fff;
		--muted: rgb(255 255 255 / 60%);
		--accent: #fff;
		--cover-size: clamp(180px, calc(100svh - 492px), 440px);
		position: relative;
		isolation: isolate;
		display: grid;
		grid-template-rows: auto minmax(0, 1fr);
		height: 100svh;
		width: 100%;
		overflow: hidden;
		box-sizing: border-box;
		background: #0b0b0d;
		color: var(--ink);
		font-family: 'Segoe UI', 'PingFang SC', 'Microsoft YaHei UI', sans-serif;
		line-height: 1.5;
	}

	.ambient {
		position: absolute;
		inset: -15%;
		pointer-events: none;
		background-size: cover;
		background-position: center;
		filter: blur(80px) brightness(0.55) saturate(1.35);
		opacity: 0.65;
		animation: drift 24s ease-in-out infinite alternate;
	}

	.ambient::after {
		content: '';
		position: absolute;
		inset: 0;
		background: linear-gradient(180deg, rgb(11 11 13 / 8%), rgb(11 11 13 / 50%));
	}

	.unavailable { display: grid; place-content: center; height: 100%; padding: 0 24px; text-align: center; }
	.unavailable img { justify-self: center; }
	.unavailable h1 { margin-top: 16px; font-size: 2rem; }
	.unavailable p { color: #c6c6d0; text-wrap: balance; }
	.card-mode .stage-toolbar, .card-mode .stage { visibility: hidden; }
	.card-mode .ambient { animation: none; filter: blur(64px) brightness(.55) saturate(1.65); }
	.card-view:not([hidden]) {
		position: absolute;
		inset: 0;
		display: grid;
		grid-template-rows: auto minmax(0, 1fr) auto;
		grid-template-columns: minmax(0, 1fr);
		width: min(calc(100% - 36px), clamp(340px, 55dvh, 510px));
		margin: auto;
		padding-block: env(safe-area-inset-top) env(safe-area-inset-bottom);
	}
	.card-header, .card-header span, .card-header a, .card-play {
		display: flex;
		align-items: center;
		gap: 10px;
	}
	.card-header { justify-content: space-between; min-height: clamp(52px, 10.5dvh, 88px); padding: 0 3px; }
	.card-header span {
		padding-left: 34px;
		background: url('../assets/favicon.svg') left center / 24px 24px no-repeat;
		font-size: clamp(14px, 4.4vw, 18px);
		font-weight: 600;
	}
	.card-header a, .card-hint { font-size: 13px; color: #dedde6; }
	.card-header a { min-height: 44px; text-decoration: none; }
	.card-header a:hover { text-decoration: underline; }
	/* 短摘录保持画幅，超长双语卡单独滚动，不推走收听入口。 */
	.card-reader {
		container-type: inline-size;
		display: flex;
		flex-direction: column;
		overflow: auto;
		overscroll-behavior: contain;
		scrollbar-width: thin;
		border-radius: 5px;
	}
	.card-reader:focus-visible { outline: 2px solid white; outline-offset: 3px; }
	.card-actions { padding: clamp(10px, 4dvh, 36px) 6px clamp(12px, 6dvh, 52px); text-align: center; }
	.card-actions .error { margin: 0 0 10px; color: #ffdad4; }
	.card-play {
		justify-content: center;
		width: 100%;
		min-height: clamp(46px, 7dvh, 56px);
		border: 0;
		border-radius: 999px;
		background: #f9f8fc;
		color: #17171e;
		font: inherit;
		font-size: 17px;
		font-weight: 700;
		cursor: pointer;
	}
	.card-play:hover { background: white; }
	.card-play:active { background: #e0dfea; }
	.card-play[aria-disabled='true'] { cursor: wait; }
	.card-hint { margin: clamp(10px, 3.1dvh, 26px) 0 10px; }
	.view-button {
		min-height: 44px;
		border: 0;
		border-radius: 999px;
		padding: 0 12px;
		font: inherit;
		font-weight: 600;
		font-size: 13px;
		cursor: pointer;
		background: rgb(15 15 24 / 54%);
		color: #fff;
	}
	.view-button:hover { background: rgb(15 15 24 / 80%); }
	.card-actions .view-button { margin-top: 10px; padding: 0 24px; }
	@media (max-height: 600px) {
		.card-hint { display: none; }
		.card-actions { padding-block: 10px; }
		.card-actions:has(.view-button) { display: grid; grid-template-columns: 1fr auto; gap: 8px; }
		.card-actions .view-button { margin-top: 0; }
		.card-actions .error { grid-column: 1 / -1; }
	}

	.stage-toolbar {
		position: relative;
		z-index: 1;
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 8px 24px;
		min-height: 56px;
		padding: 0 max(72px, calc((100% - 1280px) / 2));
		color: #fff;
		box-sizing: border-box;
	}

	.stage-source {
		display: flex;
		align-items: center;
		gap: 6px;
	}

	.stage-source { margin-left: auto; gap: 14px; color: rgb(255 255 255 / 45%); font-size: 11px; }
	.stage-source a { display: inline-flex; align-items: center; min-height: 44px; color: inherit; text-underline-offset: 4px; }

	.stage {
		position: relative;
		display: grid;
		grid-template-columns: max(280px, var(--cover-size)) minmax(0, 1fr);
		gap: 72px;
		width: 100%;
		max-width: 1424px;
		height: 100%;
		margin: 0 auto;
		padding: 72px 72px 44px;
		box-sizing: border-box;
		align-items: center;
	}

	.identity {
		display: flex;
		flex-direction: column;
		min-width: 0;
	}

	.cover-frame {
		width: var(--cover-size);
		max-width: 100%;
		aspect-ratio: 1;
		flex-shrink: 0;
		border-radius: 16px;
		overflow: hidden;
		background: rgb(255 255 255 / 6%);
		box-shadow: 0 14px 40px rgb(0 0 0 / 25%);
	}

	.cover-frame img {
		display: block;
		width: 100%;
		height: 100%;
		object-fit: cover;
	}

	.cover-placeholder {
		display: grid;
		place-items: center;
		width: 100%;
		height: 100%;
		color: rgb(255 255 255 / 25%);
	}

	.song-info {
		margin-top: 36px;
		min-width: 0;
	}

	h1 {
		margin: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 22px;
		font-weight: 700;
		line-height: 1.35;
		letter-spacing: -0.3px;
	}

	.artists {
		margin: 4px 0 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 15px;
		color: var(--muted);
	}

	.share-info {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 0 14px;
		min-height: 32px;
		color: rgb(255 255 255 / 45%);
		font-size: 11px;
	}

	.share-info a {
		display: inline-flex;
		align-items: center;
		min-height: 44px;
		color: inherit;
		text-decoration-color: rgb(255 255 255 / 25%);
		text-underline-offset: 4px;
	}

	.share-info a:hover {
		color: #fff;
	}

	.controls {
		min-width: 0;
	}

	.time-row {
		display: flex;
		justify-content: space-between;
		margin-top: -8px;
		color: rgb(255 255 255 / 50%);
		font-size: 11px;
		font-variant-numeric: tabular-nums;
	}

	.transport {
		display: flex;
		justify-content: center;
		margin: 14px 0 10px;
	}

	.play-button {
		display: grid;
		place-items: center;
		width: 56px;
		height: 56px;
		border: 0;
		border-radius: 12px;
		padding: 0;
		background: none;
		color: #fff;
		cursor: pointer;
		transition: transform 120ms ease, opacity 120ms ease;
	}

	.play-button:hover {
		opacity: 0.8;
	}

	.play-button:active {
		transform: scale(0.94);
	}

	.play-button:disabled {
		cursor: wait;
		opacity: 0.45;
	}

	.volume-control {
		display: flex;
		align-items: center;
		gap: 8px;
		width: min(208px, 100%);
		margin: 0 auto;
		color: rgb(255 255 255 / 70%);
	}

	.volume-control svg {
		flex-shrink: 0;
	}

	input[type='range'] {
		--fill: 0%;
		display: block;
		appearance: none;
		width: 100%;
		min-width: 0;
		height: 44px;
		margin: 0;
		padding: 0;
		border: 0;
		background: transparent;
		cursor: pointer;
	}

	input[type='range']::-webkit-slider-runnable-track {
		height: 4px;
		border-radius: 999px;
		background: linear-gradient(to right, rgb(255 255 255 / 90%) var(--fill), rgb(255 255 255 / 18%) var(--fill));
	}

	input[type='range']::-moz-range-track {
		height: 4px;
		border-radius: 999px;
		background: linear-gradient(to right, rgb(255 255 255 / 90%) var(--fill), rgb(255 255 255 / 18%) var(--fill));
	}

	input[type='range']::-webkit-slider-thumb {
		appearance: none;
		width: 10px;
		height: 10px;
		margin-top: -3px;
		border: 0;
		border-radius: 50%;
		background: #fff;
	}

	input[type='range']::-moz-range-thumb {
		width: 10px;
		height: 10px;
		border: 0;
		border-radius: 50%;
		background: #fff;
	}

	/* 律动占满视口，顶栏和播放条叠在舞台上，显隐不会改变歌词构图。 */
	.player-shell.stage-mode { --edge: clamp(16px, 3vw, 48px); display: block; height: 100dvh; }
	.stage-mode .stage, .rhythm-stage { position: absolute; inset: 0; margin: 0; padding: 0; max-width: none; }
	.stage-mode .stage { display: block; }
	.rhythm-stage { overflow: hidden; }
	.stage-mode .stage-toolbar, .stage-mode .identity {
		position: absolute;
		inset-inline: 0;
		z-index: 1;
		box-sizing: border-box;
		padding-inline: max(var(--edge), env(safe-area-inset-left)) max(var(--edge), env(safe-area-inset-right));
		transition: opacity 180ms ease;
	}
	.stage-mode .stage-toolbar {
		top: 0;
		padding-top: max(6px, env(safe-area-inset-top));
		padding-bottom: 12px;
		background: linear-gradient(to bottom, rgb(5 8 12 / 82%), transparent);
	}
	.stage-mode .identity {
		bottom: 0;
		/* 渐变留白下仍看得见 Monet 歌词，只有实际播放控件需要拦截点击。 */
		pointer-events: none;
		display: grid;
		grid-template-columns: 44px minmax(0, 1fr) 56px minmax(120px, 208px);
		align-items: center;
		gap: 0 14px;
		padding-top: 22px;
		padding-bottom: max(12px, env(safe-area-inset-bottom));
		background: linear-gradient(to top, rgb(5 8 12 / 90%), rgb(5 8 12 / 64%) 65%, transparent);
	}
	.stage-mode:not(.controls-hidden) .identity :is(input, button, .volume-control) { pointer-events: auto; }
	.controls-hidden .stage-toolbar, .controls-hidden .identity {
		opacity: 0;
		pointer-events: none;
	}
	.fullscreen-button {
		display: grid;
		place-items: center;
		width: 44px;
		height: 44px;
		border: 0;
		border-radius: 50%;
		background: transparent;
		color: white;
		cursor: pointer;
	}
	.fullscreen-button:hover { background: rgb(255 255 255 / 14%); }
	.stage-mode .controls { display: contents; }
	.stage-mode .timeline { grid-row: 1; grid-column: 1 / -1; }
	.stage-mode .time-row { margin-top: -10px; margin-bottom: 8px; }
	.stage-mode .cover-frame { width: 44px; grid-row: 2; grid-column: 1; border-radius: 8px; }
	.stage-mode .song-info { grid-row: 2; grid-column: 2; margin: 0; }
	.stage-mode .song-info h1 { font-size: 14px; }
	.stage-mode .artists { font-size: 12px; margin-top: 2px; }
	.stage-mode .share-info { display: none; }
	.stage-mode .transport { grid-row: 2; grid-column: 3; margin: 0; }
	.stage-mode .volume-control { grid-row: 2; grid-column: 4; width: 100%; }
	.stage-mode .error { grid-row: 3; grid-column: 1 / -1; }

	.error {
		margin: 8px 0 0;
		color: #efb3ab;
		font-size: 12px;
		overflow-wrap: anywhere;
	}

	button:focus-visible,
	a:focus-visible,
	input:focus-visible {
		outline: 2px solid rgb(255 255 255 / 85%);
		outline-offset: 4px;
	}

	.sr-only {
		position: absolute;
		width: 1px;
		height: 1px;
		clip-path: inset(50%);
		overflow: hidden;
		white-space: nowrap;
	}

	@keyframes drift {
		from { transform: translate(-2%, -1%) scale(1); }
		to { transform: translate(3%, 2%) scale(1.08); }
	}

	@media (min-width: 761px) and (max-width: 1050px) {
		.player-shell { --cover-size: clamp(180px, calc(100svh - 436px), 32vw); }
		.stage { gap: 40px; padding-inline: 40px; }
	}

	@media (max-width: 760px) {
		.stage-toolbar { padding: max(4px, env(safe-area-inset-top)) 20px 4px; gap: 0 8px; }
		.stage-source { font-size: 10px; }
		.stage {
			grid-template-columns: minmax(0, 1fr);
			grid-template-rows: max-content minmax(0, 1fr);
			gap: 16px;
			padding: max(20px, env(safe-area-inset-top)) 20px max(16px, env(safe-area-inset-bottom));
		}

		.identity {
			display: grid;
			grid-template-columns: clamp(112px, 30vw, 140px) minmax(0, 1fr);
			align-items: center;
			gap: 12px 16px;
		}

		.cover-frame {
			width: 100%;
			border-radius: 12px;
		}

		.song-info {
			margin: 0;
		}

		h1 {
			font-size: 20px;
			white-space: normal;
			overflow-wrap: anywhere;
			display: -webkit-box;
			-webkit-box-orient: vertical;
			-webkit-line-clamp: 2;
			line-clamp: 2;
		}

		.artists { font-size: 13px; }
		.share-info { gap: 0 8px; font-size: 10px; }

		.controls {
			display: grid;
			grid-column: 1 / -1;
			grid-template-columns: 56px minmax(0, 1fr);
			align-items: center;
			gap: 4px 20px;
		}

		.timeline { grid-column: 1 / -1; }
		.transport { margin: 0; }
		.volume-control { justify-self: end; margin: 0; }
		.error { grid-column: 1 / -1; margin: 4px 0; }
		.stage-mode .identity { grid-template-columns: 44px minmax(0, 1fr) 56px; gap: 0 12px; }
		.stage-mode .volume-control { grid-row: 3; grid-column: 2 / -1; width: min(208px, 100%); }
		.stage-mode .error { grid-row: 4; }
		.stage-mode .song-info h1 { display: block; white-space: nowrap; }
	}

	@media (max-width: 440px) {
		.stage-toolbar:has(.view-button) { column-gap: 4px; }
		.stage-toolbar .view-button { padding-inline: 8px; }
		.stage-toolbar:has(.view-button) .stage-source { gap: 8px; }
	}
	@media (max-width: 375px) {
		.stage-toolbar:has(.view-button) .stage-source span { display: none; }
	}

	@media (prefers-reduced-motion: reduce) {
		.ambient { animation: none; }
		.play-button, .stage-mode .stage-toolbar, .stage-mode .identity { transition: none; }
	}
</style>
