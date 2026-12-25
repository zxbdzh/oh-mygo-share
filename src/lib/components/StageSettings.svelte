<script lang="ts">
	import { SHARED_STAGE_STYLES } from '../shared-stage-styles';
	import { stageIntensities, stageLanguages, type StageIntensity, type StageLanguage } from '../stage';

	type Props = {
		style: string;
		intensity: StageIntensity;
		language: StageLanguage;
		sparks: boolean;
		hotComments: boolean;
		open: boolean;
		sparksAvailable: boolean;
		hasHotComments: boolean;
	};
	let {
		style = $bindable(), intensity = $bindable(), language = $bindable(),
		sparks = $bindable(), hotComments = $bindable(), open = $bindable(),
		sparksAvailable, hasHotComments
	}: Props = $props();

	// 名称取自 Folia 的中英文语言包。同步清单新增样式时，类型检查会提醒补齐名称和预览。
	const names = {
		'': ['流光', 'Luminous'], partita: ['云阶', 'Partita'], cadenza: ['心象', 'Mindscape'],
		fume: ['浮名', 'Fume'], still: ['静止', 'Still'], cappella: ['群唱', 'Cappella'],
		claddagh: ['回环', 'Claddagh'], pendolo: ['时计', 'Pendolo'], monet: ['莫奈', 'Monet'],
		diorama: ['镜台', 'Diorama'], sonnet: ['商籁', 'Sonnet'], tempera: ['凝彩', 'Tempera'],
		lumiere: ['绘光', 'Lumiere'], hanabi: ['花火', 'Hanabi'], nebbia: ['雾笺', 'Nebbia'],
		metaphor: ['隐喻', 'Metaphor'], machi: ['町景', 'Machi'], tilt: ['倾斜', 'Tilt']
	} as const satisfies Record<(typeof SHARED_STAGE_STYLES)[number], readonly [string, string]>;

	const selected = $derived(SHARED_STAGE_STYLES.find((id) => id === style) ?? '');
	let dialog: HTMLDialogElement;
	$effect(() => {
		if (open && !dialog.open) dialog.showModal();
		else if (!open && dialog.open) dialog.close();
	});
</script>

<button type="button" class="trigger" title="舞台设置" aria-label="舞台设置" aria-haspopup="dialog" aria-expanded={open} onclick={() => { open = true; }}>
	<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true">
		<path d="M3 7h6m5 0h7M3 17h10m5 0h3" /><circle cx="11.5" cy="7" r="2.5" /><circle cx="15.5" cy="17" r="2.5" />
	</svg>
	<span class="label">舞台设置</span><span class="current">{names[selected][0]}</span>
</button>

<dialog bind:this={dialog} aria-label="舞台设置" closedby="any" onclose={() => { if (!dialog.open) open = false; }}
	onpointerup={(event) => { if (!('closedBy' in HTMLDialogElement.prototype) && event.target === dialog) dialog.close(); }}>
	{#if open}
		<div class="panel">
			<div class="panel-head">
				<h2>舞台设置</h2>
				<button type="button" class="done" onclick={() => dialog.close()}>完成</button>
			</div>
			<div class="panel-body">
				<div class="preferences">
					<label>歌词语言
						<select aria-label="律动语言" bind:value={language}>
							{#each stageLanguages as option}<option value={option.value}>{option.label}</option>{/each}
						</select>
					</label>
					<label>动效强度
						<select aria-label="动效强度" bind:value={intensity}>
							{#each stageIntensities as option}<option value={option.value}>{option.label}</option>{/each}
						</select>
					</label>
				</div>
				{#if hasHotComments || sparksAvailable}
					<div class="switches">
						{#if hasHotComments}
							<button type="button" class="toggle" aria-pressed={hotComments} onclick={() => { hotComments = !hotComments; }}>间奏热评<span></span></button>
						{/if}
						{#if sparksAvailable}
							<button type="button" class="toggle" aria-pressed={sparks} onclick={() => { sparks = !sparks; }}>火花<span></span></button>
						{/if}
					</div>
				{/if}
				<fieldset>
					<legend>歌词样式</legend>
					<div class="gallery">
						{#each SHARED_STAGE_STYLES as id (id)}
							<label class="choice" class:chosen={style === id}>
								<input type="radio" name="stage-style" bind:group={style} value={id} aria-label={names[id].join(' · ')} />
								<span class="preview">
									<img src={id === 'tilt' ? '/stage-previews/tilt.svg' : `/stage-previews/${id || 'classic'}.jpg`} width="240" height="135" loading="lazy" decoding="async" alt="" />
									{#if style === id}<span class="check" aria-hidden="true">✓</span>{/if}
								</span>
								<span class="caption"><b>{names[id][0]}</b><small lang="en">{names[id][1]}</small></span>
							</label>
						{/each}
					</div>
				</fieldset>
			</div>
		</div>
	{/if}
</dialog>

<style>
	button, select { font: inherit; cursor: pointer; }
	button { color: inherit; }
	.trigger, .done { display: inline-flex; min-height: 44px; align-items: center; justify-content: center; border: 0; background: transparent; font-size: 13px; font-weight: 600; }
	.trigger { gap: 8px; padding: 0 12px; border-radius: 999px; color: #f4f5f6; }
	.trigger:hover, .done:hover { background: rgb(255 255 255 / 10%); }
	.current { margin-inline-start: 2px; color: #b6bcc4; font-size: 12px; font-weight: 400; }
	button:focus-visible, select:focus-visible, .choice:has(input:focus-visible) { outline: 2px solid white; outline-offset: 2px; }

	dialog {
		box-sizing: border-box; width: min(520px, calc(100% - 32px)); max-width: none; max-height: min(82dvh, 730px);
		margin: auto; padding: 0; overflow: hidden; border: 1px solid #38424b; border-radius: 18px;
		background: #171d22; color: #f2f4f6; color-scheme: dark; box-shadow: 0 16px 64px #0006;
		font: inherit;
	}
	dialog::backdrop { background: rgb(4 7 10 / 45%); }
	.panel { display: flex; flex-direction: column; max-height: inherit; }
	.panel-head { display: flex; flex-shrink: 0; align-items: center; justify-content: space-between; padding: 9px 12px 3px 20px; }
	h2 { margin: 0; font-size: 19px; line-height: 1.35; }
	.done { padding: 0 12px; border-radius: 8px; color: #d5e8f5; }
	.panel-body { min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 5px 20px 20px; scrollbar-width: thin; }
	.preferences, .switches { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
	.preferences label, .toggle { display: flex; align-items: center; justify-content: space-between; gap: 6px; min-height: 44px; color: #e0e4e7; font-size: 13px; }
	select { min-height: 40px; min-width: 0; padding: 0 4px; border: 0; border-radius: 5px; background: #171d22; color: #b9c6ce; }
	.toggle { padding: 0; border: 0; background: transparent; }
	.toggle span { width: 30px; border-radius: 11px; padding: 3px; background: #465059; box-sizing: border-box; }
	.toggle span::after { content: ''; display: block; width: 12px; height: 12px; border-radius: 50%; background: white; }
	.toggle[aria-pressed='true'] span { background: #bcd7e8; }
	.toggle[aria-pressed='true'] span::after { margin-left: auto; background: #1e303d; }
	fieldset { min-width: 0; margin: 10px 0 0; padding: 0; border: 0; }
	legend { margin: 0 0 10px; padding: 0; font-size: 14px; font-weight: 650; }
	.gallery { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px 10px; }
	.choice { position: relative; display: block; min-width: 0; cursor: pointer; border-radius: 8px; }
	.choice input { position: absolute; width: 1px; height: 1px; opacity: 0; }
	.preview { position: relative; display: block; aspect-ratio: 16 / 9; overflow: hidden; border-radius: 7px; background: #232c32; }
	.preview img { display: block; width: 100%; height: 100%; }
	.preview::after { content: ''; position: absolute; inset: 0; border: 1px solid rgb(255 255 255 / 14%); border-radius: inherit; }
	.chosen .preview::after { border: 2px solid #cce6f4; }
	.check { position: absolute; top: 5px; right: 5px; display: grid; width: 18px; height: 18px; place-items: center; border-radius: 50%; background: #cce6f4; color: #18303f; font: 700 12px/1 sans-serif; }
	.caption { display: flex; align-items: baseline; flex-wrap: wrap; gap: 0 6px; padding: 4px 2px 1px; }
	.caption b { font-size: 13px; font-weight: 600; }
	.caption small { color: #afbbc4; font-size: 11px; }
	@media (max-width: 600px) {
		.trigger { width: 44px; padding: 0; }
		.label, .current { display: none; }
		.preferences { grid-template-columns: 1fr; gap: 0; }
		select { min-height: 44px; }
		dialog { width: 100%; max-height: 82dvh; margin: auto 0 0; border-radius: 16px 16px 0 0; border-bottom: 0; }
		.panel-body { padding-bottom: max(20px, env(safe-area-inset-bottom)); }
		.gallery { grid-template-columns: repeat(2, minmax(0, 1fr)); }
	}
</style>
