// See https://svelte.dev/docs/kit/types#app.d.ts
// for information about these interfaces
declare global {
	namespace App {
		// interface Error {}
		// interface Locals {}
		// interface PageData {}
		// interface PageState {}
		// interface Platform {}
	}

	interface Window {
		// 微信 PC OpenSDK 由 https://res.wx.qq.com/connect/zh_CN/htmledition/js/wxopensdk.js 注入。
		wxopensdk?: {
			ready?: boolean;
			onReady?: (() => void) | null;
			shareLink: (options: {
				appid: string;
				txt: string;
				desc?: string;
				thumburl: string;
				url?: string;
				scene?: 'chat' | 'timeline';
				ticket: string;
				timeout?: number;
			}) => Promise<{ errcode?: number; errmsg?: string }>;
		};
	}
}

export {};
