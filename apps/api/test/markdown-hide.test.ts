/**
 * Markdown 通道（doctype=2）与 [hide] 回复可见：
 *  - Markdown 转 HTML 后仍走白名单，原文 HTML 一律转义；
 *  - [ttPay]/[hide] 标记在转换后仍可被脱敏正则识别（不能被 markdown 解析吃掉）；
 *  - 摘要/列表源对 [hide] 段一律剥离（摘要对所有人下发）。
 */
import { describe, expect, it } from 'vitest';
import { htmlToMarkdown, markdownPlainText, markdownToHtml } from '@freeidx/shared';
import { postMessageFmt } from '../src/core/fmt';
import { applyHideVisibility, redactHideBlocks, redactPaidBlocks, redactPaidPlain, stripHideMarkers } from '../src/modules/shared';
import { extractSummary, listSource, summaryOf } from '../src/modules/write/core';

describe('Markdown → HTML / 写时定稿', () => {
  it('常见语法：标题/列表/代码块/链接/图片', () => {
    const md = '# 标题\n\n- a\n- b\n\n```js\nconsole.log(1)\n```\n\n[x](https://e.com) ![i](https://e.com/a.png)';
    const html = markdownToHtml(md);
    expect(html).toContain('<h1');
    expect(html).toContain('<li>');
    expect(html).toContain('<pre>');
    expect(html).toContain('language-js');
    expect(html).toContain('href="https://e.com"');
    expect(html).toContain('src="https://e.com/a.png"');
  });

  it('原文 HTML 被转义，不会原样进入 message_fmt', () => {
    const fmt = postMessageFmt({ message: '<script>alert(1)</script>\n\n**粗**', doctype: 2 }, 2);
    expect(fmt.message_fmt).not.toContain('<script>');
    expect(fmt.message_fmt).toContain('&lt;script&gt;');
    expect(fmt.message_fmt).toContain('<strong>');
  });

  it('[ttPay]/[hide] 标记在转换后仍可脱敏（不会被解析成链接）', () => {
    const md = '导语\n\n[hide]隐藏内容[/hide]\n\n[ttPay]付费段落[/ttPay]';
    const html = markdownToHtml(md);
    expect(html).toContain('[hide]');
    expect(html).toContain('[/hide]');
    expect(html).toContain('[ttPay]');
    expect(redactHideBlocks(html)).not.toContain('隐藏内容');
    expect(redactPaidBlocks(html)).not.toContain('付费段落');
  });

  it('往返转换：HTML → Markdown 保留主要结构', () => {
    const md = htmlToMarkdown('<h2>小标题</h2><p>正文<strong>加粗</strong></p><ul><li>一</li><li>二</li></ul><pre><code class="language-sh">ls -l</code></pre>');
    expect(md).toContain('## 小标题');
    expect(md).toContain('**加粗**');
    expect(md).toContain('- 一');
    expect(md).toContain('```sh');
  });

  it('判空函数忽略语法符号', () => {
    expect(markdownPlainText('```\ncode\n```')).toBe('');
    expect(markdownPlainText('# 标题\n\n正文')).toContain('正文');
  });
});

describe('[hide] 回复可见（数据出口）', () => {
  it('列表摘要剥离隐藏段；付费+隐藏同时存在时都剥', () => {
    const src = '<p>导语</p>[hide]<p>隐藏正文</p>[/hide][ttPay]<p>付费正文</p>[/ttPay]';
    expect(extractSummary(listSource(src, 0))).not.toContain('隐藏正文');
    expect(extractSummary(listSource(src, 1))).not.toContain('付费正文');
    expect(summaryOf(src, 1)).toContain('导语');
  });

  it('纯文本兜底同时处理两种标记（含未闭合截断）', () => {
    expect(redactPaidPlain('前 [hide]藏起来')).toBe('前 ');
    expect(redactPaidPlain('a [hide]x[/hide] b [ttPay]y[/ttPay] c')).toBe('a  b  c');
    expect(stripHideMarkers('[hide]x[/hide]')).toBe('x');
  });
});

describe('[hide] 详情出口可见性（作者/已回复者必须看到正文）', () => {
  const src = '<p>导语</p>[hide]<p>隐藏正文</p>[/hide]';
  it('可见：去标记、保留正文', () => {
    expect(applyHideVisibility(src, true)).toBe('<p>导语</p><p>隐藏正文</p>');
  });
  it('不可见：正文剥离，只留空标记给前端渲染锁定框', () => {
    expect(applyHideVisibility(src, false)).toBe('<p>导语</p>[hide][/hide]');
  });
  it('回归：作者本人不应被自己写的 [hide] 吞掉', () => {
    const out = applyHideVisibility('<p>a</p>[hide]<p>SECRET</p>[/hide]<p>b</p>', true);
    expect(out).toContain('SECRET');
    expect(out).not.toContain('[hide]');
  });
});
