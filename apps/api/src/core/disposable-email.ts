/**
 * 一次性（临时）邮箱域名黑名单：注册时拦掉「收得到验证码但记不住」的临时邮箱。
 * 邮箱验证只能证明「这个地址能收信」，而临时邮箱恰好也能收 —— 2027-01-01 那个广告号
 * 就是用 celebgp.com 这类临时域注册的，所以域名黑名单必须与邮箱验证叠加。
 *
 * 命中口径：域名 == 列表项，或域名以 `.列表项` 结尾（覆盖 mail.xxx.com 这类子域）。
 * 站内自定义域名存在 kv setting.email_block_domains（后台一行一个），与内置表合并生效。
 */
export const DISPOSABLE_EMAIL_DOMAINS: readonly string[] = [
  '10minutemail.com',
  '10minutemail.net',
  '20minutemail.com',
  '33mail.com',
  'anonbox.net',
  'byom.de',
  'celebgp.com',
  'discard.email',
  'dispostable.com',
  'dropmail.me',
  'emailondeck.com',
  'emailtemporario.com.br',
  'fakeinbox.com',
  'fakemail.net',
  'getairmail.com',
  'getnada.com',
  'grr.la',
  'guerrillamail.com',
  'guerrillamail.de',
  'guerrillamail.net',
  'incognitomail.com',
  'inboxkitten.com',
  'jetable.org',
  'linshiyouxiang.net',
  'mailcatch.com',
  'maildrop.cc',
  'mailinator.com',
  'mailnesia.com',
  'mailnull.com',
  'mailsac.com',
  'mintemail.com',
  'moakt.com',
  'mohmal.com',
  'mvrht.net',
  'mytrashmail.com',
  'nada.email',
  'sharklasers.com',
  'spam4.me',
  'spamgourmet.com',
  'temp-mail.io',
  'temp-mail.org',
  'tempail.com',
  'tempinbox.com',
  'tempmail.com',
  'tempmail.dev',
  'tempmail.email',
  'tempmailo.com',
  'throwawaymail.com',
  'trashmail.com',
  'wegwerfemail.de',
  'yopmail.com',
  'yopmail.fr',
  'yopmail.net',
  'zoho.invalid',
];

/** 后台文本域 → 域名集合（按行/逗号/空格切分，小写去空去重；非域名形态的项丢弃） */
export function parseDomains(raw: string | undefined): string[] {
  const tmp = String(raw ?? '')
    .toLowerCase()
    .split(/[\s,;]+/)
    .map((x) => x.trim().replace(/^@/, ''))
    .filter((x) => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(x));
  return [...new Set(tmp)];
}

/**
 * 是否为一次性邮箱域名。`extra` 为后台自定义清单（已解析或原文均可）。
 * 只读入、无副作用，注册链路在最前面调用一次即可。
 */
export function isDisposableEmail(email: string, extra?: string | readonly string[]): boolean {
  const at = email.lastIndexOf('@');
  if (at < 0) return false;
  const domain = email.slice(at + 1).trim().toLowerCase();
  if (!domain) return false;
  const custom = typeof extra === 'string' || extra === undefined ? parseDomains(extra) : extra;
  const hit = (list: readonly string[]): boolean =>
    list.some((d) => domain === d || domain.endsWith('.' + d));
  return hit(DISPOSABLE_EMAIL_DOMAINS) || hit(custom);
}
