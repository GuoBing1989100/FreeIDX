import { describe, it, expect } from 'vitest';
import { fillPlaceholders, mailUiOf, renderMail, type MailUi } from '../src/core/mail-tpl';
import { buildHttpMailRequest } from '../src/core/email-http';
import { t0 } from '../src/core/i18n';

const VARS = { site: 'FreeIDX', url: 'https://idx.example.com', code: '482913', minutes: 5 };
const UI: MailUi = {
  codeLabel: '验证码',
  buttonLabel: '立即重置密码',
  headerTag: '账号安全通知',
  footerNote: '本邮件由 FreeIDX 系统自动发送',
  disclaimer: '如非本人操作请忽略',
  fallback: { subject: '【{site}】注册验证码', body: '<p>hi {site}</p>{code_block}' },
  text: '你的验证码：482913',
};

describe('邮件模板：占位符与转义', () => {
  it('变量替换 + HTML 转义（站点名带尖括号不得破版）', () => {
    const out = fillPlaceholders('你好 {site}，你填的是 {email}', { site: '<script>x</script>', email: 'a&b@x.com' });
    expect(out).toContain('&lt;script&gt;x&lt;/script&gt;');
    expect(out).toContain('a&amp;b@x.com');
    expect(out).not.toContain('<script>');
  });

  it('未提供的占位符原样保留（便于站长自查拼写）', () => {
    expect(fillPlaceholders('a {code} b {nope}', { site: 's' })).toBe('a {code} b {nope}');
  });
});

describe('renderMail：注册验证码', () => {
  it('默认模板出品牌外壳 + 验证码大字块 + 主题带站点名', () => {
    const m = renderMail('user_create', null, VARS, UI);
    expect(m.subject).toBe('【FreeIDX】注册验证码');
    expect(m.html.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(m.html).toContain('482913');
    expect(m.html).toContain('验证码');
    expect(m.html).toContain('https://idx.example.com'); // 页脚站点地址
    expect(m.text).toBe('你的验证码：482913'); // 纯文本兜底原样透传
  });

  it('后台自定义模板：只写 {code_block} 也保留默认视觉，主题变量生效', () => {
    const m = renderMail('user_create', { subject: '{site} 入站验证', body: '<p>hi</p>{code_block}' }, VARS, UI);
    expect(m.subject).toBe('FreeIDX 入站验证');
    expect(m.html).toContain('482913');
    expect(m.html).toContain('letter-spacing'); // 默认验证码块样式仍在
  });

  it('空模板（后台留空）回退内置默认，不产生空邮件', () => {
    const m = renderMail('user_create', { subject: '', body: '   ' }, VARS, UI);
    expect(m.subject).toBe('【FreeIDX】注册验证码');
    expect(m.html).toContain('482913');
  });
});

describe('renderMail：重置密码', () => {
  const link = 'https://idx.example.com/reset-password?email=a%40b.com&token=deadbeef';

  it('按钮 href 是绝对链接（缺域名即死链，故由调用方给绝对地址）', () => {
    const m = renderMail(
      'password_reset',
      { subject: '【{site}】重置密码', body: '<p>{email}</p>{button}' },
      { ...VARS, email: 'a@b.com', link, minutes: 30 },
      { ...UI, text: link },
    );
    /* & 在 HTML 属性里必须转义成 &amp;，浏览器解析后仍是原链接 */
    expect(m.html).toContain('href="https://idx.example.com/reset-password?email=a%40b.com&amp;token=deadbeef"');
    expect(m.html).toContain('立即重置密码');
    expect(m.text).toContain(link);
  });

  it('自定义模板里写 {link} 只出链接、不做 URL 推断（服务器不再拼相对路径）', () => {
    const m = renderMail('password_reset', { subject: '重设', body: '<a href="{link}">走这里</a>' }, { ...VARS, link }, UI);
    expect(m.html).toContain('&amp;token=deadbeef');
    expect(m.html).not.toContain('href="/reset-password');
  });
});

describe('mailUiOf：默认模板来自词条库（简繁各一份）', () => {
  it('默认主题/正文含表单变量与版式占位，但不含已插值的站点名', () => {
    const ui = mailUiOf(t0, 'user_create', VARS);
    expect(ui.fallback.subject).toBe('【{site}】注册验证码');
    expect(ui.fallback.body).toContain('{code_block}');
    expect(ui.text).toContain('482913'); // text 由 t() 直接插值
    expect(ui.footerNote).toContain('FreeIDX');
    expect(ui.codeLabel).toBe('验证码');
  });

  it('重置场景的默认正文带 {button} 与 {link}', () => {
    const ui = mailUiOf(t0, 'password_reset', { ...VARS, link: 'https://x/y' });
    expect(ui.fallback.body).toContain('{button}');
    expect(ui.fallback.body).toContain('{link}');
    expect(ui.text).toContain('https://x/y');
  });
});

describe('邮件请求体：HTML 部分按服务商字段名下发', () => {
  const cfgOf = (provider: 'resend' | 'sendgrid' | 'brevo' | 'custom') => ({
    provider,
    from: 'no-reply@idx.example.com',
    url: provider === 'custom' ? 'https://mail.example.com/send' : '',
  });

  it('resend 用 html 字段', async () => {
    const req = await buildHttpMailRequest(cfgOf('resend'), 'k', 'to@x.com', 's', 'plain', '<b>rich</b>');
    expect(req.body).toMatchObject({ html: '<b>rich</b>', text: 'plain' });
  });

  it('brevo 用 htmlContent 字段', async () => {
    const req = await buildHttpMailRequest(cfgOf('brevo'), 'k', 'to@x.com', 's', 'plain', '<b>rich</b>');
    expect(req.body).toMatchObject({ htmlContent: '<b>rich</b>', textContent: 'plain' });
  });

  it('sendgrid 纯文本在前、HTML 在后（多 part）', async () => {
    const req = await buildHttpMailRequest(cfgOf('sendgrid'), 'k', 'to@x.com', 's', 'plain', '<b>rich</b>');
    expect((req.body as { content: { type: string }[] }).content.map((p) => p.type)).toEqual([
      'text/plain',
      'text/html',
    ]);
  });

  it('没有 html 时不带多余字段（老调用方行为不变）', async () => {
    const req = await buildHttpMailRequest(cfgOf('resend'), 'k', 'to@x.com', 's', 'plain');
    expect(req.body).toEqual({ from: 'no-reply@idx.example.com', to: ['to@x.com'], subject: 's', text: 'plain' });
  });
});
