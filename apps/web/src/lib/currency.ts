/**
 * 展示层币种品牌化（v10）。
 * 站内 rmbs / CNY 体系在 UI 统一显示为「狗币 / Dog Coin」；
 * 仅做显示映射，不改变 currency 字段、price_cents、支付通道与真实结算币种（CNY 仍用于支付结算）。
 * 未知币种（如 USD）原样返回；空值回退到狗币标签。
 */
const DOG_CURRENCY_RE = /^(CNY|RMB|¥|人民币|人民幣|软妹币|軟妹幣)$/i;

export function displayCurrency(currency: string | null | undefined, dogLabel: string): string {
  const c = String(currency ?? '').trim();
  if (!c) return dogLabel;
  if (DOG_CURRENCY_RE.test(c)) return dogLabel;
  return c;
}
