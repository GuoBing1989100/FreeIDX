/**
 * 内容语言（content language）——与界面语言（i18n locale）相互独立的第二套体系。
 *
 * · 界面语言（AVAILABLE_LOCALES）决定按钮/菜单/提示等 UI 文案，不碰数据；
 * · 内容语言描述「帖子正文由哪种语言写成」，写时定稿、读时过滤，**不翻译任何内容**。
 *
 * 取值收敛为 2 个（简繁合并为 zh）：本模块只做脚本级判别，简繁区分不可靠且
 * 内容互通，细分没有收益。`other` 兜底无法判别的正文；空串表示未指定（存量数据）。
 *
 * 本模块为纯同步函数、零依赖，前端（预填发帖语言）与后端（写时定稿）共用同一实现，
 * 避免「前端显示一种、服务端落库另一种」的漂移。
 */
import contentLangNativeNames from './i18n/content-lang-names.json';

export const CONTENT_LANGS = ['zh', 'other'] as const;

export type ContentLang = (typeof CONTENT_LANGS)[number];

const CONTENT_LANG_SET: ReadonlySet<string> = new Set(CONTENT_LANGS);

/**
 * 语言原生名（筛选器 / 列表徽标展示用）。
 * 原生名是语言自身的「专名」，不随界面语言翻译，故为固定数据而非 i18n 词条；
 * 放在 JSON 里与 group-names.json 同口径（check-hardcoded-zh 只扫 .ts/.tsx）。
 */
export const CONTENT_LANG_NATIVE_NAMES: Record<ContentLang, string> = contentLangNativeNames as Record<
  ContentLang,
  string
>;

/**
 * 归一化为合法内容语言。
 * 兼容界面 locale 形式（`zh-cn` / `en-us` → `zh` / `other`）；
 * `all`、空串与非法值一律返回空串（= 不过滤）。
 */
export function normalizeContentLang(v: unknown): ContentLang | '' {
  const s = String(v ?? '')
    .trim()
    .toLowerCase();
  if (!s || s === 'all') return '';
  if (CONTENT_LANG_SET.has(s)) return s as ContentLang;
  const base = s.split('-')[0] ?? '';
  return CONTENT_LANG_SET.has(base) ? (base as ContentLang) : '';
}

/** 界面 locale → 内容语言（`zh-cn` / `zh-tw` 均 → `zh`） */
export function contentLangOfLocale(locale: string): ContentLang | '' {
  return normalizeContentLang(locale);
}

/**
 * 版块绑定语言的哨兵值：显式「不限制」（0024）。
 *
 * 与空串的区别只在**子版块**上有意义：
 *   空串   = 未绑定 → 子版块继承父版块的绑定；顶级版块即不限制；
 *   'none' = 显式解除继承 → 本版块不限制，忽略父版块的绑定。
 * 顶级版块空串与哨兵等价，故服务端会把顶级版块的哨兵归一回空串（不保留两种写法）。
 */
export const FORUM_LANG_UNRESTRICTED = 'none';

/**
 * 归一化版块绑定值：哨兵原样保留（大小写/空白容错），其余按内容语言归一化。
 * `''` 表示未绑定，`ContentLang` 表示强制，`FORUM_LANG_UNRESTRICTED` 表示显式不限制。
 */
export function normalizeForumLang(v: unknown): string {
  const s = String(v ?? '')
    .trim()
    .toLowerCase();
  return s === FORUM_LANG_UNRESTRICTED ? FORUM_LANG_UNRESTRICTED : normalizeContentLang(s);
}

/** 去标签取纯文本（检测前必做：HTML 标签名/属性里的拉丁字母会污染计数） */
function plainText(html: string): string {
  return html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&amp;/gi, '&');
}

/** 检测窗口：主题标题 + 正文前 N 字符足够判别，避免超长正文的 O(n) 扫描成本 */
const DETECT_MAX_CHARS = 2000;

/**
 * 自动检测内容语言（写时调用）。
 *
 * 本系统面向中文站点，只需二分：含汉字 → `zh`；其余非空文本 → `other`；空文本 → 空串。
 * 更细的外语文种（英/日/韩/俄/泰/德/法/西）不再区分，统一归入 `other`。
 *
 * 返回空串表示「无法判别」，调用方可落库为空（= 不参与语言过滤）。
 */
export function detectContentLang(text: string): ContentLang | '' {
  const s = plainText(String(text ?? '')).slice(0, DETECT_MAX_CHARS);
  if (!s.trim()) return '';

  let han = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (c >= 0x4e00 && c <= 0x9fff) han += 1;
  }
  return han > 0 ? 'zh' : 'other';
}
