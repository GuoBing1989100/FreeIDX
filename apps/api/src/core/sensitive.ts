/**
 * 违禁词过滤 + 正文字数闸门（本站面向国内口径：命中即**不予发布**，主题与回帖同一套规则）。
 *
 * 词表与阈值落 bbs_kv 单条 JSON（键 `sensitive:cfg`），后台「违禁词」页整量保存、读侧走三层缓存，
 * 改配置零部署即时生效。命中不落库、不进审核队列、不发通知——宁可让用户改词重发，
 * 也不留一条「等站长处理」的脏数据（人工审核状态机是给内容定性用的，不是给词表兜底用的）。
 *
 * 为什么用 AC 自动机：词表体量可达数千条，逐词 includes 是 O(词数×正文长度)，
 * 回帖热路径上不可接受；AC 一次线性扫描 O(正文长度)，isolate 内按词表指纹缓存复用。
 *
 * 站长（gid=1）豁免：版规/公告本身要写清哪些词禁用，被自己的词表拦死会把后台锁住；
 * 需要全站彻底停止拦截时关总开关（后台一开关，即时生效）。
 */
import { Code, GroupId } from '@freeidx/shared';
import { AppError } from '../middleware/envelope';
import { remember } from './cache';
import type { Cache } from './cache';
import type { D1b } from './db';
import type { ApiT } from './i18n';

/** bbs_kv 键（唯一事实源；后台读写与写链路闸门共用） */
export const SENSITIVE_KEY = 'sensitive:cfg';
/** 词条上限：单条 JSON 落一行 KV，5000 条 × 最长 32 字仍远小于行上限 */
export const SENSITIVE_MAX_WORDS = 5_000;
/** 单词最长码点数（超长的「文字组合」是长句，交给人工审核而不是词表） */
export const SENSITIVE_MAX_WORD_LEN = 32;

export interface SensitiveCfg {
  /** 总开关：0=关闭（词表与字数限制全部失效） 1=开启 */
  on: number;
  /** 违禁词 / 不能碰的文字组合（原文，展示用） */
  words: string[];
  /** 正文最少字数（非空白码点数；0=不限） */
  minChars: number;
  /** 正文最多字数（0=不限；另有系统硬上限 MESSAGE_MAX_CHARS 兜底） */
  maxChars: number;
}

export const EMPTY_SENSITIVE: SensitiveCfg = { on: 0, words: [], minChars: 0, maxChars: 0 };

/** 字数上限钳制（与系统硬上限同量级：再大也只是「等于关掉」） */
const MESSAGE_CHAR_CAP = 2_028_000;

/**
 * 规整化：用于比对的折叠文本。
 *  - NFKC：全角→半角、兼容汉字统一（ＡＢ→ab、,,→,,）；
 *  - 小写：英文词不区分大小写；
 *  - 去空白与零宽字符：把「赌 博」「赌\u200b博」折回「赌博」；
 *  - 去 * _ ~ 这类插字符号（最常见的两个字符之间插符号绕过写法）。
 * 刻意不删标点：删了就跨句匹配（「不。要」→「不要」）会造成大量误伤。
 */
export function foldText(s: string): string {
  return s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\u200b-\u200f\u2028\u2029\u2060\ufeff\u00ad]+/g, '')
    .replace(/[*_~]+/g, '');
}

/** HTML/Markdown 正文 → 可见纯文本（去标签、解常用实体；用于字数统计与词表扫描） */
export function plainText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;|&apos;/gi, "'")
    .replace(/&amp;/gi, '&');
}

/** 可见字数（非空白码点数）：中文按字、英文按字母，与前台「字数」体感一致 */
export function visibleLen(html: string): number {
  return [...plainText(html).replace(/\s+/g, '')].length;
}

/* --------------------------- AC 自动机 --------------------------- */

interface Matcher {
  next: Array<Map<string, number>>;
  fail: number[];
  /** 该节点结束的词下标（-1=无；已按失败链继承，扫描时不必回溯） */
  out: number[];
}

/** 自动机按**折叠后**的词构建（与扫描文本同一套规整化），命中时的下标对应原文词条 */
function buildMatcher(words: string[]): Matcher {
  const next: Array<Map<string, number>> = [new Map()];
  const fail: number[] = [0];
  const out: number[] = [-1];
  for (let i = 0; i < words.length; i++) {
    let cur = 0;
    for (const ch of foldText(words[i]!)) {
      let nx = next[cur]!.get(ch);
      if (nx === undefined) {
        nx = next.length;
        next.push(new Map());
        fail.push(0);
        out.push(-1);
        next[cur]!.set(ch, nx);
      }
      cur = nx;
    }
    if (out[cur] === -1) out[cur] = i;
  }
  // BFS 建失败指针（顺带下推输出：匹配到后缀词也算命中）
  const queue: number[] = [];
  for (const child of next[0]!.values()) {
    fail[child] = 0;
    queue.push(child);
  }
  for (let qi = 0; qi < queue.length; qi++) {
    const u = queue[qi]!;
    for (const [ch, v] of next[u]!) {
      let f = fail[u]!;
      while (f !== 0 && !next[f]!.has(ch)) f = fail[f]!;
      const cand = next[f]!.get(ch);
      fail[v] = cand !== undefined && cand !== v ? cand : 0;
      const inherited = out[fail[v]!] ?? -1;
      if (out[v] === -1 && inherited !== -1) out[v] = inherited;
      queue.push(v);
    }
  }
  return { next, fail, out };
}

/** 词表指纹（FNV-1a 32 位）：词表没变就复用上一份自动机，变了立即重建 */
function fingerprint(words: string[]): string {
  const s = words.join('\u0001');
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `${words.length}:${(h >>> 0).toString(36)}`;
}

let cached: { sig: string; matcher: Matcher } | null = null;

function matcherOf(words: string[]): Matcher {
  const sig = fingerprint(words);
  if (cached && cached.sig === sig) return cached.matcher;
  const matcher = buildMatcher(words);
  cached = { sig, matcher };
  return matcher;
}

/** 扫描：命中返回**原始词条**（展示给用户），未命中返回 null */
export function scanSensitive(cfg: SensitiveCfg, text: string): string | null {
  if (!cfg.words.length) return null;
  const folded = foldText(plainText(text));
  if (!folded) return null;
  const { next, fail, out } = matcherOf(cfg.words);
  const chars = [...folded];
  let cur = 0;
  for (const ch of chars) {
    while (cur !== 0 && !next[cur]!.has(ch)) cur = fail[cur]!;
    const nx = next[cur]!.get(ch);
    cur = nx ?? 0;
    const hit = out[cur] ?? -1;
    if (hit !== -1) return cfg.words[hit] ?? null;
  }
  return null;
}

/** 全量命中（仅后台「检测」按钮用：词表逐条 includes，O(词数) 可接受；写链路不走这条路） */
export function scanAllSensitive(cfg: SensitiveCfg, text: string): string[] {
  const folded = foldText(plainText(text));
  if (!folded || !cfg.words.length) return [];
  const hits: string[] = [];
  for (const word of cfg.words) {
    const key = foldText(word);
    if (key && folded.includes(key)) hits.push(word);
  }
  return hits;
}

/* --------------------------- 读写与规整 --------------------------- */

/** 词条规整：去空白 → 去空/超长 → 按折叠值去重（保留首个原文） */
export function normalizeWords(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of input) {
    if (typeof raw !== 'string') continue;
    const word = raw.replace(/\s+/g, ' ').trim();
    if (!word || [...word].length > SENSITIVE_MAX_WORD_LEN) continue;
    const key = foldText(word);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(word);
    if (out.length >= SENSITIVE_MAX_WORDS) break;
  }
  return out;
}

const clamp = (v: unknown, max: number): number => {
  const n = Math.trunc(Number(v));
  return Number.isFinite(n) && n > 0 ? Math.min(n, max) : 0;
};

export function normalizeCfg(raw: Record<string, unknown>): SensitiveCfg {
  return {
    on: Number(raw.on) === 1 ? 1 : 0,
    words: normalizeWords(raw.words),
    minChars: clamp(raw.minChars, MESSAGE_CHAR_CAP),
    maxChars: clamp(raw.maxChars, MESSAGE_CHAR_CAP),
  };
}

/** 读配置（三层缓存；写侧 cache.del 即时失效） */
export function loadSensitive(cache: Cache, db: D1b): Promise<SensitiveCfg> {
  return remember(cache, SENSITIVE_KEY, async () => {
    const row = await db
      .prepare<{ v: string }>('SELECT v FROM bbs_kv WHERE k = ?')
      .bind(SENSITIVE_KEY)
      .first<{ v: string }>();
    if (!row?.v) return EMPTY_SENSITIVE;
    try {
      const parsed = JSON.parse(row.v) as unknown;
      return parsed && typeof parsed === 'object' ? normalizeCfg(parsed as Record<string, unknown>) : EMPTY_SENSITIVE;
    } catch {
      // 配置坏了按「关闭」处理：不能因为一段坏 JSON 把全站发帖锁死（后台保存即可自愈）
      return EMPTY_SENSITIVE;
    }
  });
}

/** 写配置（整量覆盖 + 失效缓存） */
export async function saveSensitive(db: D1b, cache: Cache, cfg: SensitiveCfg): Promise<void> {
  await db.prepare('REPLACE INTO bbs_kv (k,v,expiry) VALUES (?,?,0)').bind(SENSITIVE_KEY, JSON.stringify(cfg)).run();
  await cache.del(SENSITIVE_KEY);
}

/**
 * 写链路唯一闸门（发主题 / 回帖 / 编辑帖子共用）：命中违禁词或字数超限即抛业务错误，不落库。
 * 站长豁免见文件头注释。
 */
export async function assertContent(
  deps: { db: D1b; cache: Cache },
  gid: number,
  t: ApiT,
  subject: string,
  message: string,
  opts: { skipLength?: boolean } = {},
): Promise<void> {
  if (gid === GroupId.ADMIN) return;
  const cfg = await loadSensitive(deps.cache, deps.db);
  if (cfg.on !== 1) return;
  const len = visibleLen(message);
  if (!opts.skipLength && cfg.minChars > 0 && len < cfg.minChars) {
    throw new AppError(Code.VALIDATION_ERROR, t('write.contentTooShort', { n: cfg.minChars }));
  }
  if (!opts.skipLength && cfg.maxChars > 0 && len > cfg.maxChars) {
    throw new AppError(Code.FORM_MESSAGE_TOO_LONG, t('write.contentTooLongLimit', { n: cfg.maxChars }));
  }
  // 标题同样过词表：拦得住正文却放过标题，等于把词挪到标题继续发
  const hit = scanSensitive(cfg, message) ?? scanSensitive(cfg, subject);
  if (hit) throw new AppError(Code.VALIDATION_ERROR, t('write.sensitiveBlocked', { w: hit }));
}
