import { buildPublicFragment } from './bulletin-sanitize.js';

// 公开渲染入口：把存稿 HTML 清洗后挂到公开阅读容器。
// 保留旧签名 renderBulletin(article, text)，历史调用方与测试仍可直接使用。
export function renderBulletin(article, text) {
  article.replaceChildren(buildPublicFragment(text, article.ownerDocument || document));
}
