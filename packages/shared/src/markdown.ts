/**
 * Markdown → HTML（帖子 doctype=2 的唯一转换实现，服务端写时定稿与前端预览共源）。
 *
 * 设计要点：
 *  - 用 marked（GFM，含表格 / 删除线 / 任务列表），`breaks: true`：论坛里单回车就是换行，
 *    和 Discuz / 大多数论坛的直觉一致，避免用户写了两行却渲染成一段；
 *  - **原文 HTML 一律转义**（`allowHtml: false`）：Markdown 模式下用户混进来的 `<script>` /
 *    `<iframe>` 不参与渲染，只当普通文本显示。既保住预览安全，也让服务端 sanitize 白名单
 *   成为唯一出口，不出现「Markdown 能绕开富文本白名单」的口子；
 *  - `[ttPay]…[/ttPay]`、`[hide]…[/hide]`、`[code]…[/code]` 这些论坛自定义标记先换成占位符，
 *    解析完再还原：否则 `[ttPay]` 会被当成「引用式链接」，一旦正文里出现同名定义就被吞掉。
 */
import { Marked } from 'marked';

/** 需要保护的论坛标记（开/闭同表，大小写不敏感）：[ttPay] 付费段、[hide] 回复可见 */
const CUSTOM_TAG_RE = /\[(\/?)(ttPay|hide)\]/gi;

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);

/** 占位符：控制字符包裹，正常正文几乎不可能出现（解析后逐字还原） */
const TOKEN = (i: number): string => `\u0001md${i}\u0001`;

export interface MarkdownOptions {
  /** 是否允许原文 HTML（默认 false：一律转义） */
  allowHtml?: boolean;
}

/** Markdown → HTML。调用方仍需按自己的信任边界做二次处理（服务端走 xnHtmlSafe）。 */
export function markdownToHtml(md: string, opts: MarkdownOptions = {}): string {
  const pool: string[] = [];
  /* 1) 自定义标记 → 占位符（只换标记本身，段落内的 markdown 照常解析） */
  const src = md.replace(CUSTOM_TAG_RE, (_all, slash: string, name: string) => {
    const i = pool.length;
    pool.push(`[${slash}${name}]`);
    return TOKEN(i);
  });

  const marked = new Marked({ gfm: true, breaks: true });
  if (!opts.allowHtml) {
    marked.use({
      renderer: {
        html: ({ text }: { text: string }) => escapeHtml(text),
      },
    });
  }

  let html = marked.parse(src) as string;

  /* 2) 还原标记（占位符可能被包进 <p>，但标记本身仍是连续文本，脱敏正则按纯文本匹配） */
  html = html.replace(/\u0001md(\d+)\u0001/g, (_all, n: string) => pool[Number(n)] ?? '');

  /* 3) 原文 HTML 已在渲染期转义；服务端还会再过一遍 xnHtmlSafe 白名单（这里不重复脱敏） */
  return html;
}

/**
 * 预览用加固（前端 only）：Markdown 里写成 `[x](javascript:alert(1))` 时 marked 会原样输出，
 * 预览虽只作用于本人浏览器，也没必要给出可点击的可执行链接 —— 把 href/src 的伪协议降级为纯文本。
 */
export function hardenPreviewHtml(html: string): string {
  return html
    .replace(/(href|src)\s*=\s*("|')\s*(javascript|data|vbscript):[^"']*\2/gi, '$1="#"')
    .replace(/<script\b[\s\S]*?<\/script>/gi, '');
}

/** Markdown 纯文本摘要（编辑器判空、草稿判空用）：去掉代码围栏/图片/链接语法 */
export function markdownPlainText(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/[*_>`~]/g, '')
    .trim();
}

/**
 * HTML → Markdown（编辑器「富文本 → Markdown」切换用）：只覆盖 TipTap 产出的常见结构，
 * 宁可保留可读性、也不追求往返完全等价（切回富文本时会再渲染一遍）。
 * 未识别的标签直接去标签留文本，避免切换时出现裸露的标签字符串。
 */
export function htmlToMarkdown(html: string): string {
  if (!html.trim()) return '';
  const text = (s: string): string =>
    s
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]*>/g, '')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, '&');

  let out = html
    /* 代码块先处理：内部内容不再做行内替换 */
    .replace(/<pre[^>]*>[\s\S]*?<code[^>]*class="[^"]*language-([\w-]+)[^"]*"[^>]*>([\s\S]*?)<\/code>[\s\S]*?<\/pre>/gi,
      (_a, lang: string, body: string) => `\n\`\`\`${lang}\n${text(body)}\n\`\`\`\n`)
    .replace(/<pre[^>]*>[\s\S]*?<\/pre>/gi, (block) => `\n\`\`\`\n${text(block)}\n\`\`\`\n`)
    .replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_a, lv: string, c: string) => `\n${'#'.repeat(Number(lv))} ${text(c).trim()}\n\n`)
    .replace(/<blockquote[^>]*>([\s\S]*?)<\/blockquote>/gi, (_a, c: string) =>
      `\n${text(c)
        .trim()
        .split('\n')
        .map((l) => `> ${l}`)
        .join('\n')}\n\n`)
    .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_a, c: string) => `- ${text(c).trim()}\n`)
    .replace(/<\/?(?:ul|ol)[^>]*>/gi, '\n')
    .replace(/<img\b[^>]*?\bsrc\s*=\s*"([^"]*)"[^>]*?>/gi, (_a, src: string) => `![](${src})`)
    .replace(/<a\b[^>]*?\bhref\s*=\s*"([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_a, href: string, c: string) => `[${text(c)}](${href})`)
    .replace(/<(strong|b)[^>]*>([\s\S]*?)<\/\1>/gi, (_a, _t, c: string) => `**${text(c).trim()}**`)
    .replace(/<(em|i)[^>]*>([\s\S]*?)<\/\1>/gi, (_a, _t, c: string) => `*${text(c).trim()}*`)
    .replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, (_a, c: string) => `\`${text(c)}\``)
    .replace(/<\/?p[^>]*>/gi, '\n\n');

  out = text(out)
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return out;
}
