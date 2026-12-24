import { supportsCardVariant, type ShareCardLayout, type ShareMetadata } from './types';

type CardLine = {
	index: number;
	text: string;
	translation?: string;
	highlight: boolean;
	gap: boolean;
};

function breakLine(source: string, positions: number[]): string | null {
	const text = source.replace(/[\r\n\u2028\u2029]/g, '');
	// 协议按码点而非 UTF-16 下标计数，字素边界由发布端校验，支持分词的浏览器再核一次。
	const points = [...text];
	const boundaries = new Set<number>();
	if (typeof Intl.Segmenter === 'function') {
		let end = 0;
		for (const { segment } of new Intl.Segmenter('und').segment(text)) {
			end += [...segment].length;
			boundaries.add(end);
		}
	}
	let previous = 0;
	for (const at of positions) {
		if (!Number.isInteger(at) || at <= previous || at >= points.length || (boundaries.size && !boundaries.has(at))) return null;
		points[at] = '\n' + points[at];
		previous = at;
	}
	return points.join('');
}

export function lyricCard(share: ShareMetadata): { layout: ShareCardLayout; lines: CardLine[] } | null {
	const { cardLayout: layout, lyrics, template } = share;
	if (!layout || layout.version !== 1 || !supportsCardVariant(template, layout.variant) ||
		!['', 'light', 'dark', 'monochrome'].includes(layout.palette) || !['', 'serif'].includes(layout.font) ||
		!['', 'left'].includes(layout.alignment) || !['', 'small', 'large'].includes(layout.textSize) ||
		typeof layout.showTranslation !== 'boolean') return null;

	// 片段已经由服务端重编号。按公开数组原位匹配，不能用选中后的下标或同文副歌查找。
	const selected = (index: number) => Number.isInteger(index) && lyrics[index]?.selected === true;
	if (layout.highlight !== undefined && !selected(layout.highlight)) return null;
	const broken = new Map<number, string>();
	if (layout.breaks !== undefined) {
		if (!Array.isArray(layout.breaks)) return null;
		for (const entry of layout.breaks) {
			if (!entry || !selected(entry.line) || broken.has(entry.line) || !Array.isArray(entry.positions)) return null;
			const text = breakLine(lyrics[entry.line].text, entry.positions);
			if (text === null) return null;
			broken.set(entry.line, text);
		}
	}

	const lines: CardLine[] = [];
	let gap = false;
	lyrics.forEach((line, index) => {
		if (!line.text.trim()) return;
		if (!selected(index)) {
			gap = lines.length > 0;
			return;
		}
		lines.push({
			index, gap, highlight: layout.highlight === index,
			text: broken.get(index) ?? line.text,
			translation: layout.showTranslation ? line.translation : undefined
		});
		gap = false;
	});
	return { layout, lines };
}
