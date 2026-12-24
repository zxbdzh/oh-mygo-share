<script lang="ts">
	import mark from '#lib/assets/favicon.svg';
</script>

<svelte:head><title>Oh MyGo Share · 听见分享</title></svelte:head>
<main>
	<p class="brand"><img src={mark} width="36" height="36" alt="" /> Oh MyGo Share</p>
	<h1>好听的瞬间，<br />值得分享。</h1>
	<p>打开朋友发来的听歌链接，就能在这里收听。</p>
	<p class="hint">要创建分享，请在 Oh MyGo Music 的分享卡片中选择「生成听歌链接」。</p>
</main>
<style>
	:global(body) { margin: 0; background: #101116; color: #f4f3f0; font-family: 'Segoe UI', 'Microsoft YaHei UI', sans-serif; }
	main { max-width: 50rem; margin: auto; padding: 18vh 8vw; }
	.brand { display: flex; align-items: center; gap: 12px; color: inherit; font-weight: 600; }
	h1 { font-size: clamp(2.5rem, 6vw, 5rem); line-height: 1.15; letter-spacing: -.04em; }
	p { line-height: 1.7; color: #c3c1cb; text-wrap: balance; }
	.hint { max-width: 30rem; font-size: .85rem; color: #96949f; margin-top: 3rem; }
</style>
