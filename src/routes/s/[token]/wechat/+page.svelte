<script lang="ts">
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
	let busy = $state(false);
	let message = $state('');

	async function sendToWeChat() {
		if (busy || !data.share || !data.card) return;
		busy = true;
		message = '正在连接微信…';
		try {
			const sdk = await waitForOpenSdk();
			if (!sdk) {
				message = '微信分享组件未能加载，可复制链接后在微信中发送。';
				return;
			}
			// ticket 五分钟内只能用一次，等 SDK 就绪后再取，避免白等时把票据耗掉。
			const response = await fetch(`/api/public/${data.share.token}/wechat-ticket`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' }
			});
			if (!response.ok) {
				message = ticketError(await response.json().catch(() => ({})));
				return;
			}
			const { appId, ticket } = await response.json();
			const result = await sdk.shareLink({
				appid: appId,
				txt: data.card.title,
				desc: data.card.description,
				thumburl: data.card.thumbnailUrl,
				url: data.card.shareUrl,
				scene: 'chat',
				ticket
			});
			message = shareResultMessage(result?.errcode);
		} catch {
			message = '微信分享暂时不可用，可复制链接后在微信中发送。';
		} finally {
			busy = false;
		}
	}

	async function copyLink() {
		if (!data.card) return;
		try {
			await navigator.clipboard.writeText(data.card.shareUrl);
			message = '链接已复制，粘贴到微信聊天即可发送。';
		} catch {
			message = '复制失败，请手动复制页面上的链接。';
		}
	}

	function waitForOpenSdk(timeoutMs = 8_000): Promise<NonNullable<Window['wxopensdk']> | null> {
		if (typeof window === 'undefined') return Promise.resolve(null);
		return new Promise((resolve) => {
			let settled = false;
			const settle = (value: NonNullable<Window['wxopensdk']> | null) => {
				if (settled) return;
				settled = true;
				resolve(value);
			};
			const deadline = Date.now() + timeoutMs;
			const poll = () => {
				const sdk = window.wxopensdk;
				if (sdk?.ready) return settle(sdk);
				if (sdk) sdk.onReady = () => settle(sdk);
				if (Date.now() >= deadline) return settle(null);
				setTimeout(poll, 200);
			};
			poll();
		});
	}

	function ticketError(body: { error?: string }): string {
		switch (body.error) {
			case 'wechat_rate_limited':
				return '操作太频繁，请稍后再试。';
			case 'wechat_unavailable':
				return '当前分享服务未启用微信分享。';
			case 'expired':
			case 'revoked':
				return '分享链接已不可用。';
			default:
				return '微信分享暂时不可用，可复制链接后在微信中发送。';
		}
	}

	function shareResultMessage(errcode?: number): string {
		switch (errcode) {
			case 0:
				return '已在微信中打开，请选择聊天发送。';
			case 3:
			case -11029:
				return '微信授权已过期，请重试。';
			case -11032:
				return '当前域名未在微信开放平台登记为业务域名。';
			case -11033:
				return '微信分享需要 HTTPS 页面。';
			case -11034:
				return '微信开放平台未开通网页分享权限。';
			case -11036:
				return '微信版本过低，需要 4.1.0 及以上版本。';
			default:
				return '微信分享未能完成，可复制链接后在微信中发送。';
		}
	}
</script>

<svelte:head>
	<title>{data.share ? `${data.share.title} · 发送到微信` : 'Oh MyGo Share'}</title>
	<meta name="robots" content="noindex" />
	<!-- 微信 PC OpenSDK：在已登录的 PC 微信里直接发送网页卡片。 -->
	<script src="https://res.wx.qq.com/connect/zh_CN/htmledition/js/wxopensdk.js"></script>
</svelte:head>

{#if data.error}
	<main class="wechat-page">
		<section class="panel">
			<p class="eyebrow">Oh MyGo Share</p>
			<h1>分享不可用</h1>
			<p>此链接已过期、被撤销，或无法播放。</p>
		</section>
	</main>
{:else if data.share && data.card}
	<main class="wechat-page">
		<section class="panel">
			<p class="eyebrow">发送到微信</p>
			<div class="preview">
				<img class="cover" src={data.share.coverUrl ?? '/wechat-thumb.png'} alt="" />
				<div class="meta">
					<h1>{data.share.title}</h1>
					<p class="artists">{data.share.artists}</p>
					<p class="link">{data.card.shareUrl}</p>
				</div>
			</div>
			<div class="actions">
				<button type="button" class="primary" onclick={sendToWeChat} disabled={busy}>
					{busy ? '正在准备…' : '发送到微信'}
				</button>
				<button type="button" onclick={copyLink}>复制链接</button>
			</div>
			{#if message}<p class="message" role="status">{message}</p>{/if}
			<p class="hint">需要电脑已登录微信 4.1.0 及以上版本，并在微信开放平台登记过当前域名。发送失败时可复制链接在微信中手动发送。</p>
		</section>
	</main>
{:else}
	<main class="wechat-page"><p>正在准备分享…</p></main>
{/if}

<style>
	:global(body) {
		margin: 0;
	}

	.wechat-page {
		align-items: center;
		background: #101116;
		box-sizing: border-box;
		color: #f4f3f0;
		display: flex;
		min-height: 100svh;
		padding: 2rem;
	}

	.panel {
		margin: 0 auto;
		max-width: 40rem;
		width: 100%;
	}

	.eyebrow {
		color: #e98ab8;
		font-size: 0.72rem;
		letter-spacing: 0.12em;
		margin: 0 0 0.75rem;
		text-transform: uppercase;
	}

	h1 {
		font-size: clamp(1.8rem, 4vw, 2.8rem);
		letter-spacing: -0.04em;
		line-height: 1.15;
		margin: 0 0 0.35rem;
	}

	.preview {
		align-items: center;
		background: #191a21;
		border: 1px solid #2a2b34;
		border-radius: 1.25rem;
		display: flex;
		gap: 1.25rem;
		padding: 1.25rem;
	}

	.cover {
		background: #26272f;
		border-radius: 0.9rem;
		flex: none;
		height: 7.5rem;
		object-fit: cover;
		width: 7.5rem;
	}

	.meta {
		min-width: 0;
	}

	.artists {
		color: #b5b3bd;
		margin: 0 0 0.75rem;
	}

	.link {
		color: #86848f;
		font-size: 0.75rem;
		margin: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.actions {
		display: flex;
		flex-wrap: wrap;
		gap: 0.75rem;
		margin-top: 1.25rem;
	}

	button {
		background: #26272f;
		border: 0;
		border-radius: 999px;
		color: #f4f3f0;
		cursor: pointer;
		font: inherit;
		padding: 0.8rem 1.6rem;
	}

	button.primary {
		background: #e98ab8;
		color: #1a1015;
		font-weight: 600;
	}

	button:disabled {
		cursor: default;
		opacity: 0.6;
	}

	.message {
		color: #f4f3f0;
		margin: 1rem 0 0;
	}

	.hint {
		color: #86848f;
		line-height: 1.6;
		margin: 1.5rem 0 0;
	}
</style>
