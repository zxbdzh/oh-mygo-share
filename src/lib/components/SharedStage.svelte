<script lang="ts">
	import { onMount } from 'svelte';
	import Stage from './Stage.svelte';
	import type { StageRendererOptions } from '../stage-renderer';
	import { prepareStageLyrics, stageSnapshot, stageStyles } from '../stage';
	import { desktopClock, desktopScene, sampleCoverTint } from '../shared-stage';
	import { SHARED_STAGE_STYLES, SHARED_STAGE_URL } from '../shared-stage-styles';

	type Props = Omit<StageRendererOptions, 'style'> & {
		style: string;
		share: import('../types').ShareMetadata;
		onSparksAvailable: (available: boolean) => void;
		onStageActivity: (event?: PointerEvent) => void;
		onLyricSeek: (milliseconds: number) => void;
		onTogglePlay: () => void;
		onExitFullscreen: () => void;
		chromeHidden: boolean;
	};
	type StageWindow = Window & { ohStage?: { update: (scene: unknown, clock: unknown) => void } };
	let props: Props = $props();
	let failed = $state(false);
	let frame = $state<HTMLIFrameElement | null>(null);
	let frameDocument = $state<Document | null>(null);
	let epoch = 0;
	let lastScene: ReturnType<typeof desktopScene> | undefined;
	let introUntil = 0;
	let lastPushedPosition = -1;
	let lastPushedPlaying: boolean | undefined;
	let sampledCover: string | undefined;
	let sampledTint = $state<string | undefined>(undefined);
	let reduced = $state(false);

	const share = $derived(props.share);
	const style = $derived(props.style);
	const useFolia = $derived(!failed && SHARED_STAGE_STYLES.some((id) => id === style));
	const fallbackStyle = $derived(stageStyles.find((option) => option.value === style)?.value ?? 'flow');
	const scene = $derived(desktopScene({ ...share, stageStyle: style }, props.lyrics, {
		intensity: props.intensity, language: props.language, reduced, sampledTint,
		chromeHidden: props.chromeHidden
	}));
	const timedLyrics = $derived(prepareStageLyrics(props.lyrics, props.language));
	const comment = $derived(useFolia && props.showHotComments && props.hotComments?.length
		? stageSnapshot(timedLyrics, props.currentTimeMs, props.durationMs, props.hotComments, true).comment : null);

	// 完整舞台的动效由样式管理，只有备用画布能单独开关逐词火花。
	$effect(() => props.onSparksAvailable(!useFolia && !reduced));

	onMount(() => {
		const media = matchMedia('(prefers-reduced-motion: reduce)');
		const update = () => { reduced = media.matches; };
		update();
		media.addEventListener('change', update);
		return () => media.removeEventListener('change', update);
	});

	$effect(() => {
		const coverUrl = props.coverUrl;
		if (coverUrl === sampledCover) return;
		sampledCover = coverUrl;
		sampledTint = undefined; // 换封面先回到默认 tint，避免上一张的取色残留。
		if (!coverUrl || share.stageTheme) return;
		const image = new Image();
		image.crossOrigin = 'anonymous';
		image.onload = () => {
			// 快速换封面时，旧图片的加载结果不能覆盖当前封面。
			if (sampledCover !== coverUrl) return;
			try {
				const canvas = document.createElement('canvas');
				canvas.width = canvas.height = 12;
				const context = canvas.getContext('2d');
				if (!context) return;
				context.drawImage(image, 0, 0, 12, 12);
				sampledTint = sampleCoverTint(context.getImageData(0, 0, 12, 12).data);
			} catch {
				// 跨域或解码失败时继续用默认 tint。
			}
		};
		image.src = coverUrl;
	});

	$effect(() => {
		const current = frame;
		if (!current || !useFolia || !frameDocument) return;
		const next = scene;
		const playing = props.playing;
		const audio = props.audio;
		const currentTime = props.currentTimeMs;
		const push = () => {
			try {
				const stage = current.contentWindow as StageWindow | null;
				if (current.contentDocument?.documentElement?.dataset.stageError) { mountError(); return; }
				if (!stage?.ohStage) return;
				const changed = lastScene !== next;
				if (lastScene?.mode !== next.mode) introUntil = next.mode === 'monet' ? performance.now() + 1250 : 0;
				if (changed) { lastScene = next; epoch++; }
				// Folia 在两次校时之间自己计时，播放中重发上次 timeupdate 的位置会把歌词拉回。
				const position = playing && audio ? audio.currentTime * 1000 : currentTime;
				// 莫奈的标题入场比舞台暂停后的 450ms 停帧窗口长。只在入场期唤醒已停的画面，
				// 保持暂停时钟和原代次，省略歌词以免重新分词或重置当前行。
				const settling = !playing && performance.now() < introUntil && current.contentDocument?.documentElement.dataset.held;
				if (!changed && !settling && playing === lastPushedPlaying && position === lastPushedPosition) return;
				lastPushedPlaying = playing;
				lastPushedPosition = position;
				const levels = playing && !reduced ? props.getLevels() : null;
				const update = changed ? { ...next, epoch } : settling ? { ...next, lines: undefined, epoch } : null;
				stage.ohStage.update(update, { ...desktopClock(position, playing, levels), epoch });
			} catch {
				mountError();
			}
		};
		push();
		const interval = setInterval(push, 100);
		return () => clearInterval(interval);
	});

	$effect(() => {
		if (!useFolia || !frameDocument) return;
		// iframe 内的指针与键盘事件不会冒泡到分享页，仍要能从舞台唤回播放器。
		const listeners = new AbortController();
		const options = { capture: true, passive: true, signal: listeners.signal };
		for (const event of ['pointermove', 'pointerdown', 'pointerup', 'pointercancel'] as const) {
			frameDocument.addEventListener(event, props.onStageActivity, options);
		}
		frameDocument.addEventListener('keydown', (event) => {
			props.onStageActivity();
			// 舞台脚本会 preventDefault 掉这些键，web 模式下没有后续处理，这里补回播放器行为。
			if (event.key === ' ' || event.code === 'Space') { event.preventDefault(); props.onTogglePlay(); }
			else if (event.key === 'Escape') props.onExitFullscreen();
			// 需要 preventDefault，因此这条不能用上面 passive 的那组选项。
		}, { capture: true, signal: listeners.signal });
		frameDocument.addEventListener('oh-stage-seek', (event) => {
			const seconds = (event as CustomEvent<unknown>).detail;
			if (typeof seconds === 'number' && Number.isFinite(seconds)) props.onLyricSeek(seconds * 1000);
		}, options);
		return () => listeners.abort();
	});

	function mountError() {
		frameDocument = null;
		failed = true;
	}

	function loaded() {
		const current = frame;
		if (!current?.contentWindow) { mountError(); return; }
		let attempts = 0;
		const check = () => {
			if (!current.isConnected || failed) return;
			try {
				if (current.contentDocument?.documentElement.dataset.stageError) { mountError(); return; }
				const stage = current.contentWindow as (Window & { ohStage?: unknown }) | null;
				if (stage?.ohStage) {
					frameDocument = current.contentDocument;
					lastScene = undefined; // 新挂载的舞台需要重收一次 scene。
					return;
				}
				if (attempts++ >= 200) { mountError(); return; }
				setTimeout(check, 100);
			} catch { mountError(); }
		};
		check();
	}
</script>

{#if useFolia}
	<div class="folia-stage" style:background-color={scene.theme.backgroundColor}>
		<!-- 舞台脚本就绪前先给封面和标题，避免首屏是一块纯色空白。 -->
		{#if !frameDocument && !failed}
			<div class="stage-placeholder" style:color={scene.theme.primaryColor} aria-hidden="true">
				{#if props.coverUrl}<img src={props.coverUrl} alt="" />{/if}
				<div class="placeholder-copy">
					<strong>{props.title}</strong>
					{#if props.share.artists}<span>{props.share.artists}</span>{/if}
				</div>
			</div>
		{/if}
		<!-- 热评期间保留已加载的舞台并继续校时，回到歌词时无需重新挂载。 -->
		<iframe
			bind:this={frame}
			src={SHARED_STAGE_URL}
			title="桌面律动舞台"
			sandbox="allow-scripts allow-same-origin"
			referrerpolicy="no-referrer"
			aria-label="律动歌词"
			class:covered={!!comment}
			onload={loaded}
			onerror={mountError}
		></iframe>
		{#if comment}
			<figure class="hot-comment" aria-label="间奏热评" style:color={scene.theme.primaryColor} style:--secondary={scene.theme.secondaryColor}>
				<small>热评</small>
				<blockquote>{comment.text}</blockquote>
				<figcaption>
					{#if comment.author}<span>{comment.author}</span>{/if}
					{#if comment.likes > 0}<span>{comment.likes.toLocaleString()} 人喜欢</span>{/if}
				</figcaption>
			</figure>
		{/if}
	</div>
{:else}
	<div class="stage-fallback">
		<Stage {...props} style={fallbackStyle} />
		<!-- 舞台挂了只剩简版画布，得让听众知道不是页面坏了。 -->
		{#if failed}
			<p class="fallback-note" role="status">桌面舞台加载失败，已切换为简版歌词</p>
		{/if}
	</div>
{/if}

<style>
	.folia-stage { display: grid; width: 100%; height: 100%; grid-template: minmax(0, 1fr) / minmax(0, 1fr); }

	.stage-placeholder {
		position: relative;
		grid-area: 1 / 1;
		display: grid;
		place-items: center;
		overflow: hidden;
	}
	/* 封面只做氛围底，模糊后不会和标题抢视线。 */
	.stage-placeholder img {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		object-fit: cover;
		filter: blur(28px) saturate(.85);
		opacity: .34;
		transform: scale(1.12);
	}
	.placeholder-copy {
		position: relative;
		display: grid;
		gap: 8px;
		padding: 0 32px;
		text-align: center;
		text-wrap: balance;
	}
	.placeholder-copy strong { font-size: clamp(20px, 3.4vw, 40px); font-weight: 600; line-height: 1.25; }
	.placeholder-copy span { font-size: clamp(13px, 1.5vw, 17px); opacity: .72; }
	iframe, .hot-comment { grid-area: 1 / 1; }
	iframe { display: block; width: 100%; height: 100%; border: 0; }
	.stage-fallback { position: relative; width: 100%; height: 100%; }
	.fallback-note {
		position: absolute;
		left: 50%;
		bottom: 16px;
		margin: 0;
		padding: 6px 14px;
		transform: translateX(-50%);
		border-radius: 999px;
		background: rgb(0 0 0 / .55);
		color: #fff;
		font-size: 12px;
		white-space: nowrap;
	}
	iframe.covered { visibility: hidden; }
	.hot-comment { place-self: center; width: min(760px, 80%); max-height: 100%; margin: 0; overflow: auto; overflow-wrap: anywhere; }
	.hot-comment small, figcaption { color: var(--secondary); font-size: 13px; }
	.hot-comment small { font-weight: 700; }
	blockquote { margin: 12px 0; font-size: clamp(22px, 3vw, 34px); font-weight: 600; line-height: 1.5; }
	figcaption { display: flex; flex-wrap: wrap; gap: 4px 14px; }
</style>
