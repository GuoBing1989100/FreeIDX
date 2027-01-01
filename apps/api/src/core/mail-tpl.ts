/**
 * 事务邮件模板（验证码 / 重置密码）的版式层。
 *
 * 职责边界：**这里只有结构与样式，一个中文词都没有**（文案走 api i18n 词条，见 core/i18n 的
 * `mail.*`）。这样默认模板天然支持简繁，后台自定义模板则接管全部文案。
 *
 * 为什么要有这一层：
 *  - 旧实现只发 `text/plain`，正文靠一行 i18n 拼出来，收件箱里验证码与链接埋在灰字段落中间，
 *    用户容易看漏，也容易被误判成钓鱼邮件直接删掉；
 *  - 「点开链接缺域名」那类事故只能靠代码保证：链接在调用方就拼成绝对地址（canonicalBase），
 *    模板只负责摆版式，不做任何 URL 推断。
 *
 * 设计约束（邮件客户端远比浏览器脏）：只用 table + inline style，不用 flex/grid/外部 CSS
 * （Gmail 会剥 `<style>` 与 class）；变量值一律 HTML 转义；纯文本版本由调用方给出的 `text` 兜底。
 */

import type { ApiT } from './i18n';

export type MailScene = 'user_create' | 'password_reset';

/** 渲染变量（未提供的占位符原样保留，便于站长自查拼写） */
export interface MailVars {
  site: string;
  code?: string;
  link?: string;
  email?: string;
  minutes?: number;
  url?: string;
}

export interface MailTemplate {
  subject: string;
  /** HTML 片段（片段本身，不含外壳） */
  body: string;
}

/** 版式所需的文案与兜底内容（全部由调用方从 i18n 取，模板层不含中文） */
export interface MailUi {
  /** 验证码块上方的标签，如「验证码」 */
  codeLabel: string;
  /** 主按钮文案，如「立即重置密码」 */
  buttonLabel: string;
  /** 品牌头下方的小字说明 */
  headerTag: string;
  /** 卡片底部声明（会自动带上「本邮件由 … 系统自动发送」语义由 footerNote 组装） */
  footerNote: string;
  /** 页脚下方的免责句 */
  disclaimer: string;
  /** 后台留空时使用的事件默认模板（主题 + 片段） */
  fallback: MailTemplate;
  /** 纯文本版本（不解析 HTML，保证任何客户端可读） */
  text: string;
}

const BRAND = '#2563eb';
const BRAND_DARK = '#1d4ed8';
const MUTED = '#64748b';
const SOFT = '#f5f8ff';
const LINE = '#e2e8f0';

const FONT = `-apple-system,'Segoe UI','PingFang SC',sans-serif`;
const MONO = `'SF Mono',Menlo,Consolas,monospace`;

/** HTML 转义：模板变量全部来自外部输入（站点名可能含 <>&，邮箱是用户填的） */
function esc(v: string): string {
  return v
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * 占位符替换（只替换出现的键，其余原样保留）。
 * 变量形如 `{site}`（单层花括号）：与 api i18n 的 `{param}` 插值口径一致，
 * 默认模板因此可以直接放进词条库而不会出现两层括号互吃的歧义。
 */
export function fillPlaceholders(src: string, vars: MailVars): string {
  const map: Record<string, string | undefined> = {
    site: vars.site,
    code: vars.code,
    link: vars.link,
    email: vars.email,
    minutes: vars.minutes === undefined ? undefined : String(vars.minutes),
    url: vars.url,
  };
  return src.replace(/\{\s*([a-z_]+)\s*\}/gi, (whole, key: string) => {
    const v = map[key.toLowerCase()];
    /* code 是纯数字但走同一条转义；link 进 href 与文本都安全（& 会被转成 &amp;，浏览器照常解析） */
    return v === undefined ? whole : esc(v);
  });
}

/** 验证码块：大字号等宽 + 字距，收件箱里一眼能看到 */
const codeBlock = (label: string): string => `
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:22px 0 18px">
                <tr>
                  <td align="center" style="background:${SOFT};border:1px solid ${LINE};border-radius:12px;padding:22px 12px">
                    <div style="font:600 13px/1.4 ${FONT};color:${MUTED};letter-spacing:2px;margin-bottom:10px">${esc(label)}</div>
                    <div style="font:700 34px/1.1 ${MONO};color:${BRAND_DARK};letter-spacing:7px;text-indent:7px">{code}</div>
                  </td>
                </tr>
              </table>`;

/** 主按钮（邮件客户端不支持圆角渐变没关系，方块同样可点） */
const button = (label: string): string => `
              <table role="presentation" cellpadding="0" cellspacing="0" align="center" style="margin:22px auto 18px">
                <tr>
                  <td align="center" bgcolor="${BRAND}" style="border-radius:10px">
                    <a href="{link}" target="_blank" style="display:inline-block;padding:14px 34px;font:600 16px/1 ${FONT};color:#ffffff;text-decoration:none;border-radius:10px">${esc(label)}</a>
                  </td>
                </tr>
              </table>`;

/** 片段编写时可用的版式级占位（站长只写这两个也能保留默认视觉） */
export const TPL_BLOCKS = ['{code_block}', '{button}'] as const;
/** 片段编写时可用的变量 */
export const TPL_VARS = ['{site}', '{url}', '{code}', '{link}', '{email}', '{minutes}'] as const;

/**
 * 外壳：品牌头 + 白卡 + 页脚。
 * 背景与卡片之间用 table 双层嵌套、宽度用 width 属性，Outlook 才认（不用 max-width 的 block 容器）。
 */
function layout(vars: MailVars, ui: MailUi, inner: string): string {
  const home = vars.url || '#';
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<title>${esc(vars.site)}</title>
</head>
<body style="margin:0;padding:0;background:#eef2f7">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#eef2f7;padding:28px 12px">
  <tr>
    <td align="center">
      <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background:#ffffff;border-radius:16px;overflow:hidden;border:1px solid ${LINE}">
        <tr>
          <td style="background:${BRAND};background-image:linear-gradient(120deg,${BRAND_DARK} 0%,${BRAND} 60%,#4f8ef7 100%);padding:22px 26px">
            <a href="${home}" target="_blank" style="text-decoration:none">
              <span style="font:700 19px/1.3 ${FONT};color:#ffffff;letter-spacing:0.5px">${esc(vars.site)}</span>
            </a>
            <div style="font:12px/1.5 ${FONT};color:#dbeafe;margin-top:4px">${esc(ui.headerTag)}</div>
          </td>
        </tr>
        <tr><td style="height:4px;background:${BRAND_DARK};font-size:0;line-height:0">&nbsp;</td></tr>
        <tr>
          <td style="padding:26px 26px 8px">${inner}</td>
        </tr>
        <tr>
          <td style="padding:16px 26px 24px;border-top:1px solid ${LINE}">
            <p style="margin:0;font:12px/1.7 ${FONT};color:${MUTED}">
              ${esc(ui.footerNote)}<br>
              ${
                vars.url
                  ? `<a href="${home}" target="_blank" style="color:${BRAND};text-decoration:none">${esc(vars.url)}</a>`
                  : ''
              }
            </p>
          </td>
        </tr>
      </table>
      <div style="font:11px/1.6 ${FONT};color:#94a3b8;margin-top:14px">${esc(ui.disclaimer)}</div>
    </td>
  </tr>
</table>
</body>
</html>`;
}

/**
 * 渲染一封邮件：主题与片段支持占位符，片段会被套进品牌外壳。
 * 片段里 `{code_block}` / `{button}` 是版式级占位（只写这两个也能保留默认视觉），
 * 其余 `{变量}` 由服务端注入，后台不可能把验证码或链接配错位置。
 */
export function renderMail(
  scene: MailScene,
  tpl: MailTemplate | null | undefined,
  vars: MailVars,
  ui: MailUi,
): { subject: string; html: string; text: string } {
  const subjectTpl = tpl?.subject.trim() ? tpl.subject : ui.fallback.subject;
  const bodyTpl = tpl?.body.trim() ? tpl.body : ui.fallback.body;
  const subject =
    fillPlaceholders(subjectTpl, vars)
      .replace(/\s+/g, ' ')
      .trim() || fillPlaceholders(ui.fallback.subject, vars);
  const inner = fillPlaceholders(
    bodyTpl
      .replace(/\{\s*code_block\s*\}/gi, codeBlock(ui.codeLabel))
      .replace(/\{\s*button\s*\}/gi, button(ui.buttonLabel)),
    vars,
  );
  void scene; // 场景差异只在调用方给的 fallback 与 text 里，版式共用同一套
  return { subject, html: layout(vars, ui, inner), text: ui.text };
}

/** 词条只读视图（直接传 t0 或路由里的 c.get('t')） */
type Translate = ApiT;

/**
 * 从词条库组装版式文案与默认模板。
 * 中文只存在于 `mail.*` 词条；本模块保持「无中文」，硬编码中文门禁因此不需要豁免。
 */
export function mailUiOf(t: Translate, scene: MailScene, vars: MailVars): MailUi {
  const create = scene === 'user_create';
  return {
    codeLabel: t('mail.codeLabel'),
    buttonLabel: t('mail.buttonLabel'),
    headerTag: t('mail.headerTag'),
    footerNote: t('mail.footerNote', { site: vars.site }),
    disclaimer: t('mail.disclaimer'),
    fallback: create
      ? { subject: t('mail.createSubject'), body: t('mail.createBody') }
      : { subject: t('mail.resetSubject'), body: t('mail.resetBody') },
    text: create
      ? t('mail.createText', { site: vars.site, code: vars.code ?? '', minutes: vars.minutes ?? 5 })
      : t('mail.resetText', {
          site: vars.site,
          email: vars.email ?? '',
          link: vars.link ?? '',
          minutes: vars.minutes ?? 30,
        }),
  };
}
