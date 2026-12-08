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
		chromeHidden: boolean;
		chromeHeight: number;
	};
	type StageWindow = Window & { ohStage?: {
		update: (scene: unknown, clock: unknown) => void;
		setPlayerChrome: (hidden: boolean, height: number) => void;
	} };
	let props: Props = $props();
	let failed = $state(false);
	let frame = $state<HTMLIFrameElement | null>(null);
	let frameDocument = $state<Document | null>(null);
	let epoch = 0;
	let lastScene: ReturnType<typeof desktopScene> | undefined;
	let sampledCover: string | undefined;
	let sampledTint = $state<string | undefined>(undefined);
	let reduced = $state(false);

	const share = $derived(props.share);
	const style = $derived(props.style);
	const useFolia = $derived(!failed && SHARED_STAGE_STYLES.some((id) => id === style));
	const fallbackStyle = $derived(stageStyles.find((option) => option.value === style)?.value ?? 'flow');
	const scene = $derived(desktopScene({ ...share, stageStyle: style }, props.lyrics, {
		intensity: props.intensity, language: props.language, reduced, sampledTint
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
				if (changed) { lastScene = next; epoch++; }
				// Folia 在两次校时之间自己计时，播放中重发上次 timeupdate 的位置会把歌词拉回。
				const position = playing && audio ? audio.currentTime * 1000 : currentTime;
				const levels = playing && !reduced ? props.getLevels() : null;
				stage.ohStage.update(changed ? { ...next, epoch } : null, { ...desktopClock(position, playing, levels), epoch });
			} catch {
				mountError();
			}
		};
		push();
		const interval = setInterval(push, 100);
		return () => clearInterval(interval);
	});

	$effect(() => {
		if (!frameDocument || !useFolia || !props.chromeHeight) return;
		// 显隐或高度改变只调整字幕，不更换场景，以免重做分词或重置构图。
		(frameDocument.defaultView as StageWindow | null)?.ohStage?.setPlayerChrome(props.chromeHidden, props.chromeHeight);
	});

	$effect(() => {
		if (!useFolia || !frameDocument) return;
		// iframe 内的指针与键盘事件不会冒泡到分享页，仍要能从舞台唤回播放器。
		const listeners = new AbortController();
		const options = { capture: true, passive: true, signal: listeners.signal };
		for (const event of ['pointermove', 'pointerdown', 'pointerup', 'pointercancel'] as const) {
			frameDocument.addEventListener(event, props.onStageActivity, options);
		}
		frameDocument.addEventListener('keydown', () => props.onStageActivity(), options);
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
	<Stage {...props} style={fallbackStyle} />
{/if}

<style>
	.folia-stage { display: grid; width: 100%; height: 100%; grid-template: minmax(0, 1fr) / minmax(0, 1fr); }
	iframe, .hot-comment { grid-area: 1 / 1; }
	iframe { display: block; width: 100%; height: 100%; border: 0; }
	iframe.covered { visibility: hidden; }
	.hot-comment { place-self: center; width: min(760px, 80%); max-height: 100%; margin: 0; overflow: auto; overflow-wrap: anywhere; }
	.hot-comment small, figcaption { color: var(--secondary); font-size: 13px; }
	.hot-comment small { font-weight: 700; }
	blockquote { margin: 12px 0; font-size: clamp(22px, 3vw, 34px); font-weight: 600; line-height: 1.5; }
	figcaption { display: flex; flex-wrap: wrap; gap: 4px 14px; }
</style>
