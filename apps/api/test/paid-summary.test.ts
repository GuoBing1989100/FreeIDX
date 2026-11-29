/**
 * 付费墙 · 列表反规范化数据（summary / image_urls）不得泄露 [ttPay] 段。
 * 回归背景：extractSummary 曾直接吃未脱敏正文，首页列表把付费段落（甚至 [ttPay] 标记）
 * 当摘要下发给游客，且列表是匿名边缘缓存，等于全网可读。
 */
import { describe, expect, it } from 'vitest';
import { redactPaidBlocks, redactPaidPlain, stripPaidMarkers } from '../src/modules/shared';
import { extractImageUrls, extractSummary, listSource, summaryOf } from '../src/modules/write/core';

describe('付费段脱敏（列表数据）', () => {
  it('未购：付费段正文与标记都不进摘要', () => {
    const body = '<p>免费导语在这里。</p>[ttPay]<p>绝密下载地址 https://secret.example/x</p>[/ttPay]';
    const summary = summaryOf(body, 1);
    expect(summary).not.toContain('secret.example');
    expect(summary).not.toContain('ttPay');
    expect(summary).toContain('免费导语');
  });

  it('未购：付费段里的图片不进列表缩略图', () => {
    const body = '<p>封面</p><img src="https://cdn.example/free.jpg">[ttPay]<img src="https://cdn.example/paid.jpg">[/ttPay]';
    const urls = extractImageUrls(listSource(body, 1));
    expect(urls).toBe('https://cdn.example/free.jpg');
  });

  it('已购/免费主题不受影响（只清标记，正文保留）', () => {
    const body = '正文 [ttPay]同段内容[/ttPay] 尾巴';
    expect(listSource(body, 0)).toBe('正文 同段内容 尾巴');
    const summary = summaryOf(body, 0);
    expect(summary).toContain('同段内容');
    expect(summary).not.toContain('ttPay');
  });

  it('纯文本兜底：未闭合标记（摘要被 300 字截断）从标记处删到结尾', () => {
    expect(redactPaidPlain('前文 [ttPay]付费段被截断没有闭合')).toBe('前文 ');
    expect(redactPaidPlain('a [ttPay]x[/ttPay] b')).toBe('a  b');
  });

  it('占位说明替代空摘要', () => {
    const summary = summaryOf('[ttPay]只有付费内容[/ttPay]', 1);
    expect(summary).toBe('（付费内容，购买后可见）');
  });

  it('既有工具函数口径不变', () => {
    expect(redactPaidBlocks('a[ttPay]b[/ttPay]c', true)).toBe('a[ttPay][/ttPay]c');
    expect(stripPaidMarkers('[ttPay]x[/ttPay]')).toBe('x');
    expect(extractSummary('<p>hi</p>')).toBe('hi');
  });
});
