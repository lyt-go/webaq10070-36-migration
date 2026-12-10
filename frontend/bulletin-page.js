import { renderBulletin } from './bulletin.js';
import { BulletinStore } from './bulletin-store.js';

const article = document.querySelector('#public-bulletin');
const meta = document.querySelector('#public-meta');
const notice = document.querySelector('#public-notice');

const store = new BulletinStore();

function formatTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso || '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function render() {
  const version = store.currentVersion();
  if (!version) {
    article.replaceChildren();
    meta.textContent = '';
    notice.textContent = '暂无已发布的现场简报。';
    return;
  }
  // 公开页只渲染版本快照，并再次清洗，确保编辑备注绝不外露。
  renderBulletin(article, version.html);
  article.dataset.versionId = version.id;
  article.dataset.seq = String(version.seq);
  meta.textContent =
    `公开版本 v${version.seq} · 发布时间 ${formatTime(version.createdAt)} · 内容校验 ${version.checksum}`;
  const total = store.doc.versions.length;
  notice.textContent =
    total > 1
      ? `本页展示最新公开版本 v${version.seq}；本地共留存 ${total} 个可核对的历史公开版本。`
      : '本页展示唯一的公开版本，可凭版本号与内容校验核对。';
}

// 公开入口同样执行幂等迁移：直接打开本页也能完成旧存稿转换，且不会重复生成结果。
const result = store.ensureMigrated();
render();

window.addEventListener('storage', (event) => {
  if (event.key && (event.key === 'field-bulletin:document' || event.key?.startsWith('field-bulletin'))) {
    store.handleStorageEvent(event);
    render();
  }
});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    store.reloadFromStorage();
    render();
  }
});
window.addEventListener('pageshow', () => {
  store.reloadFromStorage();
  render();
});

window.fieldBulletinPublic = { store, render };
