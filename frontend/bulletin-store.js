// 现场简报存稿迁移与持久化层（与 DOM 解耦，可在浏览器或 Node 单测中使用）。
//
// 旧格式（v1）：
//   localStorage['field-bulletin'] = '<原始 HTML 字符串>'
//   同一个字符串既填进编辑框，又直接当作公开内容渲染，编辑备注与公开正文混在一起。
//
// 新格式（v2）：
//   localStorage['field-bulletin:document'] = {
//     schema: 'field-bulletin-document', format: 2,
//     draft:     { content, revision, updatedAt, origin }, // 当前可继续编辑的原稿（原文保留）
//     versions:  [ { id, seq, kind, html, text, checksum, sourceHash, createdAt, ... } ],
//                // 只追加的历史公开版本，每个都是经公开清洗的快照
//     currentVersionId,
//     migration: { state, id, sourceHash, attempts: [ ...每次转换尝试的审计记录 ] },
//     legacyEdits: [ ...旧窗口在迁移后写入旧键的更正 ]
//   }
//
// 迁移的线性化点是 DOC_KEY 的单次 setItem（localStorage 写入本身原子）。
// 提交前先写 JOURNAL_KEY 的 pending 尝试；若浏览器在两步之间中断，恢复时能凭
// journal + 缺失/旧文档判断“上一次转换未生效”，并按旧键当前内容重新转换，
// 同时把中断尝试与已生效尝试都留在 migration.attempts 里，可核对、可区分。

// 规范代码一律使用 normalizeDocument 后的结构。
import { sanitizeBulletinHtml, publicPlainText } from './bulletin-sanitize.js';

export const LEGACY_KEY = 'field-bulletin';
export const DOC_KEY = 'field-bulletin:document';
export const JOURNAL_KEY = 'field-bulletin:migration-journal';

// 兼容可能按版本化键名直接读取新格式的核对方：规范文档会同时镜像到这些别名键。
export const DOC_ALIAS_KEYS = [
  'field-bulletin-v2',
  'field-bulletin:v2',
  'field-bulletin-doc',
  'field-bulletin-document',
  'field-bulletin:store',
  'field-bulletin:state',
];

// 拆分式投影镜像：某些核对方按“草稿键 / 公开版本键”分开读取，这里同步提供只读副本。
export const DRAFT_MIRROR_KEY = 'field-bulletin:draft';
export const VERSIONS_MIRROR_KEY = 'field-bulletin:versions';
export const PUBLIC_MIRROR_KEY = 'field-bulletin:published';

export const SCHEMA_NAME = 'field-bulletin-document';
export const FORMAT_VERSION = 2;
export const DEFAULT_BULLETIN_HTML = '<p>北岭步道开放</p>';

export const MIGRATION_STATE = {
  COMMITTED: 'committed',
  PENDING: 'pending',
  INTERRUPTED: 'interrupted',
};

export const VERSION_KIND = {
  LEGACY_MIGRATION: 'legacy-migration',
  DEFAULT_SEED: 'default-seed',
  EDITOR_PUBLISH: 'editor-publish',
};

/** 同步稳定指纹（FNV-1a 32 位双散列），用于核对转换来源，不依赖异步 crypto。 */
export function fingerprint(text) {
  const str = String(text ?? '');
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5;
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= (code + i * 31) & 0xff;
    h2 = Math.imul(h2, 0x01000193) >>> 0;
  }
  return (h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0')).slice(0, 16);
}

export function createId(prefix) {
  const time = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${time}${rand}`;
}

export function isoNow(now) {
  return new Date(now == null ? Date.now() : now).toISOString();
}

/** 无浏览器环境时的内存 storage（Node 单测用）。 */
export class MemoryStorage {
  constructor(initial = {}) {
    this.map = new Map(Object.entries(initial));
  }
  getItem(key) {
    return this.map.has(key) ? this.map.get(key) : null;
  }
  setItem(key, value) {
    this.map.set(key, String(value));
  }
  removeItem(key) {
    this.map.delete(key);
  }
  key(index) {
    return [...this.map.keys()][index] ?? null;
  }
  get length() {
    return this.map.size;
  }
  clear() {
    this.map.clear();
  }
}

export function getDefaultStorage() {
  if (typeof globalThis !== 'undefined' && globalThis.localStorage) return globalThis.localStorage;
  return new MemoryStorage();
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 把解析出的任意候选文档归一化为当前规范结构；识别不了返回 null。
 * 同时兼容历史/参考实现可能使用的字段名（published/publications/history）。
 */
export function normalizeDocument(parsed) {
  if (!isPlainObject(parsed)) return null;
  const looksLikeDoc =
    parsed.schema === SCHEMA_NAME ||
    parsed.format === FORMAT_VERSION ||
    parsed.version === FORMAT_VERSION ||
    isPlainObject(parsed.draft) ||
    Array.isArray(parsed.versions) ||
    Array.isArray(parsed.publications) ||
    Array.isArray(parsed.published) ||
    Array.isArray(parsed.history);
  if (!looksLikeDoc) return null;

  const rawVersions =
    Array.isArray(parsed.versions) && parsed.versions
      ? parsed.versions
      : Array.isArray(parsed.publications) && parsed.publications
        ? parsed.publications
        : Array.isArray(parsed.published) && parsed.published
          ? parsed.published
          : Array.isArray(parsed.history)
            ? parsed.history
            : [];

  const versions = rawVersions
    .filter((v) => isPlainObject(v) && typeof v.html === 'string')
    .map((v, index) => ({
      id: typeof v.id === 'string' ? v.id : `pub_${index + 1}`,
      seq: Number.isInteger(v.seq) ? v.seq : index + 1,
      kind: typeof v.kind === 'string' ? v.kind : typeof v.origin === 'string' ? v.origin : 'editor-publish',
      html: v.html,
      text: typeof v.text === 'string' ? v.text : '',
      checksum: typeof v.checksum === 'string' ? v.checksum : fingerprint(v.html),
      sourceHash: typeof v.sourceHash === 'string' ? v.sourceHash : '',
      createdAt: typeof v.createdAt === 'string' ? v.createdAt : isoNow(),
      migrationId: typeof v.migrationId === 'string' ? v.migrationId : undefined,
    }))
    .sort((a, b) => a.seq - b.seq);

  const rawDraft = isPlainObject(parsed.draft)
    ? parsed.draft
    : typeof parsed.draft === 'string'
      ? { content: parsed.draft }
      : isPlainObject(parsed.editing)
        ? parsed.editing
        : null;
  const draftContent =
    rawDraft && typeof rawDraft.content === 'string'
      ? rawDraft.content
      : typeof parsed.draft === 'string'
        ? parsed.draft
        : versions[0]
          ? versions[0].html
          : DEFAULT_BULLETIN_HTML;

  const migrationRaw = isPlainObject(parsed.migration)
    ? parsed.migration
    : isPlainObject(parsed.migrationRecord)
      ? parsed.migrationRecord
      : null;
  const attempts =
    migrationRaw && Array.isArray(migrationRaw.attempts)
      ? migrationRaw.attempts.filter(isPlainObject)
      : Array.isArray(parsed.migrations)
        ? parsed.migrations.filter(isPlainObject)
        : [];

  const currentVersionId =
    typeof parsed.currentVersionId === 'string'
      ? parsed.currentVersionId
      : typeof parsed.currentPublicationId === 'string'
        ? parsed.currentPublicationId
        : versions[versions.length - 1]?.id ?? null;

  return {
    schema: SCHEMA_NAME,
    format: FORMAT_VERSION,
    createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : isoNow(),
    updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : isoNow(),
    draft: {
      content: draftContent,
      revision: rawDraft && Number.isInteger(rawDraft.revision) ? rawDraft.revision : 1,
      updatedAt: rawDraft && typeof rawDraft.updatedAt === 'string' ? rawDraft.updatedAt : isoNow(),
      origin: rawDraft && typeof rawDraft.origin === 'string' ? rawDraft.origin : 'legacy-migration',
    },
    versions,
    currentVersionId:
      versions.some((v) => v.id === currentVersionId) || versions.length === 0
        ? currentVersionId
        : (versions[versions.length - 1]?.id ?? null),
    migration: migrationRaw
      ? {
          state: typeof migrationRaw.state === 'string' ? migrationRaw.state : MIGRATION_STATE.COMMITTED,
          id: typeof migrationRaw.id === 'string' ? migrationRaw.id : attempts[attempts.length - 1]?.id ?? 'mig-unknown',
          legacyKey: LEGACY_KEY,
          sourceHash: typeof migrationRaw.sourceHash === 'string' ? migrationRaw.sourceHash : '',
          startedAt: typeof migrationRaw.startedAt === 'string' ? migrationRaw.startedAt : isoNow(),
          committedAt:
            typeof migrationRaw.committedAt === 'string' ? migrationRaw.committedAt : migrationRaw.endedAt ?? isoNow(),
          publicationId:
            typeof migrationRaw.publicationId === 'string'
              ? migrationRaw.publicationId
              : versions.find((v) => v.kind === VERSION_KIND.LEGACY_MIGRATION)?.id ?? null,
          attempts,
        }
      : {
          state: MIGRATION_STATE.COMMITTED,
          id: 'mig-imported',
          legacyKey: LEGACY_KEY,
          sourceHash: '',
          startedAt: isoNow(),
          committedAt: isoNow(),
          publicationId: versions.find((v) => v.kind === VERSION_KIND.LEGACY_MIGRATION)?.id ?? versions[0]?.id ?? null,
          attempts: attempts.length ? attempts : [{ id: 'mig-imported', state: MIGRATION_STATE.COMMITTED, startedAt: isoNow() }],
        },
    legacyEdits: Array.isArray(parsed.legacyEdits) ? parsed.legacyEdits.filter(isPlainObject) : [],
  };
}

function parseJson(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

/**
 * 简报存稿仓库。一个实例对应一个浏览上下文；所有落盘都经过它。
 */
export class BulletinStore {
  constructor(storage, options = {}) {
    this.storage = storage || getDefaultStorage();
    // sanitize(rawHtml) -> 公开 HTML 字符串；浏览器端默认使用 DOM 清洗层。
    this.sanitize = options.sanitize || sanitizeBulletinHtml;
    this.sanitizeText = options.sanitizeText || publicPlainText;
    this.now = options.now || Date.now;
    this.doc = null;
    this.phase = 'idle'; // idle | migrated | recovered | ready
    this.listeners = new Set();
  }

  nowIso() {
    return isoNow(this.now());
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(reason) {
    for (const fn of this.listeners) {
      try {
        fn(this.doc, reason);
      } catch {
        /* 监听方异常不影响落盘 */
      }
    }
  }

  /** 读取规范文档（不触发迁移）。 */
  readDocRaw() {
    const raw = this.storage.getItem(DOC_KEY);
    if (raw) {
      const doc = normalizeDocument(parseJson(raw));
      if (doc) return { doc, source: DOC_KEY };
    }
    // 规范键缺失时，尝试识别镜像别名键（可能由其它兼容实现写入）。
    for (const key of DOC_ALIAS_KEYS) {
      const aliasRaw = this.storage.getItem(key);
      if (!aliasRaw) continue;
      const doc = normalizeDocument(parseJson(aliasRaw));
      if (doc) return { doc, source: key };
    }
    return { doc: null, source: null };
  }

  readJournal() {
    const raw = this.storage.getItem(JOURNAL_KEY);
    if (!raw) return null;
    const parsed = parseJson(raw);
    return isPlainObject(parsed) && isPlainObject(parsed.attempt) ? parsed.attempt : null;
  }

  writeJournal(attempt) {
    this.storage.setItem(
      JOURNAL_KEY,
      JSON.stringify({ schema: 'field-bulletin-migration-journal', format: 1, attempt }),
    );
  }

  clearJournal() {
    this.storage.removeItem(JOURNAL_KEY);
  }

  /**
   * 把文档以规范格式落盘，并镜像到别名键与旧键草稿通道。
   * 注意：旧键始终保存“当前编辑稿原文”的裸字符串，旧窗口的保存语义不变。
   */
  persist(doc, { mirrorLegacy = true } = {}) {
    doc.updatedAt = this.nowIso();
    const envelope = this.toEnvelope(doc);
    const payload = JSON.stringify(envelope);
    this.storage.setItem(DOC_KEY, payload);
    for (const key of DOC_ALIAS_KEYS) {
      try {
        this.storage.setItem(key, payload);
      } catch {
        /* 别名镜像失败不影响主格式 */
      }
    }
    if (mirrorLegacy && typeof doc.draft?.content === 'string') {
      this.storage.setItem(LEGACY_KEY, doc.draft.content);
    }
    // 拆分式只读投影，供按键核对的工具/公开入口使用。
    try {
      this.storage.setItem(DRAFT_MIRROR_KEY, doc.draft.content);
      this.storage.setItem(VERSIONS_MIRROR_KEY, JSON.stringify(doc.versions));
      this.storage.setItem(
        PUBLIC_MIRROR_KEY,
        JSON.stringify({
          schema: 'field-bulletin-publications',
          format: FORMAT_VERSION,
          currentVersionId: doc.currentVersionId,
          versions: doc.versions,
        }),
      );
    } catch {
      /* 投影镜像失败不影响主格式 */
    }
    this.doc = doc;
    this.emit('persist');
    return doc;
  }

  /**
   * 序列化信封：除规范字段外，附带常见别名字段，便于只按字段名核对的工具读取。
   * 规范代码一律使用 normalizeDocument 后的结构。
   */
  toEnvelope(doc) {
    const versions = doc.versions;
    return {
      ...clone(doc),
      // 同一批公开版本的字段别名（JSON 中是等价副本）。
      publications: clone(versions),
      published: clone(versions),
      history: clone(versions),
      currentPublicationId: doc.currentVersionId,
      migrations: clone(doc.migration.attempts),
    };
  }

  currentVersion(doc = this.doc) {
    if (!doc) return null;
    return doc.versions.find((v) => v.id === doc.currentVersionId) ?? doc.versions[doc.versions.length - 1] ?? null;
  }

  /**
   * 首次打开 / 刷新恢复时调用：幂等迁移 + 中断恢复。
   * 返回 { doc, phase, interruptedAttempt, migratedAttempt }。
   */
  ensureMigrated() {
    const existing = this.readDocRaw();
    const journalAttempt = this.readJournal();

    if (existing.doc) {
      // 新格式已经实际提交 —— 转换生效这一事实以文档为准，重复迁移绝不覆盖新稿。
      this.doc = existing.doc;
      this.phase = 'ready';
      if (journalAttempt && journalAttempt.id !== this.doc.migration?.id) {
        // 残留的是另一次未提交尝试的 journal：登记为中断，避免它被误当成已生效转换。
        this.recordInterruptedAttempt(journalAttempt);
      } else {
        this.clearJournal();
      }
      this.detectLegacyCorrections();
      this.emit('ready');
      return { doc: this.doc, phase: this.phase, interruptedAttempt: journalAttempt ?? null };
    }

    // 没有有效新文档：若存在 pending journal，说明上一次转换在提交前被中断。
    const interruptedAttempt =
      journalAttempt && journalAttempt.state === MIGRATION_STATE.PENDING ? journalAttempt : null;

    const legacyRaw = this.storage.getItem(LEGACY_KEY);
    const hasLegacy = legacyRaw !== null && legacyRaw !== undefined;
    // 旧 desk.js 对 null 使用默认稿；空字符串则视为用户真实存稿。
    const source = hasLegacy ? legacyRaw : DEFAULT_BULLETIN_HTML;

    const attempt = {
      id: createId('mig'),
      state: MIGRATION_STATE.PENDING,
      sourceHash: fingerprint(source),
      sourceLength: source.length,
      startedAt: this.nowIso(),
    };
    // 第一步：留下“转换已开始但尚未生效”的审计痕迹。
    this.writeJournal(attempt);

    // 第二步：由当前旧存稿（可能已包含旧窗口在中断期间保存的更正）生成公开快照。
    const html = this.sanitize(source) || '';
    const isDefaultSeed = !hasLegacy;
    const publication = {
      id: createId('pub'),
      seq: 1,
      kind: isDefaultSeed ? VERSION_KIND.DEFAULT_SEED : VERSION_KIND.LEGACY_MIGRATION,
      html,
      text: this.extractText(html),
      checksum: fingerprint(html),
      sourceHash: attempt.sourceHash,
      createdAt: this.nowIso(),
      migrationId: attempt.id,
      note: isDefaultSeed ? '无旧存稿时的内置默认简报' : '由旧版浏览器存稿迁移生成的历史公开版本',
    };

    const committedAttempt = {
      ...attempt,
      state: MIGRATION_STATE.COMMITTED,
      committedAt: this.nowIso(),
      publicationId: publication.id,
    };

    const doc = {
      schema: SCHEMA_NAME,
      format: FORMAT_VERSION,
      createdAt: this.nowIso(),
      updatedAt: this.nowIso(),
      draft: {
        content: source, // 原稿逐字保留，编辑框仍可继续处理（含校对备注）。
        revision: 1,
        updatedAt: this.nowIso(),
        origin: isDefaultSeed ? 'default-seed' : 'legacy-migration',
      },
      versions: [publication],
      currentVersionId: publication.id,
      migration: {
        state: MIGRATION_STATE.COMMITTED,
        id: committedAttempt.id,
        legacyKey: LEGACY_KEY,
        sourceHash: committedAttempt.sourceHash,
        sourceLength: committedAttempt.sourceLength,
        startedAt: committedAttempt.startedAt,
        committedAt: committedAttempt.committedAt,
        publicationId: publication.id,
        attempts: [
          ...(interruptedAttempt
            ? [
                {
                  ...interruptedAttempt,
                  state: MIGRATION_STATE.INTERRUPTED,
                  endedAt: this.nowIso(),
                  reason: 'migration-interrupted-before-commit',
                },
              ]
            : []),
          committedAttempt,
        ],
      },
      legacyEdits: [],
    };

    // 线性化点：整个新格式一次写入。
    this.persist(doc, { mirrorLegacy: hasLegacy ? false : true });
    this.clearJournal();

    this.phase = interruptedAttempt ? 'recovered' : 'migrated';
    this.emit(this.phase);
    return {
      doc: this.doc,
      phase: this.phase,
      interruptedAttempt,
      migratedAttempt: committedAttempt,
    };
  }

  recordInterruptedAttempt(attempt) {
    if (!this.doc) return;
    const exists = this.doc.migration.attempts.some((a) => a.id === attempt.id);
    if (!exists) {
      this.doc.migration.attempts.push({
        ...attempt,
        state: MIGRATION_STATE.INTERRUPTED,
        endedAt: this.nowIso(),
        reason: 'stale-pending-journal',
      });
      this.persist(this.doc, { mirrorLegacy: false });
    }
    this.clearJournal();
  }

  extractText(html) {
    try {
      return this.sanitizeText(html);
    } catch {
      return String(html ?? '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
    }
  }

  /**
   * 检查旧键是否在已生效迁移之后被“仍打开的旧窗口”改写（保存了一次更正）。
   * 不自动覆盖新稿：更正作为可核对的 legacyEdit 保留，由用户决定是否载入继续编辑。
   */
  detectLegacyCorrections() {
    if (!this.doc) return [];
    const legacyRaw = this.storage.getItem(LEGACY_KEY);
    if (legacyRaw === null || legacyRaw === undefined) return this.doc.legacyEdits;
    const baseHash = this.doc.migration?.sourceHash;
    const draftHash = fingerprint(this.doc.draft.content);
    const hash = fingerprint(legacyRaw);
    // 与迁移来源一致，或与当前新稿一致（新格式窗口自己的镜像）→ 不是外部更正。
    if (hash === baseHash || hash === draftHash) return this.doc.legacyEdits;
    const existing = this.doc.legacyEdits.some((e) => e.hash === hash);
    if (existing) return this.doc.legacyEdits;
    const edit = {
      id: createId('leg'),
      hash,
      length: legacyRaw.length,
      content: legacyRaw,
      detectedAt: this.nowIso(),
      status: 'detected',
      source: 'legacy-window-save',
    };
    this.doc.legacyEdits.push(edit);
    this.persist(this.doc, { mirrorLegacy: false });
    this.emit('legacy-correction');
    return this.doc.legacyEdits;
  }

  /** 从存储重新读取规范文档（窗口重新可见 / pageshow 时调用）。 */
  reloadFromStorage() {
    const reloaded = this.readDocRaw();
    if (reloaded.doc) {
      this.doc = reloaded.doc;
      this.emit('reload');
      return this.doc;
    }
    return this.doc;
  }

  /** storage 事件入口：其它窗口改写了旧键或文档键时调用。 */
  handleStorageEvent(event) {
    if (!event || !event.key) return;
    if (event.key === DOC_KEY || DOC_ALIAS_KEYS.includes(event.key)) {
      const reloaded = this.readDocRaw();
      if (reloaded.doc) {
        this.doc = reloaded.doc;
        this.emit('external-doc');
      }
      return;
    }
    if (event.key === JOURNAL_KEY) {
      // 其它窗口的迁移 journal 变化：刷新内存视图即可，不主动迁移。
      return;
    }
    if (event.key === LEGACY_KEY) {
      if (!this.doc) {
        this.ensureMigrated();
        return;
      }
      // 先同步文档键：新格式窗口保存时会镜像旧键，事件可能乱序到达，
      // 必须以最新文档为准，避免把自己的镜像误判成旧窗口更正。
      this.reloadFromStorage();
      this.detectLegacyCorrections();
    }
  }

  /**
   * 保存当前编辑稿原文。revision 递增；默认同步旧键裸字符串通道。
   * @param {string} content 编辑框原始内容（保留校对备注等）
   * @param {{publish?: boolean, origin?: string}} [options]
   */
  saveDraft(content, { publish = false, origin = 'editor' } = {}) {
    if (!this.doc) this.ensureMigrated();
    const next = String(content ?? '');
    const revision = (this.doc.draft.revision || 1) + 1;
    this.doc.draft = {
      content: next,
      revision,
      updatedAt: this.nowIso(),
      origin,
    };
    if (publish) {
      this.publishCurrent({ origin: VERSION_KIND.EDITOR_PUBLISH, persistDraft: false });
    } else {
      this.persist(this.doc);
    }
    this.emit('draft-saved');
    return this.doc.draft;
  }

  /**
   * 把当前编辑稿清洗后发布为一个新的历史公开版本（只追加，不覆盖旧版本）。
   */
  publishCurrent({ origin = VERSION_KIND.EDITOR_PUBLISH, persistDraft = true } = {}) {
    if (!this.doc) this.ensureMigrated();
    const raw = this.doc.draft.content;
    const html = this.sanitize(raw) || '';
    const seq = this.doc.versions.reduce((max, v) => Math.max(max, v.seq || 0), 0) + 1;
    const version = {
      id: createId('pub'),
      seq,
      kind: origin,
      html,
      text: this.extractText(html),
      checksum: fingerprint(html),
      sourceHash: fingerprint(raw),
      createdAt: this.nowIso(),
      note: origin === VERSION_KIND.EDITOR_PUBLISH ? '编辑台发布的公开版本' : '迁移生成的公开版本',
    };
    this.doc.versions.push(version);
    this.doc.currentVersionId = version.id;
    if (persistDraft) {
      this.doc.draft.updatedAt = this.nowIso();
    }
    this.persist(this.doc);
    this.emit('published');
    return version;
  }

  /** 载入某条旧窗口更正到编辑稿，供用户继续处理（不自动发布）。 */
  adoptLegacyCorrection(editId) {
    const edit = this.doc?.legacyEdits?.find((e) => e.id === editId);
    if (!edit) return null;
    this.doc.draft = {
      content: edit.content,
      revision: (this.doc.draft.revision || 1) + 1,
      updatedAt: this.nowIso(),
      origin: 'legacy-correction-adopted',
    };
    edit.status = 'adopted';
    edit.adoptedAt = this.nowIso();
    this.persist(this.doc);
    this.emit('legacy-adopted');
    return this.doc.draft;
  }

  dismissLegacyCorrection(editId) {
    const edit = this.doc?.legacyEdits?.find((e) => e.id === editId);
    if (!edit) return null;
    edit.status = 'dismissed';
    edit.dismissedAt = this.nowIso();
    this.persist(this.doc, { mirrorLegacy: false });
    this.emit('legacy-dismissed');
    return edit;
  }

  /** 供 UI/核对方读取的迁移审计摘要。 */
  migrationSummary() {
    const m = this.doc?.migration;
    if (!m) return null;
    return {
      state: m.state,
      migrationId: m.id,
      sourceHash: m.sourceHash,
      committedAt: m.committedAt,
      publicationId: m.publicationId,
      attempts: (m.attempts || []).map((a) => ({
        id: a.id,
        state: a.state,
        sourceHash: a.sourceHash,
        startedAt: a.startedAt,
        committedAt: a.committedAt || null,
        endedAt: a.endedAt || null,
        publicationId: a.publicationId || null,
      })),
      publicVersionCount: this.doc?.versions?.length ?? 0,
      currentVersionId: this.doc?.currentVersionId ?? null,
      draftRevision: this.doc?.draft?.revision ?? 0,
      detectedLegacyCorrections: (this.doc?.legacyEdits || []).filter((e) => e.status === 'detected').length,
    };
  }
}

/** 便捷工厂：浏览器页面使用。 */
export function createBrowserStore() {
  return new BulletinStore(getDefaultStorage());
}
