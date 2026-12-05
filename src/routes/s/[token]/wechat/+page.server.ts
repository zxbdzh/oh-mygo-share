import type { PageServerLoad } from './$types';
import { wechatCard } from '../../../../lib/server/wechat-card';

export const load: PageServerLoad = async ({ params, url, fetch }) => {
	const response = await fetch(`/api/public/${params.token}`);
	if (!response.ok) {
		// 过期、撤销或不存在时统一交给页面显示不可用，不在这里生成卡片。
		return { error: true, status: response.status };
	}
	const share = await response.json();
	// 打开微信页不等于开始收听，不调用 open 接口，也不延长分享有效期。
	const card = wechatCard({
		title: share.title,
		artists: share.artists,
		sourceUrl: share.sourceUrl,
		onlineUrl: new URL(`/s/${params.token}`, url.origin).toString(),
		coverUrl: share.coverUrl,
		origin: url.origin,
		target: url.searchParams.get('target')
	});
	return { share, card };
};
