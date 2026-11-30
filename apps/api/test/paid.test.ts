import { describe, expect, it } from 'vitest';
import { hasPayBlock, needsPurchase } from '../src/modules/thread/paid';

/**
 * 付费口径真值表（§15.1）。
 * 这里是「要不要先付钱」的唯一实现，详情页、附件闸门、SEO 预渲染、MCP 读帖都要与它对齐——
 * 任何一处另写一套，就会出现 2026-11 那种「正文全给、附件拒绝、页面没有支付按钮」的死锁。
 */
describe('needsPurchase：付费主题与收费载体', () => {
  it('content_buy=0 → 免费帖，任何载体都不需要购买', () => {
    expect(needsPurchase({ contentBuy: 0, hasPayBlock: true, attachCount: 3 })).toBe(false);
    expect(needsPurchase({ contentBuy: undefined, hasPayBlock: true, attachCount: 1 })).toBe(false);
    expect(needsPurchase({ contentBuy: '', hasPayBlock: true, attachCount: 1 })).toBe(false);
  });

  it('content_buy>0 且有 [ttPay] 段 → 需要购买', () => {
    expect(needsPurchase({ contentBuy: 10, hasPayBlock: true, attachCount: 0 })).toBe(true);
  });

  it('content_buy>0 且只有附件 → 需要购买（「正文纯代码、卖附件」的常见形态）', () => {
    expect(needsPurchase({ contentBuy: 10, hasPayBlock: false, attachCount: 1 })).toBe(true);
  });

  it('content_buy>0 但两种载体都没有 → 不需要购买（作者没真正收费，不该拦人也不该画支付入口）', () => {
    expect(needsPurchase({ contentBuy: 10, hasPayBlock: false, attachCount: 0 })).toBe(false);
  });

  it('非法/负数 content_buy 一律按免费处理（脏数据不能让免费帖变成收费墙）', () => {
    expect(needsPurchase({ contentBuy: -5, hasPayBlock: true, attachCount: 1 })).toBe(false);
    expect(needsPurchase({ contentBuy: Number.NaN, hasPayBlock: true, attachCount: 1 })).toBe(false);
  });

  it('附件数/字符串数字的边界', () => {
    expect(needsPurchase({ contentBuy: '10', hasPayBlock: false, attachCount: '2' })).toBe(true);
    expect(needsPurchase({ contentBuy: 10, hasPayBlock: false, attachCount: '0' })).toBe(false);
    expect(needsPurchase({ contentBuy: 10, hasPayBlock: false, attachCount: null })).toBe(false);
  });
});

describe('hasPayBlock：正文隐藏段标记', () => {
  it('识别标准标记、跨行与大小写', () => {
    expect(hasPayBlock('[ttPay]内容[/ttPay]')).toBe(true);
    expect(hasPayBlock('[ttPay]\n多行\n[/ttPay]')).toBe(true);
    expect(hasPayBlock('[TTPAY]x[/TTPAY]')).toBe(true);
  });

  it('没有标记或只有半边标记 → false（半边标记由脱敏函数单独兜底）', () => {
    expect(hasPayBlock('普通正文')).toBe(false);
    expect(hasPayBlock('[ttPay]没闭合')).toBe(false);
    expect(hasPayBlock(null)).toBe(false);
    expect(hasPayBlock(undefined)).toBe(false);
  });
});
