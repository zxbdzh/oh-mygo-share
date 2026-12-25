<script lang="ts">
	import mark from '#lib/assets/favicon.svg';

	let { unavailable = false }: { unavailable?: boolean } = $props();
</script>

<main class:unavailable>
	<header><img src={mark} width="30" height="30" alt="" />Oh MyGo Share</header>
	<div class="spread">
		<div class="sleeve" aria-hidden="true">
			<div class="vinyl"></div>
			<div class="jacket"></div>
		</div>
		<div class="copy">
			{#if unavailable}
				<h1>分享不可用</h1>
				<p role="alert">链接可能已过期或被撤销。<br />请朋友重新分享这首歌。</p>
				<a href="/">回到首页</a>
			{:else}
				<h1>这一句，<br />想让你听。</h1>
				<p>打开朋友发来的听歌链接，<br />或扫描歌词卡上的二维码，直接收听。</p>
				<details>
					<summary>怎么分享一首歌？</summary>
					<p>在 Oh MyGo Music 打开分享卡片，选好整首或片段，点「生成听歌链接」发给朋友。</p>
				</details>
			{/if}
		</div>
	</div>
</main>

<style>
	main {
		--edge: clamp(24px, 6vw, 108px);
		box-sizing: border-box;
		min-height: 100svh;
		display: grid;
		grid-template-rows: auto 1fr;
		padding: max(20px, env(safe-area-inset-top)) max(var(--edge), env(safe-area-inset-right)) max(48px, env(safe-area-inset-bottom)) max(var(--edge), env(safe-area-inset-left));
		background: radial-gradient(ellipse at 68% 35%, #264453, transparent 64%), #0c151b;
		color: #f8fbfc;
	}
	header { display: flex; align-items: center; gap: 11px; font-size: 17px; font-weight: 650; }
	.spread {
		width: min(100%, 1140px);
		margin: auto;
		display: grid;
		grid-template-columns: minmax(0, 4fr) minmax(0, 5fr);
		align-items: center;
		gap: 5%;
		padding-top: 36px;
	}
	.copy { grid-area: 1 / 1; }
	h1 { margin: 0; font-size: clamp(52px, 6.25vw, 90px); line-height: 1.21; letter-spacing: -.035em; }
	p { margin: 24px 0 0; max-width: 22em; color: #c4d1d7; font-size: clamp(16px, 1.32vw, 19px); line-height: 1.85; text-wrap: pretty; }
	details, a { margin-top: 22px; }
	details p { margin-top: 4px; font-size: 15px; }
	a, summary { display: inline-flex; align-items: center; min-height: 44px; gap: 12px; color: white; text-decoration: none; font-size: 15px; font-weight: 600; cursor: pointer; }
	summary::-webkit-details-marker { display: none; }
	summary::after, a::before {
		content: ''; width: 7px; height: 7px; border: solid currentColor; border-width: 0 1.5px 1.5px 0;
		transform: rotate(45deg) translateY(-3px);
	}
	details[open] summary::after { transform: rotate(225deg) translate(-2px, -1px); }
	a::before { transform: rotate(135deg); }
	summary:hover, a:hover { color: #ffd6b1; }
	summary:focus-visible, a:focus-visible { outline: 2px solid white; outline-offset: 4px; }
	.sleeve { position: relative; width: min(100%, 84svh); aspect-ratio: 1.48; justify-self: center; }
	.jacket, .vinyl { position: absolute; aspect-ratio: 1; box-shadow: 0 22px 44px #0005; }
	.jacket {
		inset: 0 auto 0 0;
		border-radius: 3px;
		background: #1e3947 url('../assets/tide.svg') center / cover;
		box-shadow: 4px 16px 30px #0006, inset 1px 1px 1px #ffffff38, inset 6px 0 4px #0002;
	}
	.vinyl {
		inset: 2% 0 2% auto;
		border-radius: 50%;
		background:
			radial-gradient(circle, #0a0f12 1%, #ffd3a7 1.2% 20%, #d88356 20% 23%, #101315 23.3% 27%, transparent 27.3%),
			repeating-radial-gradient(circle, #0003 0 1px, transparent 1px 3px),
			conic-gradient(from 7deg, #080b0d, #394046 12%, #111416 18%, #07090b 26%, #252a2c 33%, #090a0b 45%);
		box-shadow: inset 0 0 0 1px #ffffff30, inset 0 0 0 6px #0c0d0eee, 0 16px 34px #0005;
	}
	.unavailable h1 { font-size: clamp(36px, 4.3vw, 62px); }
	.unavailable .sleeve { width: 74%; opacity: .78; filter: grayscale(.8); }
	@media (prefers-reduced-motion: no-preference) {
		.vinyl { animation: slide 700ms cubic-bezier(.2,.75,.2,1) both; }
		@keyframes slide { from { transform: translateX(-48%); } }
	}
	@media (max-width: 720px) {
		main { padding-bottom: max(30px, env(safe-area-inset-bottom)); }
		.spread { grid-template-columns: 1fr; gap: clamp(28px, 6svh, 54px); }
		.sleeve { width: min(100%, 48svh, 400px); }
		.copy { grid-area: auto; text-align: center; }
		h1 { font-size: clamp(38px, 10vw, 54px); }
		p { margin: 16px auto 0; }
		details, a { margin-top: 12px; }
	}
</style>
