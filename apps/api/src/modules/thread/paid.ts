/**
 * 付费主题口径（唯一实现，§15.1 付费墙）。
 *
 * 背景：同一个问题「这帖要不要先付钱」曾在三处各写一份判断——
 *   1. 主题详情 `thread/routes.ts`：`content_buy>0 && (正文有 [ttPay] 段 || 首帖带附件)`
 *   2. 附件闸门 `attach/routes.ts`：只看 `content_buy>0`
 *   3. SEO 预渲染 `seo/core.ts`：只看 `content_buy>0` 就脱敏正文
 * 两处口径一漂移，就会出现「详情认为免费（正文全给、不画支付入口），附件却拒绝下载」的死锁：
 * 2026-11 的「海南PHP」帖（content_buy=10、正文纯代码、附件挂在首帖）就是这么坏掉的。
 * 更隐蔽的残留：附件挂在**非首帖楼层**时，详情侧只看首帖附件数 → 仍判免费，附件侧照样拦。
 *
 * 因此这里把「收费载体」定义收敛成一句话：
 *   付费主题 = content_buy > 0，且存在至少一个收费载体（正文 [ttPay] 隐藏段，或主题内任意附件）。
 * 没有载体时 content_buy 只是一段没人付费的配置，任何地方都不该因此拦人（也不该画支付按钮）。
 */

/** 正文隐藏段标记（`[ttPay]...[/ttPay]`，大小写不敏感，可跨行） */
export const PAY_BLOCK_RE = /\[ttPay\][\s\S]*?\[\/ttPay\]/i;

/** 文本里是否含 [ttPay] 隐藏段 */
export function hasPayBlock(text: string | null | undefined): boolean {
  return PAY_BLOCK_RE.test(String(text ?? ''));
}

export interface PaidThreadFacts {
  /** bbs_thread.content_buy（0 = 免费帖） */
  contentBuy: number | string | null | undefined;
  /** 首帖正文是否含 [ttPay] 段 */
  hasPayBlock: boolean;
  /**
   * 主题附件数：首帖附件数与 `bbs_thread.files + bbs_thread.images` 取较大值。
   * 前者覆盖「第 1 页能看到首帖」的常见情况，后者是主题级累计（含非首帖楼层附件），
   * 两者取大才不会漏掉「附件挂在二楼」的帖子。
   */
  attachCount: number | string | null | undefined;
}

/** 是否需要购买：付费主题且至少有一个收费载体 */
export function needsPurchase(f: PaidThreadFacts): boolean {
  const buy = Number(f.contentBuy ?? 0);
  if (!Number.isFinite(buy) || buy <= 0) return false;
  if (f.hasPayBlock) return true;
  const attach = Number(f.attachCount ?? 0);
  return Number.isFinite(attach) && attach > 0;
}
