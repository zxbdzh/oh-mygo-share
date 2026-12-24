<script lang="ts">
	import mark from '#lib/assets/favicon.svg';
	import Player from '../../../lib/components/Player.svelte';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	// 社交卡片标题统一「歌名 - 歌手」，没有歌手信息时只留歌名
	const cardTitle = $derived(
		data.share
			? data.share.artists
				? `${data.share.title} - ${data.share.artists}`
				: data.share.title
			: ''
	);
	const cardDescription = '来自 Oh MyGo Share 的聆听分享';
</script>

<svelte:head>
	<title>{data.share ? `${data.share.title} · Oh MyGo Share` : 'Oh MyGo Share'}</title>
	<meta
		name="description"
		content={data.share ? `${data.share.title} by ${data.share.artists}` : 'Shared listening page'}
	/>
	{#if data.share}
		<meta property="og:type" content="website" />
		<meta property="og:site_name" content="Oh MyGo Share" />
		<meta property="og:title" content={cardTitle} />
		<meta property="og:description" content={cardDescription} />
		<meta property="og:url" content={data.share.pageUrl} />
		<meta name="twitter:card" content="summary" />
		<meta name="twitter:title" content={cardTitle} />
		<meta name="twitter:description" content={cardDescription} />
		<!-- 无封面时不输出图片标签，避免卡片图文不符 -->
		{#if data.share.coverUrl}
			<meta property="og:image" content={data.share.coverUrl} />
			<meta name="twitter:image" content={data.share.coverUrl} />
		{/if}
	{/if}
</svelte:head>

{#if data.error}
	<main class="error-page">
		<div>
			<p class="eyebrow"><img src={mark} width="32" height="32" alt="" /> Oh MyGo Share</p>
			<h1>分享不可用</h1>
			<p>此链接已过期、被撤销，或无法播放。</p>
		</div>
	</main>
{:else if data.share}
	{#key data.share.token}
		<Player share={data.share} token={data.share.token} />
	{/key}
{:else}
	<main class="loading-page"><p><img src={mark} width="32" height="32" alt="Oh MyGo Share" /> 正在准备分享…</p></main>
{/if}

<style>
	:global(body) {
		margin: 0;
	}

	.error-page,
	.loading-page {
		align-items: center;
		background: #101116;
		box-sizing: border-box;
		color: #f4f3f0;
		display: flex;
		min-height: 100svh;
		padding: 2rem;
	}

	.error-page > div,
	.loading-page p {
		margin: 0 auto;
		max-width: 32rem;
	}

	.eyebrow,
	.loading-page p {
		display: flex;
		align-items: center;
		gap: 10px;
		font: 600 1rem 'Segoe UI', sans-serif;
	}

	h1 {
		font-size: clamp(2.2rem, 6vw, 4.5rem);
		letter-spacing: -0.05em;
		margin: 0.5rem 0;
	}

	.error-page p:last-child,
	.loading-page p {
		color: #b5b3bd;
		line-height: 1.6;
	}
</style>
