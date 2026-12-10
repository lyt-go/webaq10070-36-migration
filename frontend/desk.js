import { renderBulletin } from './bulletin.js';
import {
  BulletinStore,
  LEGACY_KEY,
  DOC_KEY,
  MIGRATION_STATE,
} from './bulletin-store.js';

const draft = document.querySelector('#draft');
const article = document.querySelector('#published');
const publishedMeta = document.querySelector('#published-meta');
const versionsList = document.querySelector('#versions');
const migrationStatus = document.querySelector('#migration-status');
const saveStatus = document.querySelector('#save-status');
const saveButton = document.querySelector('#save');
const saveDraftButton = document.querySelector('#save-draft');
const publishButton = document.querySelector('#publish');
const backLatestButton = document.querySelector('#back-latest');
const legacyBanner = document.querySelector('#legacy-banner');
const legacyMessage = document.querySelector('#legacy-message');
const adoptLegacyButton = document.querySelector('#adopt-legacy');
const dismissLegacyButton = document.querySelector('#dismiss-legacy');

const store = new BulletinStore();
let dirty = false;
let previewVersionId = null;
let activeLegacyEditId = null;
let saveStatusTimer = null;
let lastMigrationResult = null;

const KIND_LABELS = {
  'legacy-migration': '旧存稿迁移',
  'default-seed': '内置默认稿',
  'editor-publish': '编辑台发布',
};

function shortId(id) {
  return typeof id === 'string' ? id.replace(/^(mig|pub|leg)_/, '').slice(0, 10) : '';
}

function formatTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso || '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function showSaveStatus(message, tone = 'ok') {
  saveStatus.textContent = message;
  saveStatus.className = `status ${tone}`;
  saveStatus.hidden = false;
  if (saveStatusTimer) clearTimeout(saveStatusTimer);
  saveStatusTimer = setTimeout(() => {
    saveStatus.hidden = true;
  }, 6000);
}

function renderMigrationStatus(result) {
  const doc = store.doc;
  const summary = store.migrationSummary();
  const attempts = summary?.attempts ?? [];
  const committed = attempts.filter((a) => a.state === MIGRATION_STATE.COMMITTED);
  const interrupted = attempts.filter((a) => a.state === MIGRATION_STATE.INTERRUPTED);

  migrationStatus.dataset.phase = result?.phase ?? store.phase;
  migrationStatus.dataset.migrationState = summary?.state ?? '';
  migrationStatus.dataset.attemptCount = String(attempts.length);
  migrationStatus.dataset.committedAttemptCount = String(committed.length);
  migrationStatus.dataset.interruptedAttemptCount = String(interrupted.length);
  migrationStatus.dataset.publicVersionCount = String(summary?.publicVersionCount ?? doc?.versions.length ?? 0);
  migrationStatus.dataset.draftRevision = String(summary?.draftRevision ?? doc?.draft.revision ?? 1);

  if (result?.phase === 'recovered' && result.interruptedAttempt) {
    const old = result.interruptedAttempt;
    const done = result.migratedAttempt;
    migrationStatus.className = 'status migration';
    migrationStatus.textContent =
      `检测到首次格式转换在提交前中断（转换 ${shortId(old.id)}，来源校验 ${old.sourceHash}，未生效）。` +
      `已按旧窗口随后保存的更正重新转换，转换 ${shortId(done.id)} 已实际生效（来源校验 ${done.sourceHash}），` +
      `生成唯一公开版本 v1（校验 ${done && store.currentVersion()?.checksum}）。编辑框中的原稿即恢复后可继续处理的版本。`;
  } else if (result?.phase === 'migrated') {
    const m = doc.migration;
    const first = doc.versions[0];
    migrationStatus.className = 'status migration';
    migrationStatus.textContent =
      `旧浏览器存稿已迁移为新格式：转换 ${shortId(m.id)} 已实际生效（来源校验 ${m.sourceHash}），` +
      `历史公开版本 v1（${KIND_LABELS[first?.kind] || '旧存稿迁移'}，公开校验 ${first?.checksum}）；` +
      `编辑原稿已逐字载入编辑框（修订 r${doc.draft.revision}），其中的校对备注等编辑专用内容不会出现在公开区。`;
  } else {
    const current = store.currentVersion();
    migrationStatus.className = 'status migration';
    migrationStatus.textContent =
      `迁移后的简报已就绪：生效转换 ${shortId(summary?.migrationId)}（来源校验 ${summary?.sourceHash}），` +
      `当前公开版本 v${current?.seq ?? 1}（共 ${summary?.publicVersionCount ?? 1} 个历史公开版本），编辑稿修订 r${summary?.draftRevision ?? 1}。` +
      `重复刷新/打开不会重复迁移，也不会覆盖已产生的新稿。`;
  }
}

function renderPublished() {
  const doc = store.doc;
  if (!doc) return;
  const latest = store.currentVersion();
  const preview = previewVersionId ? doc.versions.find((v) => v.id === previewVersionId) : null;
  const version = preview || latest;
  if (!version) {
    article.replaceChildren();
    publishedMeta.textContent = '';
    backLatestButton.hidden = true;
    return;
  }
  // 再次经过公开清洗：即使快照来自其它写入路径，也保证备注不外露。
  renderBulletin(article, version.html);
  article.dataset.versionId = version.id;
  article.dataset.seq = String(version.seq);
  article.dataset.kind = version.kind;
  publishedMeta.textContent =
    `${preview ? '正在预览历史版本' : '当前公开版本'} v${version.seq} · ${KIND_LABELS[version.kind] || version.kind} · ` +
    `${formatTime(version.createdAt)} · 内容校验 ${version.checksum}${version.sourceHash ? ` · 原稿来源校验 ${version.sourceHash}` : ''}`;
  backLatestButton.hidden = !preview;
}

function renderVersions() {
  const doc = store.doc;
  versionsList.replaceChildren();
  if (!doc) return;
  const currentId = doc.currentVersionId;
  for (const version of [...doc.versions].sort((a, b) => b.seq - a.seq)) {
    const li = document.createElement('li');
    li.dataset.versionId = version.id;
    li.dataset.seq = String(version.seq);
    if (version.id === (previewVersionId || currentId)) li.classList.add('active');

    const title = document.createElement('span');
    title.className = 'version-title';
    title.textContent = `公开版本 v${version.seq}`;

    const meta = document.createElement('span');
    meta.className = 'version-meta';
    meta.textContent = `${KIND_LABELS[version.kind] || version.kind} · ${formatTime(version.createdAt)} · 校验 ${version.checksum}`;

    const previewText = document.createElement('span');
    previewText.className = 'version-preview';
    previewText.textContent = version.text || version.html.replace(/<[^>]*>/g, '');
    previewText.title = previewText.textContent;

    const view = document.createElement('button');
    view.type = 'button';
    view.className = 'small secondary';
    view.textContent = version.id === currentId ? '查看当前版' : '查看该版本';
    view.dataset.viewVersion = version.id;

    li.append(title, meta, previewText, view);
    versionsList.append(li);
  }
}

function renderLegacyBanner() {
  const edits = (store.doc?.legacyEdits || []).filter((e) => e.status === 'detected');
  if (edits.length === 0) {
    legacyBanner.hidden = true;
    activeLegacyEditId = null;
    return;
  }
  const edit = edits[edits.length - 1];
  activeLegacyEditId = edit.id;
  legacyMessage.innerHTML = '';
  const line = document.createElement('span');
  line.textContent =
    `检测到另一个仍打开的旧窗口在迁移后保存了一次更正（${formatTime(edit.detectedAt)}，旧键 ${LEGACY_KEY} 校验 ${edit.hash}，${edit.length} 字）。` +
    `格式转换已生效的结果不受影响；这份更正已作为可核对的旧存稿记录保留，可载入编辑框继续处理。`;
  legacyMessage.append(line);
  legacyBanner.hidden = false;
}

function renderAll(result = lastMigrationResult) {
  if (!dirty && document.activeElement !== draft) {
    draft.value = store.doc.draft.content;
  }
  renderMigrationStatus(result);
  renderPublished();
  renderVersions();
  renderLegacyBanner();
}

function commitEditor({ publish }) {
  const content = draft.value;
  if (publish) {
    const draftRevision = store.saveDraft(content, { publish: true });
    const version = store.currentVersion();
    previewVersionId = null;
    dirty = false;
    renderAll();
    showSaveStatus(
      `已保存编辑稿 r${draftRevision.revision} 并发布公开版本 v${version.seq}（校验 ${version.checksum}）。校对说明等编辑专用备注仅保留在原稿中。`,
    );
  } else {
    const saved = store.saveDraft(content, { publish: false });
    dirty = false;
    renderAll();
    showSaveStatus(`编辑稿已保存为修订 r${saved.revision}；公开区仍显示当前公开版本 v${store.currentVersion()?.seq ?? 1}，未新增公开版本。`);
  }
}

saveButton.addEventListener('click', () => commitEditor({ publish: true }));
publishButton.addEventListener('click', () => commitEditor({ publish: true }));
saveDraftButton.addEventListener('click', () => commitEditor({ publish: false }));

draft.addEventListener('input', () => {
  dirty = true;
});

backLatestButton.addEventListener('click', () => {
  previewVersionId = null;
  renderPublished();
  renderVersions();
});

versionsList.addEventListener('click', (event) => {
  const button = event.target.closest('button[data-view-version]');
  if (!button) return;
  previewVersionId = button.dataset.viewVersion;
  renderPublished();
  renderVersions();
});

adoptLegacyButton.addEventListener('click', () => {
  if (!activeLegacyEditId) return;
  const saved = store.adoptLegacyCorrection(activeLegacyEditId);
  if (saved) {
    draft.value = saved.content;
    dirty = false;
    renderAll();
    showSaveStatus('已把旧窗口的更正载入编辑稿（修订 r' + saved.revision + '）；确认后点击“保存简报”即可发布为新公开版本。', 'warn');
  }
});

dismissLegacyButton.addEventListener('click', () => {
  if (!activeLegacyEditId) return;
  store.dismissLegacyCorrection(activeLegacyEditId);
  renderLegacyBanner();
  showSaveStatus('已保留该旧窗口更正的核对记录，但未载入编辑稿。', 'ok');
});

// 跨窗口同步：旧窗口写旧键、其它新窗口写文档键时，本页能区分外部变更。
window.addEventListener('storage', (event) => {
  store.handleStorageEvent(event);
  if (event.key === DOC_KEY || event.key === LEGACY_KEY || event.key?.startsWith('field-bulletin')) {
    renderAll();
  }
});

// 重新可见 / 从 bfcache 恢复时，再拉一次最新存储，覆盖“刷新并重新打开”的场景。
function syncOnVisible() {
  if (document.visibilityState === 'visible') {
    store.reloadFromStorage();
    if (!dirty) draft.value = store.doc.draft.content;
    renderAll();
  }
}
document.addEventListener('visibilitychange', syncOnVisible);
window.addEventListener('pageshow', syncOnVisible);

// 启动：执行（幂等的）迁移 / 中断恢复，然后渲染。
lastMigrationResult = store.ensureMigrated();
renderAll(lastMigrationResult);

// 暴露只读核对入口，便于自动化核对与排障（不影响页面行为）。
window.fieldBulletin = {
  store,
  keys: { LEGACY_KEY, DOC_KEY },
  getDoc: () => store.doc,
  migrationSummary: () => store.migrationSummary(),
  resetForVerification: () => {
    Object.keys(localStorage)
      .filter((k) => k.startsWith('field-bulletin'))
      .forEach((k) => localStorage.removeItem(k));
  },
};
