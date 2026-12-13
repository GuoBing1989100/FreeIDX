/**
 * 发帖 / 编辑草稿（本地暂存）：编辑过程中自动写入 localStorage，刷新、误关页面、手机切后台后都能接着写。
 * 服务端没有草稿表，「草稿」仅指本机未提交的表单快照。
 * 分键：`{uid}:{scope}`，scope = `new:{fid}`（发帖，按版块各存一份）或 `edit:{pid}`（编辑首帖），
 * 避免「换版块发帖被上一版块草稿覆盖」以及发帖稿与编辑稿互相串。
 * 所有读写都吞掉异常（隐私模式、配额满），暂存失败不得影响发帖。
 */
export interface ComposeDraft {
  subject: string;
  /** TipTap 产出的 HTML（富文本模式正文） */
  html: string;
  /** Markdown 模式正文（doctype=2）；旧草稿无此字段时按空串处理 */
  markdown: string;
  /** 0=富文本，2=Markdown */
  doctype: number;
  /** 手选内容语言；''=自动识别 */
  lang: string;
  tags: string[];
  fid: number;
  sellOn: boolean;
  sellNum: string;
  sellType: number;
  /** 编辑草稿：附件 aid 列表（发帖稿为空） */
  attachAids?: number[];
  /** 附件级回复可见勾选的 aid（attachAids 子集；旧草稿无此字段按空数组处理） */
  replyHideAids?: number[];
  /** 最近一次保存时间（ms），用于「发现上次草稿」提示 */
  savedAt: number;
}

const PREFIX = 'freeidx:compose-draft:';

/** 草稿作用域：发帖按版块（0=未选版块），编辑按帖子 */
export type DraftScope = string;
export const newScope = (fid: number): DraftScope => `new:${fid > 0 ? fid : 0}`;
export const editScope = (pid: number): DraftScope => `edit:${pid}`;

const keyOf = (uid: number, scope: DraftScope) => `${PREFIX}${uid}:${scope}`;
/** 旧版单键（按 uid 一份）：读到即迁移到当前 scope，保证升级前写下的草稿不丢 */
const legacyKeyOf = (uid: number) => `${PREFIX}${uid}`;

function parse(raw: string | null): ComposeDraft | null {
  if (!raw) return null;
  const d: unknown = JSON.parse(raw);
  if (!d || typeof d !== 'object' || Array.isArray(d)) return null;
  const o = d as Partial<ComposeDraft>;
  return {
    subject: typeof o.subject === 'string' ? o.subject : '',
    html: typeof o.html === 'string' ? o.html : '',
    markdown: typeof o.markdown === 'string' ? o.markdown : '',
    doctype: o.doctype === 2 ? 2 : 0,
    lang: typeof o.lang === 'string' ? o.lang : '',
    tags: Array.isArray(o.tags) ? o.tags.filter((x): x is string => typeof x === 'string') : [],
    fid: typeof o.fid === 'number' && o.fid > 0 ? o.fid : 0,
    sellOn: o.sellOn === true,
    sellNum: typeof o.sellNum === 'string' ? o.sellNum : '',
    sellType: typeof o.sellType === 'number' ? o.sellType : 1,
    attachAids: Array.isArray(o.attachAids) ? o.attachAids.filter((x): x is number => typeof x === 'number') : [],
    replyHideAids: Array.isArray(o.replyHideAids) ? o.replyHideAids.filter((x): x is number => typeof x === 'number') : [],
    savedAt: typeof o.savedAt === 'number' ? o.savedAt : 0,
  };
}

/** 读取草稿：无草稿 / 解析失败 / 字段类型不符一律按无草稿处理（并就地清理脏数据） */
export function readComposeDraft(uid: number, scope: DraftScope): ComposeDraft | null {
  try {
    const raw = localStorage.getItem(keyOf(uid, scope));
    if (raw) return parse(raw);
    // 旧版单键：只迁移到发帖作用域（编辑稿是本次新增，旧键里不可能有）
    if (scope.startsWith('new:')) {
      const legacy = localStorage.getItem(legacyKeyOf(uid));
      if (legacy) {
        localStorage.removeItem(legacyKeyOf(uid));
        const d = parse(legacy);
        if (d) {
          localStorage.setItem(keyOf(uid, scope), JSON.stringify(d));
          return d;
        }
      }
    }
    return null;
  } catch {
    return null;
  }
}

/** 写入草稿，返回保存时间（写入失败也返回，提示文案照常显示，仅代表「本次已尝试暂存」） */
export function writeComposeDraft(uid: number, scope: DraftScope, d: Omit<ComposeDraft, 'savedAt'>): number {
  const savedAt = Date.now();
  try {
    localStorage.setItem(keyOf(uid, scope), JSON.stringify({ ...d, savedAt }));
  } catch {
    /* 隐私模式 / 配额满：静默降级为内存态，不阻断发帖 */
  }
  return savedAt;
}

/** 清空指定作用域的草稿（提交成功后 / 用户点「丢弃」） */
export function clearComposeDraft(uid: number, scope: DraftScope): void {
  try {
    localStorage.removeItem(keyOf(uid, scope));
  } catch {
    /* 忽略 */
  }
}

export interface DraftEntry {
  scope: DraftScope;
  draft: ComposeDraft;
}

/** 列出本机该用户全部草稿（按保存时间倒序），用于「我的草稿」列表页 */
export function listComposeDrafts(uid: number): DraftEntry[] {
  const out: DraftEntry[] = [];
  const prefix = `${PREFIX}${uid}:`;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !k.startsWith(prefix)) continue;
      const d = parse(localStorage.getItem(k));
      if (d) out.push({ scope: k.slice(prefix.length), draft: d });
    }
  } catch {
    /* 隐私模式下 localStorage 不可枚举：按无草稿处理 */
  }
  // 有保存时间的排前面；两条都没时间则按作用域稳定排序
  return out.sort((a, b) => b.draft.savedAt - a.draft.savedAt || a.scope.localeCompare(b.scope));
}

/** 草稿纯文本摘要（去掉 HTML 标签与多余空白），列表页预览用 */
export function draftPlainText(d: ComposeDraft, max = 90): string {
  const src = d.doctype === 2 ? d.markdown : d.html.replace(/<[^>]*>/g, ' ');
  const txt = src
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[#>*`_~-]+/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return txt.length > max ? `${txt.slice(0, max)}…` : txt;
}
