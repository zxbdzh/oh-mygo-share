<script lang="ts">
	import ShareWelcome from '#lib/components/ShareWelcome.svelte';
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
		content={cardTitle || cardDescription}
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

{#if data.share && !data.error}
	{#key data.share.token}
		<Player share={data.share} token={data.share.token} />
	{/key}
{:else}
	<ShareWelcome unavailable />
{/if}
