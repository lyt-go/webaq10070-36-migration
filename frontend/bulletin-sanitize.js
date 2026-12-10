// 现场简报公开内容的清洗层。
//
// 旧版 bulletin.js 只允许 P / EM / STRONG / BR 四种标签，且会把不认识的标签
// “剥壳保留文字”。这能保住允许展示的正文格式，但编辑专用备注（带标记的备注块、
// 校对说明段落、HTML 注释等）也可能随文字一起漏到公开区。
//
// 迁移后的公开版本统一经过本模块：
//   1. 保留旧规则允许展示的正文格式（P / EM / STRONG / BR，属性一律不带入）；
//   2. 显式识别并整块剔除编辑专用备注（data-* 标记、note 类名、校对/备注前缀、
//      注释节点、编辑类自定义标签）；
//   3. 危险标签（script/style 等）整棵剔除，避免任何脚本或样式进入公开区。

export const ALLOWED_TAGS = new Set(['P', 'EM', 'STRONG', 'BR']);

// 即便没有任何属性/类名，标签名本身就表示“编辑备注”的自定义元素。
const EDITOR_NOTE_TAGS = new Set([
  'NOTE',
  'NOTES',
  'EDITOR-NOTE',
  'EDITORNOTE',
  'EDITORIAL-NOTE',
  'EDITORIALNOTE',
  'PROOFREAD-NOTE',
  'PROOFREADNOTE',
  'PROOFNOTE',
  'ANNOTATION',
  'COMMENT',
]);

// 危险标签：内容也不允许出现在公开版本里（旧实现会把 script 源码当文本露出）。
const DROP_SUBTREE_TAGS = new Set([
  'SCRIPT',
  'STYLE',
  'TEMPLATE',
  'IFRAME',
  'OBJECT',
  'EMBED',
  'LINK',
  'META',
  'BASE',
  'TITLE',
  'HEAD',
  'NOSCRIPT',
]);

// 类名 / 属性中出现这些片段时，视为编辑专用备注。
const EDITOR_NOTE_CLASS_RE =
  /(?:^|[\s_-])(?:editor(?:ial)?[-_]?(?:only|notes?|remarks?|comments?)|edit[-_]?notes?|proof[-_]?read(?:ing)?[-_]?notes?|proofnotes?|jiaodui|internal[-_]?notes?|staff[-_]?notes?|draft[-_]?notes?|review[-_]?notes?|notes?|remarks?|memo(?:s)?|annotations?)(?:$|[\s_-])|校对|校订|批注|审稿|审阅意见|编辑备注|编辑专用|编辑说明/;

const EDITOR_NOTE_ATTRS = [
  'data-editor-only',
  'data-editor-note',
  'data-edit-note',
  'data-editorial-note',
  'data-proofread',
  'data-proofread-note',
  'data-review-note',
  'data-internal-note',
];

// 以这些“编辑备注引导语”开头的整行文本（允许【】/[]/（）包裹和冒号）判为备注行。
const NOTE_LEAD_WORDS =
  '校对说明|校对意见|校对备注|校对结果|校对记录|校对提示|校对稿|校对|' +
  '编辑备注|编辑说明|编辑专用|编辑按语|编辑注|编者注|' +
  '批注|审阅意见|审阅备注|审稿意见|审稿说明|审稿备注|审核意见|' +
  '内部备注|内部说明|内部稿|备注|待改|待核|TODO|FIXME';

const NOTE_LINE_RE = new RegExp(
  '^\\s*(?:[【\\[（(]\\s*(?:' + NOTE_LEAD_WORDS + ')\\s*[】\\]）)]\\s*[:：]?|' +
    '(?:' + NOTE_LEAD_WORDS + ')\\s*[:：])',
  'i',
);

/**
 * 判断一个元素是否是显式标记的编辑专用备注块。
 * @param {Element} el
 * @returns {boolean}
 */
export function isEditorNoteElement(el) {
  if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
  const tag = el.nodeName;
  if (EDITOR_NOTE_TAGS.has(tag)) return true;
  for (const attr of EDITOR_NOTE_ATTRS) {
    if (el.hasAttribute && el.hasAttribute(attr)) {
      const value = el.getAttribute(attr);
      // data-editor-only="false" 不应算作标记；其余存在即标记。
      if (attr === 'data-editor-only' && /^(false|0|no)$/i.test((value || '').trim())) {
        continue;
      }
      return true;
    }
  }
  const className = typeof el.className === 'string' ? el.className : '';
  if (className && EDITOR_NOTE_CLASS_RE.test(className)) return true;
  // 某些夹具把标记放在 data-note / data-kind 上。
  const dataNote = el.getAttribute && el.getAttribute('data-note');
  if (dataNote && /editor|edit|proof|校对|备注|批注|审稿|内部/i.test(dataNote)) return true;
  const dataKind = el.getAttribute && el.getAttribute('data-kind');
  if (dataKind && /editor[-_]?note|proofread|校对|编辑备注/i.test(dataKind)) return true;
  return false;
}

/**
 * 判断一段纯文本是否是一整行编辑备注（例如 textarea 风格或 <br> 分隔出的备注行）。
 * @param {string} text
 * @returns {boolean}
 */
export function isEditorNoteLine(text) {
  if (typeof text !== 'string') return false;
  const trimmed = text.trim();
  if (!trimmed) return false;
  return NOTE_LINE_RE.test(trimmed);
}

function createElement(ownerDocument, name) {
  return ownerDocument.createElement(name);
}

/**
 * 递归把源节点转换为公开节点。
 * 返回 null 表示该子树/文本应被剔除；返回 Node 表示保留的节点。
 * 保持旧 copyContent 的语义：允许标签重建为无属性同名元素，其它元素剥壳保留子节点。
 */
function transformNode(sourceNode, ownerDocument) {
  if (sourceNode.nodeType === Node.TEXT_NODE) {
    if (isEditorNoteLine(sourceNode.data)) return null;
    return ownerDocument.createTextNode(sourceNode.data);
  }
  if (sourceNode.nodeType === Node.COMMENT_NODE) {
    // 注释永远不进入公开版本（校对说明常以注释形式存在）。
    return null;
  }
  if (sourceNode.nodeType !== Node.ELEMENT_NODE) {
    // DOCTYPE / 文档片段等：公开渲染不需要。
    return null;
  }

  const tag = sourceNode.nodeName;
  if (DROP_SUBTREE_TAGS.has(tag) || isEditorNoteElement(sourceNode)) {
    return null;
  }

  const keepAsElement = ALLOWED_TAGS.has(tag);
  const target = keepAsElement
    ? createElement(ownerDocument, tag.toLowerCase())
    : ownerDocument.createDocumentFragment();

  for (const child of sourceNode.childNodes) {
    const converted = transformNode(child, ownerDocument);
    if (converted) target.append(converted);
  }

  // 备注前缀段落被剔空后，不保留空壳段落（<br> 构成的空行仍保留）。
  if (keepAsElement && tag === 'P' && !target.textContent.trim() && !target.querySelector('BR')) {
    return null;
  }
  return target;
}

/**
 * 把任意旧存稿 HTML 转换为“公开版本”的 DOM 片段。
 * @param {string} text 原始存稿 HTML（编辑稿原文）
 * @param {Document} [ownerDocument]
 * @returns {DocumentFragment}
 */
export function buildPublicFragment(text, ownerDocument = document) {
  const input = ownerDocument.createElement('template');
  input.innerHTML = text == null ? '' : String(text);
  const output = ownerDocument.createDocumentFragment();
  for (const child of input.content.childNodes) {
    const converted = transformNode(child, ownerDocument);
    if (converted) output.append(converted);
  }
  return output;
}

/**
 * 清洗为可直接存入公开版本记录的规范化 HTML 字符串。
 * @param {string} text
 * @returns {string}
 */
export function sanitizeBulletinHtml(text) {
  if (typeof document === 'undefined') {
    // 非浏览器环境（Node 单测）没有 DOM；调用方应注入自己的清洗器。
    throw new Error('sanitizeBulletinHtml 需要浏览器 DOM 环境');
  }
  const holder = document.createElement('div');
  holder.append(buildPublicFragment(text, document));
  return holder.innerHTML;
}

/**
 * 从（已清洗的）公开 HTML 提取纯文本，用于核对与通知摘要。
 * @param {string} html
 * @returns {string}
 */
export function publicPlainText(html) {
  if (typeof document === 'undefined') return String(html ?? '').replace(/<[^>]*>/g, '');
  const holder = document.createElement('div');
  holder.innerHTML = html ?? '';
  return (holder.textContent || '').replace(/\s+\n/g, '\n').trim();
}
