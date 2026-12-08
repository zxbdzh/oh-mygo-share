import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params, fetch, url }) => {
    const res = await fetch(`/api/public/${params.token}`);
    if (!res.ok) {
        // 返回错误以便页面显示过期/不可用
        return { error: true, status: res.status };
    }
    const data = await res.json();
    // 社交平台抓取器不解析相对路径，og:url / og:image 必须是绝对地址。
    // PUBLIC_ORIGIN 是部署时的权威地址（反代后 Host 头不可靠）；$env/dynamic/private 会过滤
    // public_ 前缀的变量，所以直接用 process.env。开发环境未配置时退回请求来源。
    const origin = new URL(process.env.PUBLIC_ORIGIN ?? url.origin).origin;
    return {
        share: {
            ...data,
            pageUrl: `${origin}/s/${params.token}`,
            ...(data.coverUrl ? { coverUrl: `${origin}${data.coverUrl}` } : {})
        }
    };
};
