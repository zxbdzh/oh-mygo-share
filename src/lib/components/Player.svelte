<script lang="ts">
	import { onDestroy, onMount, tick, untrack } from 'svelte';
	import LyricCard from './LyricCard.svelte';
	import { lyricCard } from '../lyric-card';
	import ShareWelcome from './ShareWelcome.svelte';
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
	const tracks = $derived(share.albumTracks);
	let index = $state(0);
	let durationMs = $state(untrack(() => tracks?.[0]?.durationMs ?? share.durationMs));
	let volume = $state(0.85);
	let busy = $state(false);
	let errorMessage = $state('');
	const card = $derived(lyricCard(share));
	let tint = $state<string>();
	let missingCover = $state(false);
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
		if (!tracks && view === 'stage' && playing && !settingsOpen && !event?.buttons) {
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
			audio.src = trackUrl();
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
			if (!tracks) spectrum ??= createAudioSpectrum(audio);
			const preparingSpectrum = spectrum?.prepare();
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
		if (!tracks && view === 'intro') void switchView('stage');
		playing = true;
		errorMessage = '';
		startActivity();
	}

	function onAudioError() {
		onPause();
		errorMessage = '音频加载失败，请点击播放重试。';
	}

	function onPause() {
		if (!playing || (tracks && (!audio?.paused || audio.ended))) return;
		playing = false;
		stopActivity();
		sendActivity(false);
	}

	function trackUrl() {
		if (!tracks) return audioUrl;
		const url = new URL(audioUrl, location.href);
		url.searchParams.set('track', String(index));
		return url.href;
	}

	function playTrack(next: number) {
		if (!audio || !tracks?.[next] || busy || disposed || unavailable) return;
		if (next !== index || audio.ended) {
			// 只换同一会话内的音频，不重新打开分享，也不把上一曲的待跳转带过来。
			playing = false;
			stopActivity();
			audio.pause();
			index = next;
			currentTimeMs = 0;
			pendingSeekMs = undefined;
			durationMs = tracks[next].durationMs;
			if (audioUrl) audio.src = trackUrl();
		}
		void togglePlayback();
	}
	function onEnded() {
		if (tracks && audio?.ended && index + 1 < tracks.length) {
			playTrack(index + 1);
			return;
		}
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

{#snippet originalLink()}
	{#if share.sourceUrl}
		<a class="original" href={share.sourceUrl} target="_blank" rel="noreferrer" aria-label="查看原曲">
			原曲
			<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
				<path d="M3 13 13 3M3.5 3H13v9.5" />
			</svg>
		</a>
	{/if}
{/snippet}

<div bind:this={shell} class="player-shell" class:unavailable style:--cover-tone={tint}
	class:controls-hidden={chromeHidden} class:card-mode={view !== 'stage'}>
	{#if unavailable}
		<ShareWelcome unavailable />
	{:else}

	{#if tracks}
		<main class="album">
			<section class="sleeve">
				<span class="brand">Oh MyGo Music</span>
				{#if share.coverUrl && !missingCover}
					<img src={share.coverUrl} alt="" onerror={() => { missingCover = true; }} />
				{:else}
					<div class="disc" aria-hidden="true"></div>
				{/if}
				<div><h1>{share.title}</h1><p>{share.artists}</p><small>专辑 · {tracks.length} 首 · {formatTime(share.durationMs)}</small></div>
			</section>
			<section class="record-list" aria-label="专辑曲目">
				<ol>
					{#each tracks as track, i}
						<li><button type="button" aria-current={index === i ? 'true' : undefined} disabled={busy} onclick={() => playTrack(i)}>
							<small>{String(i+1).padStart(2, '0')}</small>
							<span>{track.title}{#if track.artists && track.artists !== share.artists}<small>{track.artists}</small>{/if}</span>
							<small>{formatTime(track.durationMs)}</small>
						</button></li>
					{/each}
				</ol>
				<div class="album-controls">
					{#if errorMessage}<p role="alert">{errorMessage}</p>{/if}
					<strong aria-live="polite">{tracks[index].title}</strong>
					<div><small>{formatTime(currentTimeMs)}</small>
						<input aria-label="播放进度" type="range" min="0" max={durationMs} value={currentTimeMs} oninput={e => seekTo(e.currentTarget.valueAsNumber)} />
						<small>{formatTime(durationMs)}</small></div>
					<div><button disabled={busy || !index} onclick={() => playTrack(index - 1)}>上一首</button>
						<button class="card-play" disabled={busy} onclick={() => playTrack(index)}>{busy ? '准备中…' : playing ? '暂停' : '播放'}</button>
						<button disabled={busy || index + 1 === tracks.length} onclick={() => playTrack(index + 1)}>下一首</button></div>
				</div>
			</section>
		</main>
	{:else}
	{#if card}
		<div class="card-view" class:square={share.cardSquare} role="main" hidden={view === 'stage'} aria-label="歌词卡">
			<header class="card-header">
				<span class="brand">Oh MyGo Music</span>
				{@render originalLink()}
			</header>
			<!-- svelte-ignore a11y_no_noninteractive_tabindex (长卡片需要键盘可滚动，播放按钮始终在滚动区外) -->
			<section class="card-reader" aria-label="卡面内容" tabindex="0">
				<LyricCard {share} {card} bind:tint />
			</section>
			<div class="card-actions">
				<!-- 歌名和歌手已在卡面朗读，播控区只做视觉复示。 -->
				<div class="track" aria-hidden="true">
					<p class="title" title={share.title}>{share.title}</p>
					{#if share.artists}<p class="artists" title={share.artists}>{share.artists}</p>{/if}
				</div>
				{#if errorMessage}<p class="error" role="alert">{errorMessage}</p>{/if}
				<div class="listen">
					<button class="card-play" type="button" onclick={togglePlayback} aria-busy={busy} aria-disabled={busy}>
						<svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
							{#if playing}
								<rect x="5" y="3" width="5" height="18" rx="1.5" />
								<rect x="14" y="3" width="5" height="18" rx="1.5" />
							{:else}
								<path d="M6 4a1.2 1.2 0 0 1 1.8-1L21 11a1.2 1.2 0 0 1 0 2L7.8 21A1.2 1.2 0 0 1 6 20Z" />
							{/if}
						</svg>
						{busy ? '准备中…' : playing ? '暂停' : playLabel}
					</button>
					{#if view === 'card'}
						<button class="view-button" type="button" bind:this={stageButton} onclick={() => switchView('stage')}>返回律动</button>
					{/if}
				</div>
				<p class="card-time">{#if view === 'card'}{formatTime(currentTimeMs)} / {/if}{formatTime(durationMs)}</p>
			</div>
		</div>
	{/if}

	{#if view !== 'intro'}
	<header class="stage-toolbar" inert={view === 'card'}>
		<span class="brand">Oh MyGo Music</span>
		<span class="mode">{share.mode === 'clip' ? '片段' : '整首'}</span>
		{#if card}
			<button class="view-button" type="button" bind:this={cardButton} onclick={() => switchView('card')}>切回卡面</button>
		{/if}
		{@render originalLink()}
		<StageSettings bind:style={stageStyle} bind:intensity={stageIntensity} bind:language={stageLanguage}
			bind:sparks={stageSparks} bind:hotComments={stageHotComments} bind:open={settingsOpen}
			{sparksAvailable} hasHotComments={Boolean(share.hotComments?.length)} />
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
				{#if share.coverUrl && !missingCover}
					<img src={share.coverUrl} alt="" onerror={() => { missingCover = true; }} />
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
				{#if share.artists}<p class="artists" title={share.artists}>{share.artists}</p>{/if}
			</div>

			<div class="controls">
				<div class="timeline">
					<input
						aria-label="播放进度"
						aria-valuetext={formatTime(currentTimeMs) + " / " + formatTime(durationMs)}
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
	.album { height: 100%; box-sizing: border-box; max-width: 1080px; margin: auto; display: grid; grid-template-columns: 40% minmax(0,1fr); gap: 7%; padding: clamp(20px,6vh,60px) var(--right) 24px var(--left); overflow: auto; }
	.sleeve { align-self: center; min-width: 0; overflow-wrap: anywhere; }
	.sleeve img, .disc { display: block; width: min(100%, 45vh); aspect-ratio: 1; object-fit: cover; border-radius: 10px; margin-top: 24px; }
	.disc { flex: none; border-radius: 50%; background: radial-gradient(circle,#0c151b 2%,#a4c7c6 2.5% 17%,transparent 17.5%), repeating-radial-gradient(circle,#ffffff09 0 1px,transparent 1px 4px), conic-gradient(#111518,#405258,#15191b,#080b0d,#415055,#111518); }
	.sleeve h1 { margin: 20px 0 6px; font-size: clamp(24px,3vw,40px); line-height: 1.15; }
	.sleeve p { margin: 0 0 12px; }
	.album small { display: block; color: var(--muted); font-size: 13px; font-weight: 400; font-variant-numeric: tabular-nums; }
	.record-list { display: flex; flex-direction: column; justify-content: center; min-height: 0; }
	.record-list ol { list-style: none; margin: 0; padding: 4px; overflow: auto; flex: 0 1 auto; max-height: 58dvh; }
	.record-list li button { width: 100%; gap: 16px; min-height: 56px; border-radius: 8px; padding: 10px 12px; }
	.record-list li span { flex: 1; min-width: 0; text-align: left; white-space: normal; overflow-wrap: anywhere; font-size: 16px; }
	.record-list [aria-current] { background: #ffffff1c; }
	.album-controls { text-align: center; border-top: 1px solid #ffffff25; padding-top: 16px; }
	.album-controls strong { display: block; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
	.album-controls div { display: flex; align-items: center; gap: 10px; justify-content: center; }
	.album-controls input { flex: 1; min-width: 0; height: 36px; accent-color: white; }
	.album-controls button:disabled { opacity: .4; cursor: default; }
	@media (max-width: 700px), (max-height: 510px) {
		.album { grid-template-columns: minmax(0,1fr); grid-template-rows: auto minmax(205px,1fr); gap: 16px; padding-block: 16px max(12px,env(safe-area-inset-bottom)); }
		.record-list ol { flex: 1; max-height: none; }
		.sleeve { display: flex; align-items: center; gap: 16px; }
		.sleeve .brand { display: none; }
		.sleeve img, .disc { width: min(26vw,110px); margin: 0; }
		.sleeve h1 { margin-top: 0; }
		.album-controls button { padding-inline: 10px; }
	}
	.player-shell {
		--edge: clamp(16px, 4vw, 64px);
		--left: max(var(--edge), env(safe-area-inset-left));
		--right: max(var(--edge), env(safe-area-inset-right));
		--muted: rgb(255 255 255 / 75%);
		position: relative;
		isolation: isolate;
		height: 100svh;
		height: 100dvh;
		overflow: hidden;
		background: #0c151b;
		color: white;
	}
	.unavailable { overflow: auto; }
	button, .original {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 8px;
		box-sizing: border-box;
		min-height: 44px;
		padding: 0 14px;
		border: 0;
		border-radius: 24px;
		color: inherit;
		background: none;
		font: inherit;
		font-size: 14px;
		font-weight: 600;
		white-space: nowrap;
		text-decoration: none;
		cursor: pointer;
	}
	button:hover, .original:hover { background: rgb(255 255 255 / 12%); }
	button:disabled, button[aria-disabled='true'] { opacity: .72; cursor: wait; }
	button:focus-visible, a:focus-visible, input:focus-visible, .card-reader:focus-visible {
		outline: 2px solid white;
		outline-offset: 3px;
	}
	.brand {
		padding-left: 38px;
		background: url('../assets/favicon.svg') left center / 27px no-repeat;
		line-height: 30px;
		font-size: 17px;
		font-weight: 650;
		letter-spacing: -.025em;
		white-space: nowrap;
	}
	.original { gap: 5px; font-weight: 500; }
	.card-mode .stage-toolbar, .card-mode .stage { visibility: hidden; }

	/* 只给阅读区染色。卡面本身的纸色和排版由分享者决定。 */
	.card-view:not([hidden]) {
		--tone: var(--cover-tone, #568596);
		--card: min(43vw, 52dvh, 500px);
		position: absolute;
		inset: 0;
		display: grid;
		grid-template-rows: max(54px, 7dvh) minmax(0, 1fr);
		grid-template-columns: var(--card) minmax(0, 400px);
		align-items: center;
		justify-content: center;
		column-gap: clamp(32px, 8vw, 128px);
		padding: max(10px, env(safe-area-inset-top)) var(--right) max(7dvh, env(safe-area-inset-bottom)) var(--left);
		background: radial-gradient(ellipse at 30% 37%, color-mix(in srgb, var(--tone) 47%, #0c151b), transparent 76%),
			linear-gradient(140deg, color-mix(in srgb, var(--tone) 16%, #111920), #0b1015);
	}
	.card-view.square { --card: min(44vw, 68dvh, 554px); }
	.card-header {
		position: absolute;
		inset: max(10px, env(safe-area-inset-top)) var(--right) auto var(--left);
		display: flex;
		justify-content: space-between;
		align-items: center;
		min-height: 44px;
	}
	.card-header .original { margin-right: -8px; }
	/* 长歌词、古籍单独滚动，播放入口不跟着纸张移走。 */
	.card-reader {
		grid-row: 2;
		container-type: inline-size;
		display: flex;
		flex-direction: column;
		min-height: 0;
		max-height: 100%;
		overflow: auto;
		overscroll-behavior: contain;
		scrollbar-width: thin;
		border-radius: 6px;
		box-shadow: 0 20px 52px #0004, 0 2px 5px #0002;
	}
	.card-actions {
		grid-row: 2;
		display: grid;
		grid-template-columns: auto minmax(0, 1fr);
		align-items: center;
		gap: 0 20px;
		min-width: 0;
	}
	.title, h1, .artists, .card-time { margin: 0; }
	.title {
		font-size: clamp(36px, 4.25vw, 68px);
		font-weight: 700;
		letter-spacing: -.035em;
		line-height: 1.16;
		overflow-wrap: anywhere;
		display: -webkit-box;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 3;
		line-clamp: 3;
		overflow: hidden;
	}
	.artists, .song-info h1 { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
	.artists { color: var(--muted); }
	.track .artists { margin-top: 12px; font-size: clamp(17px, 1.6vw, 24px); }
	.listen { display: flex; align-items: center; gap: 10px; margin-top: clamp(24px, 5dvh, 52px); }
	.card-play, .play-button { background: #f9fbfc; color: #0c151b; }
	.card-play { min-height: 54px; padding-inline: 32px; border-radius: 32px; gap: 12px; font-size: 17px; font-weight: 650; }
	.card-play:hover, .play-button:hover { background: white; box-shadow: 0 3px 14px #0002; }
	.view-button { background: rgb(255 255 255 / 9%); }
	.view-button:hover { background: rgb(255 255 255 / 18%); }
	.card-time { margin-top: clamp(24px, 5dvh, 52px); color: var(--muted); font-size: 14px; font-variant-numeric: tabular-nums; }
	.track, .card-actions .error { grid-column: 1 / -1; }
	.card-actions:has(.view-button) .card-time { grid-column: 1 / -1; margin-top: 12px; }
	.error { margin: 12px 0 0; font-size: 14px; line-height: 1.5; text-wrap: pretty; color: #ffd7cc; }

	/* 顶栏和播控只叠在舞台边缘。留白不拦截歌词手势，显隐不改变舞台高度。 */
	.stage, .rhythm-stage { position: absolute; inset: 0; overflow: hidden; }
	.stage-toolbar, .identity {
		position: absolute;
		inset-inline: 0;
		z-index: 1;
		display: flex;
		align-items: center;
		box-sizing: border-box;
	}
	.stage-toolbar {
		gap: 8px;
		padding: max(10px, env(safe-area-inset-top)) var(--right) 22px var(--left);
	}
	/* 短屏上部分律动会把歌手名画到顶栏下方。仅虚化按钮背后，舞台继续铺满。 */
	.stage-toolbar::before {
		content: '';
		position: absolute;
		inset: 0;
		z-index: -1;
		background: #060b10ac;
		backdrop-filter: blur(14px);
		mask-image: linear-gradient(black calc(100% - 28px), transparent);
	}
	.mode { font-size: 12px; color: var(--muted); margin-right: auto; }
	.fullscreen-button { padding: 0; width: 44px; }
	.identity {
		bottom: 0;
		pointer-events: none;
		gap: 14px;
		padding: 32px var(--right) max(18px, env(safe-area-inset-bottom)) var(--left);
		background: linear-gradient(transparent, #060b10b8 38%, #060b10e8);
		display: grid;
		grid-template-columns: 46px minmax(0, 1fr) 48px minmax(220px, 2fr) minmax(104px, 160px);
	}
	.player-shell:not(.controls-hidden) .identity :is(button, input, .volume-control) { pointer-events: auto; }
	.controls-hidden :is(.stage-toolbar, .identity) { opacity: 0; pointer-events: none; }
	.cover-frame {
		width: 100%;
		aspect-ratio: 1;
		border-radius: 7px;
		overflow: hidden;
		background: rgb(255 255 255 / 12%);
	}
	.cover-frame img, .cover-placeholder { display: grid; place-items: center; width: 100%; height: 100%; object-fit: cover; }
	.cover-placeholder svg { width: 52%; height: auto; }
	.song-info { min-width: 0; }
	.song-info h1 { font-size: 15px; font-weight: 650; line-height: 1.4; }
	.song-info .artists { font-size: 13px; margin-top: 2px; }
	.controls, .time-row { display: contents; }
	.timeline { display: flex; align-items: center; gap: 12px; grid-column: 4; grid-row: 1; }
	.time-row span { color: var(--muted); font-variant-numeric: tabular-nums; font-size: 12px; }
	.time-row span:first-child { order: -1; }
	.transport { grid-column: 3; grid-row: 1; }
	.play-button { display: flex; width: 48px; height: 48px; padding: 0; border-radius: 50%; }
	.play-button svg { width: 24px; }
	.volume-control { display: flex; align-items: center; gap: 8px; margin-left: 10px; }
	.volume-control svg { flex: none; }
	.identity .error { grid-column: 1 / -1; margin: 0; text-align: center; }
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

	.sr-only { position: absolute; width: 1px; height: 1px; clip-path: inset(50%); overflow: hidden; white-space: nowrap; }

	@media (max-width: 820px) {
		.stage-toolbar { gap: 4px; }
		.stage-toolbar .brand { width: 28px; font-size: 0; padding: 0; }
		.stage-toolbar .original { padding-inline: 8px; }
		.identity {
			grid-template-columns: 42px minmax(0, 1fr) min(24vw, 140px) 48px;
			gap: 0 12px;
			padding-top: 22px;
			background: linear-gradient(transparent, #060b10bc 36%, #060b10ed);
		}
		.timeline { grid-column: 1 / -1; }
		.transport { grid-column: 4; grid-row: 2; }
		.volume-control { margin-left: 0; }
		.identity .error { margin-top: 8px; }
	}
	@media (max-width: 400px) {
		.stage-toolbar .mode { font-size: 0; }
		.stage-toolbar .view-button { padding-inline: 10px; }
		.volume-control { gap: 4px; }
		.identity { gap: 0 9px; }
	}
	@media (max-width: 820px) and (orientation: portrait), (max-width: 519px) {
		.card-view:not([hidden]) {
			--card: min(100%, 440px, 48dvh);
			grid-template-columns: minmax(0, 440px);
			grid-template-rows: auto minmax(0, 1fr) auto;
			row-gap: clamp(10px, 2.5dvh, 24px);
			padding-bottom: max(clamp(16px, 4dvh, 38px), env(safe-area-inset-bottom));
		}
		.card-view.square:not([hidden]) { --card: min(100%, 440px, 60dvh); }
		.card-header { grid-row: 1; position: static; }
		.card-reader { width: var(--card); justify-self: center; }
		.card-actions { grid-row: 3; display: flex; flex-direction: column; align-items: center; text-align: center; }
		/* 单列不重复卡上的歌名，留足矮屏的阅读空间。 */
		.track { display: none; }
		.listen { margin-top: 0; }
		.card-actions .error { margin: 0 0 10px; }
		.card-play { min-height: 50px; padding-inline: 28px; }
		.card-time, .card-actions:has(.view-button) .card-time { margin-top: 9px; font-size: 13px; }
	}
	@media (min-width: 520px) and (max-height: 525px) and (orientation: landscape) {
		.card-view:not([hidden]) { column-gap: 5vw; padding-bottom: max(10px, env(safe-area-inset-bottom)); }
		.title { -webkit-line-clamp: 2; line-clamp: 2; font-size: 28px; }
		.track .artists { margin-top: 4px; font-size: 16px; }
		.card-play { min-height: 46px; padding-inline: 16px; }
		.listen, .card-time { margin-top: 14px; }
	}
	@media (prefers-reduced-motion: no-preference) {
		button, a { transition: transform 150ms ease, background-color 150ms ease; }
		button:active, a:active { transform: scale(.96); }
		.stage-toolbar, .identity { transition: opacity 180ms ease; }
		.card-view:not([hidden]) { animation: arrive 320ms ease-out; }
		@keyframes arrive { from { opacity: 0; transform: translateY(5px); } }
	}
</style>
