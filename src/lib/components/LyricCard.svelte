<script lang="ts">
	import type { ShareMetadata } from '../types';
	import type { lyricCard } from '../lyric-card';
	import { sampleCoverTint } from '../shared-stage';

	let { share, card, tint = $bindable() }: {
		share: ShareMetadata;
		card: NonNullable<ReturnType<typeof lyricCard>>;
		tint?: string;
	} = $props();
	const template = $derived(share.template);
	const layout = $derived(card.layout);
	const dark = $derived(layout.palette === 'dark' || (!layout.palette && (
		['cinema', 'story', 'cyber', 'tiles'].includes(template) || layout.variant === 'night'
	)));
	let missing = $state(false);

	function sample(image: Element) {
		// 分享者指定的纸色不变，外层背景仍取封面色。
		if (!(image instanceof HTMLImageElement)) return;
		try {
			const canvas = document.createElement('canvas');
			canvas.width = canvas.height = 12;
			const context = canvas.getContext('2d');
			if (!context) return;
			context.drawImage(image, 0, 0, 12, 12);
			tint = sampleCoverTint(context.getImageData(0, 0, 12, 12).data);
		} catch {
			// 跨域封面仍可展示；取色失败不影响纸色、文字对比度或舞台配色。
		}
	}
</script>

<article class="sheet" class:square={share.cardSquare} class:dark class:instrumental={!card.lines.length}
	data-template={template} data-variant={layout.variant} data-palette={layout.palette}
	data-font={layout.font} data-align={layout.alignment} data-size={layout.textSize} style:--tint={layout.palette ? undefined : tint}>
	{#if template === 'magazine'}
		<div class="masthead" lang="en"><b>Lyric Journal</b><span>VOL. 01</span></div>
	{:else if template === 'receipt'}
		<div class="masthead" lang="en">MUSIC RECEIPT</div>
	{:else if template === 'retro'}
		<div class="masthead" aria-hidden="true"><b>♫ &nbsp; Messages</b><span>–　□　×</span></div>
	{:else if template === 'ticket'}
		<div class="masthead" lang="en">ADMIT ONE <span>№ 001</span></div>
	{:else if template === 'walkman'}
		<div class="masthead" lang="en">Music Library <span aria-hidden="true">▰▰▰</span></div>
	{:else if template === 'cyber'}
		<div class="masthead" aria-hidden="true">AUDIO // 01 <span>✦　+　+</span></div>
	{/if}

	<div class="record">
		<div class="art" aria-hidden="true">
			{#if share.coverUrl && !missing}
				<img src={share.coverUrl} alt="" onload={(event) => sample(event.currentTarget)} onerror={() => { missing = true; }} />
			{:else}
				<svg class="placeholder" viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="2">
					<circle cx="32" cy="32" r="29" /><circle cx="32" cy="32" r="22" opacity=".5" />
					<path d="M36 39V20l8 5" /><ellipse cx="30" cy="40" rx="6" ry="4" />
				</svg>
			{/if}
		</div>
		<div class="byline">
			<h1 class:long={share.title.length > 32}>{share.title}</h1>
			{#if share.artists}<p>{share.artists}</p>{/if}
		</div>
	</div>

	{#if card.lines.length}
		<!-- svelte-ignore a11y_no_noninteractive_tabindex (古籍的竖排列可用方向键横向翻阅) -->
		<section class="verses" aria-label="选句" tabindex={template === 'book' ? 0 : undefined}>
			{#each card.lines as line (line.index)}
				{#if line.gap}<div class="omission">…</div>{/if}
				<p class="line" data-line={line.index}>
					{#if line.highlight}<strong>{line.text}</strong>{:else}<span>{line.text}</span>{/if}
					{#if line.translation}<small>{line.translation}</small>{/if}
				</p>
			{/each}
		</section>
	{/if}

	{#if template === 'walkman'}
		<div class="wheel" aria-hidden="true">MENU</div>
	{:else if template === 'ink'}
		<svg class="hills" viewBox="0 0 320 90" preserveAspectRatio="none" aria-hidden="true">
			<path opacity=".22" d="M0 14Q48 60 110 31T205 33T320 0V90H0Z" />
			<path opacity=".38" d="M0 48Q52 12 106 50T215 43T320 28V90H0Z" />
			<path opacity=".64" d="M0 50Q34 20 94 68T231 68T320 63V90H0Z" />
		</svg>
	{/if}
	<footer>
		{#if template === 'magazine'}
			<svg class="wave" viewBox="0 0 240 22" preserveAspectRatio="none" aria-hidden="true">
				{#each [3, 8, 15, 9, 18, 11, 5, 10, 7, 3, 9, 14, 5, 11, 6, 17, 8, 12, 4, 9] as height, i}
					{#each [0, 80, 160] as start}
						<path d={`M${start + i * 4 + 2} ${11 - height / 2}v${height}`} />
					{/each}
				{/each}
			</svg>
		{:else if template === 'receipt' || template === 'ticket'}
			<div class="barcode" aria-hidden="true"></div>
		{:else if template === 'book' || template === 'bamboo' || template === 'ink' || template === 'dunhuang'}
			<span class="seal" aria-hidden="true">音</span>
		{:else}
			<span aria-hidden="true">{template === 'cassette' ? 'SIDE A' : '01 / 01'}</span>
		{/if}
		<span>{share.mode === 'clip' ? '片段分享' : '整首分享'}</span>
	</footer>
</article>

<style>
	/* 竖排时 cqi 会改按纵轴取值；所有构图均按阅读栏的物理宽度缩放，长文本由阅读区滚动。 */
	.sheet {
		--serif: Georgia, 'Songti SC', SimSun, serif;
		--mono: 'SFMono-Regular', Consolas, monospace;
		--paper: #faf9f6;
		--print: #17171f;
		--spot: #5736b5;
		--faint: color-mix(in srgb, var(--print) 74%, var(--paper));
		--rule: color-mix(in srgb, var(--print) 28%, var(--paper));
		--wash: color-mix(in srgb, var(--spot) 10%, var(--paper));
		--size: max(14px, 4.4cqw);
		--art: 39cqw;
		--gap: 3cqw;
		box-sizing: border-box;
		position: relative;
		isolation: isolate;
		display: flex;
		flex: none;
		flex-direction: column;
		gap: var(--gap);
		min-height: 133.333cqw;
		margin-block: auto;
		padding: 5.4cqw;
		border-radius: 5px;
		background: var(--paper);
		color: var(--print);
		overflow-wrap: anywhere;
		line-height: 1.4;
	}
	.square { --art: 27cqw; --gap: 2cqw; min-height: 100cqw; padding-block: 3.8cqw; }
	.dark { --paper: #191823; --print: #fffdf8; --spot: #cfbaff; }
	.sheet[data-palette=''] {
		--spot: color-mix(in srgb, var(--tint, #7346ff) 34%, #220966);
		--paper: color-mix(in srgb, var(--tint, #876a46) 4%, white);
	}
	.dark[data-palette=''] {
		--spot: color-mix(in srgb, var(--tint, #7453da) 32%, white);
		--paper: color-mix(in srgb, var(--tint, #7453da) 12%, #101019);
	}
	.sheet[data-palette='monochrome'] { --paper: white; --spot: #101010; }
	.sheet[data-palette='monochrome']:not([data-template='cyber']), [data-palette='monochrome'] .art { filter: grayscale(1); }
	.sheet[data-size='small'] { --size: max(13px, 3.85cqw); }
	.sheet[data-size='large'] { --size: max(16px, 5.3cqw); }
	.sheet[data-font='serif'] .verses, [data-template='book'] { font-family: var(--serif); }
	.sheet[data-align='left']:not([data-template='book']) .verses { text-align: left; }
	.masthead, footer { display: flex; align-items: center; justify-content: space-between; gap: 3cqw; }
	.masthead { font: 600 max(11px, 3.2cqw)/1.4 var(--mono); }
	.masthead span { font: 500 max(10px, 2.7cqw)/1 var(--mono); }
	.record { display: flex; align-items: center; gap: 4cqw; }
	.art {
		position: relative;
		flex: none;
		display: grid;
		grid-template: minmax(0, 1fr) / minmax(0, 1fr);
		place-items: center;
		width: var(--art);
		height: var(--art);
		background: linear-gradient(135deg, var(--wash), var(--rule));
		color: var(--faint);
	}
	.art img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; border-radius: inherit; }
	.placeholder { width: 60%; max-height: 78%; }
	.byline { min-width: 0; }
	h1, p { margin: 0; }
	h1 { font-size: max(18px, 6cqw); letter-spacing: -.03em; line-height: 1.15; }
	h1.long { font-size: max(16px, 4.8cqw); }
	.byline p { color: var(--faint); margin-top: 1.6cqw; font-size: max(11px, 3.1cqw); }
	.verses { margin-block: auto; font-size: var(--size); text-align: center; }
	.line span, .line strong, .line small { white-space: pre-wrap; }
	.line + .line { margin-block-start: var(--gap); }
	strong { display: block; color: var(--spot); font-size: 1.32em; line-height: 1.32; }
	small { display: block; color: var(--faint); font-size: max(12px, .77em); margin-block-start: .6cqw; }
	.omission { color: var(--faint); padding-block: .3em; line-height: 1; }
	footer { color: var(--faint); font: 500 max(11px, 3.1cqw)/1.4 var(--mono); }
	footer span:last-child { flex: none; }
	.instrumental .record { margin-block: auto; }
	.instrumental .art { --art: 45cqw; }

	/* 经典排版：无边框留白、网格、横幅杂志和大字海报。 */
	[data-template='minimal'] .record { flex-direction: column; text-align: center; }
	[data-template='minimal'] .art { border-radius: 3cqw; }
	[data-template='minimal'] footer { border-top: 1px solid var(--rule); padding-top: 2.4cqw; }
	[data-template='swiss'] { box-shadow: inset 0 0 0 4cqw var(--paper), inset 0 0 0 calc(4cqw + 1px) var(--print); padding: 7cqw; }
	[data-template='swiss'] .record { flex-direction: row-reverse; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid; padding-bottom: 3cqw; }
	[data-template='swiss'] .art { width: 19cqw; height: 19cqw; border-radius: 50%; box-shadow: 2.5cqw 2.5cqw #ee4d2c; }
	[data-template='swiss'] h1 { font-weight: 900; font-size: 8cqw; text-transform: uppercase; }
	[data-template='swiss'] footer { background: var(--print); color: var(--paper); padding: 2.4cqw; }
	[data-template='magazine'] { padding-block: 2.9cqw 4.8cqw; --gap: 2.5cqw; }
	[data-template='magazine'] .masthead { border-bottom: 1.5px solid; padding-bottom: 1.6cqw; }
	[data-template='magazine'] .masthead b { font: 700 max(12px, 3.55cqw)/1.2 'Segoe UI', sans-serif; }
	[data-template='magazine'] .record { display: block; padding-bottom: 2.5cqw; border-bottom: 1px solid var(--rule); }
	[data-template='magazine'] .art { width: 100%; height: 43.5cqw; margin-bottom: 2.5cqw; }
	[data-template='magazine'].square { padding-block: 2.5cqw; --gap: 1.8cqw; }
	[data-template='magazine'].square .art { height: 21cqw; margin-bottom: 1.8cqw; }
	[data-template='magazine'].square footer { padding-top: 1.6cqw; }
	[data-template='magazine'] h1 { font-family: var(--serif); font-style: italic; font-weight: 600; }
	[data-template='magazine'] footer { border-top: 1px solid var(--print); padding-top: 4cqw; }
	.wave { width: 76%; height: 6cqw; stroke: var(--spot); stroke-width: 2; stroke-linecap: round; opacity: .68; }
	[data-template='poster'] .record { align-items: flex-start; border-block: 1.8cqw solid; padding-block: 2.4cqw; }
	[data-template='poster'] .art { width: 18cqw; height: 18cqw; }
	[data-template='poster'] .verses { font-weight: 900; font-size: calc(var(--size) * 1.65); letter-spacing: -.05em; line-height: 1.12; }
	[data-template='poster'] small { font-weight: 500; font-size: .6em; letter-spacing: normal; }

	/* 实物：唱片沟槽、侧标、相纸、票券、小票与双轮磁带。 */
	[data-template='vinyl'] .record { flex-direction: column; text-align: center; }
	[data-template='vinyl'] .art {
		width: calc(var(--art) * .58); height: calc(var(--art) * .58); border-radius: 50%;
		border: calc(var(--art) * .34) solid transparent;
		background: repeating-radial-gradient(#101013 0 2px, #38383d 2px 3px) border-box;
		box-shadow: 0 2cqw 4cqw #0003;
	}
	[data-template='vinyl'] .art::after { content: ''; position: absolute; width: 3cqw; aspect-ratio: 1; background: var(--paper); border-radius: 50%; }
	[data-template='cd'] { padding-left: 49cqw; }
	[data-template='cd'] .art { position: absolute; inset: 0 auto 0 0; width: 42cqw; height: 100%; }
	[data-template='cd'] .art::after {
		content: 'STEREO　 /　 01'; position: absolute; inset: 0 auto 0 0; writing-mode: vertical-rl;
		padding: 4cqw 2cqw; background: #b3331e; color: white; font: bold 3.5cqw/1 var(--mono); letter-spacing: .2em;
	}
	[data-template='cd'] footer { border-top: 1px solid; padding-top: 2cqw; }
	[data-template='polaroid'] .record { display: block; padding: 2.4cqw 2.4cqw 4cqw; background: var(--paper); box-shadow: 0 1cqw 4cqw #0003; transform: rotate(-2deg); }
	[data-template='polaroid'] .art { width: 100%; height: calc(var(--art) * 1.35); }
	[data-template='polaroid'] .byline { margin-top: 3cqw; text-align: center; font-family: var(--serif); }
	[data-template='polaroid'] .verses { padding-top: 2cqw; }
	[data-template='ticket'] .masthead { padding: 2.2cqw; color: var(--paper); background: var(--print); letter-spacing: .24em; }
	[data-template='ticket'] .art { width: 25cqw; height: 25cqw; border-radius: 2cqw; }
	[data-template='ticket'] footer { padding-block: 4cqw 1cqw; border-top: 2px dashed var(--rule); }
	[data-template='ticket'] { mask: radial-gradient(circle at 0 calc(100% - 18cqw), transparent 3cqw, black 3.1cqw), radial-gradient(circle at 100% calc(100% - 18cqw), transparent 3cqw, black 3.1cqw); mask-composite: intersect; }
	[data-template='receipt'] { font-family: var(--mono); border-block: 1.5cqw dotted var(--rule); }
	[data-template='receipt'] .record { flex-direction: column; border-block: 1px dashed; padding-block: 3cqw; gap: 2cqw; text-align: center; }
	[data-template='receipt'] .art { width: 17cqw; height: 17cqw; filter: grayscale(1); }
	[data-template='receipt'] h1 { font-size: 4.6cqw; }
	[data-template='receipt'] .masthead { justify-content: center; letter-spacing: .32em; }
	[data-template='receipt'] footer { border-top: 1px dashed; padding-top: 3cqw; }
	.barcode { width: 55%; height: 7cqw; background: repeating-linear-gradient(90deg, currentColor 0 1px, transparent 1px 4px, currentColor 4px 7px, transparent 7px 9px, currentColor 9px 11px, transparent 11px 12px); }
	[data-template='cassette'] .record { position: relative; gap: 3cqw; border: 1.8cqw solid #383641; border-radius: 3cqw; padding: 3cqw 3cqw 20cqw; background: linear-gradient(transparent calc(100% - 18cqw), #ae432c 0); }
	[data-template='cassette'] .art { width: 18cqw; height: 18cqw; }
	[data-template='cassette'] .record::after {
		content: ''; position: absolute; bottom: 3cqw; left: 17%; width: 66%; height: 12cqw; border-radius: 8cqw;
		background: radial-gradient(circle at 12% 50%, #25232a 2cqw, #e4e1db 2.2cqw 4cqw, transparent 4.2cqw),
			radial-gradient(circle at 88% 50%, #25232a 2cqw, #e4e1db 2.2cqw 4cqw, transparent 4.2cqw), #24222a;
	}

	/* 纸品 */
	[data-template='journal'] { padding-left: 12cqw; background: repeating-linear-gradient(transparent 0 8cqw, var(--wash) 8cqw calc(8cqw + 1px)), var(--paper); }
	[data-template='journal']::before { content: ''; position: absolute; inset: 2cqw auto 2cqw 0; width: 8cqw; background: radial-gradient(circle, var(--rule) 1.3cqw, transparent 1.5cqw) 0 0 / 8cqw 8cqw; }
	[data-template='journal'] .art { transform: rotate(-5deg); border: 1.6cqw solid var(--paper); box-shadow: 0 1cqw 3cqw #0003; width: 32cqw; height: 32cqw; }
	[data-template='journal'] .art::after, [data-template='note']::before { content: ''; position: absolute; top: -2cqw; left: 21%; width: 58%; height: 5cqw; background: #d3ae7399; transform: rotate(4deg); }
	[data-template='note'] { padding-top: 11cqw; background: linear-gradient(var(--wash) 1px, transparent 1px) 0 0 / 6cqw 6cqw, linear-gradient(90deg, var(--wash) 1px, transparent 1px) 0 0 / 6cqw 6cqw, var(--paper); }
	[data-template='note']::before { width: 32cqw; left: 34cqw; height: 6cqw; top: 1cqw; transform: rotate(-3deg); }
	[data-template='note'] .art { width: 24cqw; height: 24cqw; border-radius: 3cqw; }
	[data-variant='sticker'] .record { flex-direction: row-reverse; justify-content: space-between; }
	[data-variant='sticker'] .art { border: 1.6cqw solid white; box-shadow: 0 1cqw 2cqw #0003; border-radius: 50%; transform: rotate(9deg); }
	[data-variant='sticker'] .verses { padding: 6cqw; background: color-mix(in srgb, #ffe455 18%, var(--paper)); box-shadow: 0 1cqw 3cqw #0003; border-bottom-right-radius: 8cqw; }

	/* 随身听、磁贴、聊天窗口 */
	[data-template='walkman'] { border-radius: 5cqw; box-shadow: inset 0 0 4cqw #85858766; }
	[data-template='walkman'] .masthead { background: var(--rule); padding: 1.5cqw 3cqw; margin-bottom: calc(-1 * var(--gap)); border-radius: 2cqw 2cqw 0 0; }
	[data-template='walkman'] .record { border: 2px solid; padding: 3cqw; border-radius: 0 0 2cqw 2cqw; }
	[data-template='walkman'] .art { width: 20cqw; height: 20cqw; }
	.wheel { align-self: center; width: var(--art); aspect-ratio: 1; text-align: center; padding-top: 1.5cqw; box-sizing: border-box; font: 600 2.7cqw var(--mono); border-radius: 50%; background: radial-gradient(circle, var(--rule) 29%, var(--wash) 30%); }
	[data-template='tiles'] .record { display: grid; grid-template-columns: 37cqw minmax(0, 1fr); gap: 2cqw; }
	[data-template='tiles'] .art { width: 100%; height: 37cqw; }
	[data-template='tiles'] .byline { padding: 3cqw; background: #12547d; color: white; align-self: stretch; }
	[data-template='tiles'] .byline p { color: #dcefff; }
	[data-template='tiles'] .line { padding: 3cqw; background: var(--wash); }
	[data-template='tiles'] .line:nth-of-type(even) { margin-inline-start: 12cqw; border-left: 2cqw solid #19796b; }
	[data-template='retro'] { border: 1.6cqw solid #5489bd; border-radius: 4cqw; }
	[data-template='retro'] .masthead { background: linear-gradient(#3173b5, #214a77); color: white; margin: -5.4cqw -5.4cqw 0; padding: 2.5cqw 4cqw; border-radius: 2cqw 2cqw 0 0; }
	[data-template='retro'].square { padding-block: 5.4cqw; }
	[data-template='retro'] .art { border: 1px solid; padding: 1cqw; width: 18cqw; height: 18cqw; }
	[data-template='retro'] .verses { background: var(--wash); border: 1px inset var(--rule); padding: 3cqw; }
	[data-template='retro'] .line { border-inline-start: 3px solid var(--spot); padding-inline: 2cqw; }
	[data-template='retro'][data-variant='pixel'] { border: 3px solid var(--print); border-radius: 0; box-shadow: inset -1cqw -1cqw var(--rule); font-family: var(--mono); }
	[data-variant='pixel'] .masthead { border-radius: 0; background: #39286d; }
	[data-variant='pixel'] .art { image-rendering: pixelated; box-shadow: 1cqw 1cqw var(--print); }
	[data-variant='pixel'] .line { border: 0; border-bottom: 1px dotted; padding-block: 1cqw; }

	/* 气泡形状和排列是变体的一部分，正文仍按指定方式对齐。 */
	[data-template='chat'] { --bubble: #407ccc; }
	[data-template='chat'] .record { padding-bottom: 3cqw; border-bottom: 1px solid var(--rule); }
	[data-template='chat'] .art { height: 14cqw; width: 14cqw; border-radius: 50%; }
	[data-template='chat'] h1 { font-size: 4.8cqw; }
	[data-template='chat'] .verses { margin-block: var(--gap) auto; }
	[data-template='chat'] .line { width: fit-content; max-width: 78%; padding: 2.2cqw 3.4cqw; border-radius: 4cqw 4cqw 4cqw 1cqw; background: var(--wash); }
	[data-template='chat'] .line:nth-of-type(even) { margin-inline-start: auto; background: color-mix(in srgb, var(--bubble) 18%, var(--paper)); border-radius: 4cqw 4cqw 1cqw; }
	[data-template='chat'][data-variant='mint'] { --bubble: #10bc68; }
	[data-template='chat'][data-variant='mint'] .line { border-radius: 1.5cqw; border-inline-start: 1cqw solid #2b9268; }
	[data-variant='mint'] .art { border-radius: 2cqw; }
	[data-template='chat'][data-variant='night'] { --bubble: #9777ff; }
	[data-template='chat'][data-variant='night'] .line { margin-inline: auto 0; border-radius: 5cqw; box-shadow: inset 0 0 0 1px #9782df; }
	[data-template='chat'][data-variant='pop'] { --bubble: #ed387e; }
	[data-template='chat'][data-variant='pop'] .line { border: 2px solid; border-radius: 5cqw; box-shadow: 1.2cqw 1.2cqw #d74d89; margin-bottom: 4cqw; }
	[data-template='chat'][data-variant='mono'] .line { margin-inline: auto; background: transparent; border: 1px solid; border-radius: .5cqw; }
	[data-template='chat'][data-variant='mono'] { filter: grayscale(1); }

	/* 电影宽银幕、霓虹画框、满版封面。文字始终落在实色或有遮罩的区域。 */
	[data-template='cinema'] .record { display: block; text-align: center; }
	[data-template='cinema'] .art { margin: 0 -5.4cqw 4cqw; width: 100cqw; height: var(--art); border-block: 5cqw solid #09090a; }
	[data-template='cinema'] .verses { border-block: 1px solid var(--rule); padding-block: 4cqw; }
	[data-template='story'] .art, [data-template='cyber'] .art { position: absolute; z-index: -1; inset: 0; width: 100%; height: 100%; border-radius: 5px; opacity: .21; }
	[data-template='story'] .record { margin-block: auto 1cqw; }
	[data-template='story'] .art { mask-image: linear-gradient(to bottom, black 0 22%, #0002 62%); opacity: .85; }
	[data-template='story'] .byline { padding: 4cqw; background: color-mix(in srgb, var(--paper) 90%, transparent); border-left: 1.5cqw solid var(--spot); }
	[data-template='story'] .verses { margin-block: 2cqw; background: color-mix(in srgb, var(--paper) 85%, transparent); padding: 3cqw; }
	[data-template='story'] footer { padding: 1cqw; background: var(--paper); }
	[data-template='cyber'] { box-shadow: inset 0 0 0 1cqw #15dfe8, inset 0 0 0 1.5cqw #fd4bb0; }
	[data-template='cyber'] h1 { font-size: 9cqw; text-shadow: -.45cqw 0 #0fc9ed, .45cqw 0 #f745b3; }
	[data-template='cyber'] .verses { border-left: 1cqw solid #0ecbd5; padding-inline: 3cqw; }
	[data-template='cyber'] .masthead { border-bottom: 1px dashed; padding-bottom: 2cqw; }

	/* 国风四种独立构图 */
	.seal { background: #a63625; color: white; padding: 1cqw; font: 600 3.5cqw var(--serif); }
	[data-template='ink'] .record { flex-direction: row-reverse; justify-content: space-between; }
	[data-template='ink'] .art { width: 18cqw; height: 18cqw; border-radius: 50%; box-shadow: 1cqw -.5cqw #b34c31; filter: saturate(.55); }
	.hills { width: 100cqw; height: 23cqw; margin-inline: -5.4cqw; fill: #588183; }
	[data-template='book'] { border: 1cqw double; padding: 4cqw; }
	[data-template='book'] .record { flex-direction: row-reverse; justify-content: flex-start; text-align: right; border-bottom: 1px solid; padding-bottom: 2cqw; }
	[data-template='book'] .art { width: 14cqw; height: 14cqw; }
	[data-template='book'] .verses {
		writing-mode: vertical-rl;
		text-orientation: mixed;
		width: 100%;
		margin: auto 0;
		height: 78cqw;
		overflow: auto;
		text-align: start;
		letter-spacing: .1em;
		background: repeating-linear-gradient(90deg, transparent 0 13cqw, var(--wash) 13cqw calc(13cqw + 1px));
	}
	[data-template='book'].square .verses { height: 52cqw; }
	[data-template='book'] .verses:focus-visible { outline: 2px solid; outline-offset: 2px; }
	[data-template='book'] .line { padding-inline-start: 2cqw; }
	[data-template='book'] strong { color: #a83822; }
	[data-template='book'].dark strong { color: #ffa997; }
	[data-template='bamboo'] {
		background: repeating-linear-gradient(90deg, var(--wash), var(--paper) 5cqw, var(--rule) 5.4cqw, var(--wash) 5.6cqw);
		border-block: 3.5cqw double #9e7754;
	}
	[data-template='bamboo'] .art { width: 22cqw; height: 28cqw; border: .7cqw solid #9e7754; }
	[data-template='bamboo'] .verses { background: var(--paper); padding: 4cqw; border-inline: 1cqw double #9e7754; }
	[data-template='dunhuang'] { border: 2cqw double #a76430; box-shadow: inset 0 0 0 1.4cqw #306e69; padding: 7cqw; }
	[data-template='dunhuang'] .record { flex-direction: column; text-align: center; }
	[data-template='dunhuang'] .art { border-radius: 50% 50% 2cqw 2cqw; border: 1.3cqw solid #b87c39; box-shadow: 0 0 0 1cqw #326e66; }
	[data-template='dunhuang'] .verses { padding-block: 3cqw; border-block: 1cqw double #b87c39; }
</style>
