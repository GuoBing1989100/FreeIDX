/**
 * 一次性（临时）邮箱识别：注册 / 发验证码时拦掉「收得到验证码但记不住」的临时邮箱。
 * 邮箱验证只能证明「这个地址能收信」，而临时邮箱恰好也能收 —— 2027-01-01 那个广告号
 * 就是用 celebgp.com 这类临时域注册的，所以域名黑名单必须与邮箱验证叠加。
 *
 * 三道判定（按优先级，命中即拒）：
 *  1. 白名单：主流邮箱在名单里出现即放行，防止关键词规则误伤（template.com / gmx.net ...）
 *  2. 域名名单：内置 DISPOSABLE_EMAIL_DOMAINS + 后台 kv setting.email_block_domains
 *  3. 关键词启发式：域名里带 temp/trash/yop/mailinator 等词段 —— 新站天天冒，靠名单永远追不上
 *
 * 命中口径：域名 == 列表项，或域名以 `.列表项` 结尾（覆盖 mail.yopmail.com 这类子域）。
 * 只做域名判断，不看本地部分：`rand@qq.com` 是正常用户，`realname@yopmail.com` 才是要拦的。
 */

/** 内置临时邮箱域名（国际主流 + 中文临时邮箱站） */
export const DISPOSABLE_EMAIL_DOMAINS: readonly string[] = [
  // —— 国际主流 ——
  '10mail.org',
  '10minutemail.co.uk',
  '10minutemail.com',
  '10minutemail.de',
  '10minutemail.net',
  '10minutemail.org',
  '20minutemail.com',
  '20minutemail.it',
  '30minutemail.com',
  '33mail.com',
  'anonbox.net',
  'binkmail.com',
  'bobmail.info',
  'burner.kiwi',
  'burnermail.io',
  'byom.de',
  'cool.fr.nf',
  'discard.email',
  'discardmail.com',
  'discardmail.de',
  'dispostable.com',
  'dropmail.me',
  'emailondeck.com',
  'emailtemporario.com.br',
  'fake-mail.net',
  'fakeinbox.com',
  'fakemail.net',
  'fexpost.com',
  'fexbox.org',
  'fexbox.ru',
  'generator.email',
  'getairmail.com',
  'getnada.com',
  'grr.la',
  'guerrillamail.biz',
  'guerrillamail.com',
  'guerrillamail.de',
  'guerrillamail.net',
  'guerrillamail.org',
  'guerrillamailblock.com',
  'harakirimail.com',
  'incognitomail.com',
  'inboxkitten.com',
  'jetable.fr.nf',
  'jetable.net',
  'jetable.org',
  'luxusmail.org',
  'mail-temp.com',
  'mail-temp.net',
  'mail.gw',
  'mail.tm',
  'mail7.io',
  'mailboxy.fun',
  'mailcatch.com',
  'maildrop.cc',
  'maildu.de',
  'mailinator.com',
  'mailinator.net',
  'mailinator.org',
  'mailinator2.com',
  'mailinater.com',
  'mailmetrash.com',
  'mailmoat.com',
  'mailnesia.com',
  'mailnull.com',
  'mailsac.com',
  'mailtemp.top',
  'megamail.pt',
  'mintemail.com',
  'moakt.com',
  'mohmal.com',
  'mohmal.im',
  'mvrht.net',
  'mytemp.email',
  'mytempmail.com',
  'nada.email',
  'nomail.xl.cx',
  'nospam.ze.tc',
  'pokemail.net',
  'sharklasers.com',
  'snapmail.cc',
  'sogetthis.com',
  'spam.la',
  'spam4.me',
  'spamavert.com',
  'spambog.com',
  'spambox.us',
  'spamex.com',
  'spamfree24.org',
  'spamgourmet.com',
  'spamgourmet.net',
  'spamgourmet.org',
  'temp-mail.de',
  'temp-mail.io',
  'temp-mail.org',
  'temp-mail.plus',
  'tempail.com',
  'tempemail.co',
  'tempemail.com',
  'tempemail.net',
  'tempinbox.co.uk',
  'tempinbox.com',
  'tempmail.com',
  'tempmail.de',
  'tempmail.dev',
  'tempmail.email',
  'tempmail.net',
  'tempmail.org',
  'tempmail.plus',
  'tempmailo.com',
  'tempr.email',
  'temps-mail.com',
  'tempsky.com',
  'throwaway.email',
  'throwawaymail.com',
  'tmpmail.net',
  'tmpmail.org',
  'trash-mail.at',
  'trash-mail.com',
  'trash-mail.de',
  'trash-mail.net',
  'trash-mail.ws',
  'trashmail.at',
  'trashmail.com',
  'trashmail.de',
  'trashmail.me',
  'trashmail.net',
  'trashmail.org',
  'trashmail.ws',
  'trbvm.com',
  'veryrealemail.com',
  'vomoto.com',
  'wegwerfadresse.de',
  'wegwerfemail.de',
  'wegwerfmail.de',
  'wegwerfmail.net',
  'wegwerfmail.org',
  'yopmail.com',
  'yopmail.fr',
  'yopmail.net',
  'yopmail.org',
  '0-mail.com',
  'anonmails.de',
  'antichef.com',
  'boun.cr',
  'bugmenot.com',
  'bumpymail.com',
  'clrmail.com',
  'deadaddress.com',
  'despam.it',
  'devnullmail.com',
  'dingbone.com',
  'disposableaddress.com',
  'disposableinbox.com',
  'dispose.it',
  'dodgeit.com',
  'dodgemail.de',
  'e4ward.com',
  'emailinfive.com',
  'emailsensei.com',
  'emailtmp.com',
  'emailwarden.com',
  'enterto.com',
  'ephemail.net',
  'etranquil.com',
  'etranquil.net',
  'explodemail.com',
  'filzmail.com',
  'fleckens.hu',
  'gishpuppy.com',
  'great-host.in',
  'haltospam.com',
  'hotpop.com',
  'ieatspam.eu',
  'imails.info',
  'inboxalias.com',
  'incognitomail.net',
  'incognitomail.org',
  'ipoo.org',
  'kasmail.com',
  'klassmaster.com',
  'klzlk.com',
  'koszmail.pl',
  'kurzepost.de',
  'letthemeatspam.com',
  'lhsdv.com',
  'link2mail.net',
  'litedrop.com',
  'lookugly.com',
  'lortemail.dk',
  'maboard.com',
  'mail-temporaire.fr',
  'mailbidon.com',
  'mailblocks.com',
  'mailbucket.org',
  'maildx.com',
  'maileater.com',
  'mailexpire.com',
  'mailforspam.com',
  'mailimate.com',
  'mailin8r.com',
  'mailismagic.com',
  'mailnator.com',
  'mailorg.org',
  'mailscrap.com',
  'mailsiphon.com',
  'mailslite.com',
  'mailzilla.com',
  'mailzilla.org',
  'mbx.cc',
  'meltmail.com',
  'messagebeamer.de',
  'mierdamail.com',
  'moncourrier.fr.nf',
  'monemail.fr.nf',
  'monmail.fr.nf',
  'mt2009.com',
  'mycleaninbox.net',
  'nepwk.com',
  'nervmich.net',
  'nervtmich.net',
  'netmails.com',
  'netmails.net',
  'neverbox.com',
  'noclickemail.com',
  'nogmailspam.info',
  'nomail.pw',
  'nospamfor.us',
  'nospammail.net',
  'objectmail.com',
  'obobbo.com',
  'oneoffemail.com',
  'onewaymail.com',
  'otherinbox.com',
  'owlpic.com',
  'pancakemail.com',
  'pookmail.com',
  'proxymail.eu',
  'quickinbox.com',
  'rcpt.at',
  'recursor.net',
  'rppkn.com',
  'rtrtr.com',
  's0ny.net',
  'safersignup.de',
  'safetymail.info',
  'sandelf.de',
  'saynotospams.com',
  'selfdestructingmail.com',
  'sendspamhere.com',
  'shiftmail.com',
  'shortmail.net',
  'skeefmail.com',
  'slaskpost.se',
  'slopsbox.com',
  'smellfear.com',
  'snakemail.com',
  'sneakemail.com',
  'sofort-mail.de',
  'spambob.com',
  'spambob.net',
  'spambob.org',
  'spamday.com',
  'spamherelots.com',
  'spamhereplease.com',
  'spamhole.com',
  'spamify.com',
  'spaminator.de',
  'spamkill.info',
  'spaml.com',
  'spammotel.com',
  'spamobox.com',
  'spamoff.de',
  'spamsalad.in',
  'spamslicer.com',
  'spamspot.com',
  'spamthis.co.uk',
  'spamthisplease.com',
  'spamtroll.net',
  'supergreatmail.com',
  'suremail.info',
  'teleworm.com',
  'teleworm.us',
  'tempalias.com',
  'tempemail.biz',
  'temporaryemail.net',
  'temporaryinbox.com',
  'thankyou2010.com',
  'thisisnotmyrealemail.com',
  'throwam.com',
  'tmailinator.com',
  'tradermail.info',
  'trash2009.com',
  'trashdevil.com',
  'trashemail.de',
  'trashmailer.com',
  'trashymail.com',
  'trashymail.net',
  'trialmail.de',
  'turual.com',
  'twinmail.de',
  'tyldd.com',
  'uggsrock.com',
  'venompen.com',
  'viditag.com',
  'vsimcard.com',
  'vubby.com',
  'webemail.me',
  'wh4f.org',
  'whyspam.me',
  'willselfdestruct.com',
  'wuzup.net',
  'xagloo.com',
  'xemaps.com',
  'xents.com',
  'xmaily.com',
  'yep.it',
  'yogamaven.com',
  'yuurok.com',
  'zehnminutenmail.de',
  'zippymail.info',
  'zoaxe.com',
  'zoemail.org',
  // —— 中文 / 国内临时邮箱站 ——
  '24mail.chacuo.net',
  'bccto.me',
  'celebgp.com',
  'chacuo.net',
  'emailfake.com',
  'emlhub.com',
  'emlpro.com',
  'emltmp.com',
  'linshi-email.com',
  'linshi.email',
  'linshiyou.com',
  'linshiyouxiang.com',
  'linshiyouxiang.net',
  'mailto.plus',
  'zoho.invalid',
];

/**
 * 永不拦截的主流邮箱（含常见别名）：白名单优先于名单与关键词，
 * 否则 `template.com`、`gmx.net` 这类正常域名会被关键词规则误毙。
 */
export const EMAIL_DOMAIN_WHITELIST: readonly string[] = [
  '126.com',
  '139.com',
  '163.com',
  '189.cn',
  '21cn.com',
  'aol.com',
  'aliyun.com',
  'daum.net',
  'fastmail.com',
  'foxmail.com',
  'gmail.com',
  'gmx.com',
  'gmx.de',
  'gmx.net',
  'googlemail.com',
  'hanmail.net',
  'hey.com',
  'hotmail.co.uk',
  'hotmail.com',
  'hotmail.de',
  'hotmail.fr',
  'hotmail.it',
  'icloud.com',
  'kakao.com',
  'live.com',
  'live.cn',
  'mac.com',
  'mail.com',
  'mail.ru',
  'mailbox.org',
  'me.com',
  'msn.com',
  'naver.com',
  'outlook.com',
  'outlook.de',
  'outlook.jp',
  'pm.me',
  'posteo.de',
  'proton.me',
  'protonmail.com',
  'qq.com',
  'sina.com',
  'sina.cn',
  'sohu.com',
  'tuta.io',
  'tutanota.com',
  'yahoo.co.jp',
  'yahoo.co.uk',
  'yahoo.com',
  'yahoo.com.cn',
  'yandex.com',
  'yandex.ru',
  'yeah.net',
  'zoho.com',
];

/**
 * 关键词启发式：只匹配「一个完整的域名段」（按点切分后逐段比对）。
 *  1. KW_EXACT —— 段名完全等于短词（temp / spam / fake ...）：短词做前缀会误伤
 *     template.com、contestmail.com，故只允许整段命中
 *  2. KW_PREFIX —— 段名以这些词根开头即命中（tempmail / mailinator / yopmail ...）：
 *     这些词本身够独特，正常品牌不会拿它当域名段
 */
const KW_EXACT: readonly string[] = [
  'burner',
  'chacuo',
  'disposable',
  'dropmail',
  'fake',
  'fakemail',
  'junk',
  'linshi',
  'mailinator',
  'mohmal',
  'nada',
  'spam',
  'temp',
  'temps',
  'throwaway',
  'tmp',
  'trash',
  'yop',
  'yopmail',
];

const KW_PREFIX: readonly string[] = [
  '10min',
  '20min',
  '24mail',
  '30min',
  'anonbox',
  'byom',
  'discardmail',
  'dispostable',
  'emailondeck',
  'fake-mail',
  'fakemail',
  'getnada',
  'guerrilla',
  'harakirimail',
  'inboxkitten',
  'linshi',
  'luxusmail',
  'mailcatch',
  'mailinator',
  'maildrop',
  'mailnesia',
  'mailnull',
  'mailsac',
  'mailslurp',
  'mailtemp',
  'moakt',
  'mvrht',
  'sharklasers',
  'spam4',
  'spamgourmet',
  'tempmail',
  'temp-mail',
  'tempail',
  'tempinbox',
  'tempr',
  'tempsky',
  'throwaway',
  'tmpmail',
  'trashmail',
  'trash-mail',
  'wegwerf',
  'yopmail',
];

/** 后台自定义黑名单的条数上限（整份公开黑名单 ~8000 条，留一半余量够用且不会撑爆 kv 单值） */
export const MAX_BLOCK_DOMAINS = 5000;

/** 后台文本域 → 域名数组（按行/逗号/分号/空格切分，小写去空去重；非域名形态的项丢弃） */
export function parseDomains(raw: string | undefined): string[] {
  const tmp = String(raw ?? '')
    .toLowerCase()
    .split(/[\s,;]+/)
    .map((x) =>
      x
        .trim()
        .replace(/^@/, '')
        /* 允许直接粘「*.domain.com」或「http://domain.com/xxx」这类从别处抄来的形态 */
        .replace(/^\*\./, '')
        .replace(/^https?:\/\//, '')
        .replace(/\/.*$/, '')
        .replace(/\.$/, ''),
    )
    .filter((x) => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(x));
  return [...new Set(tmp)];
}

/**
 * 解析结果按原文缓存（单 isolate 最多一条）：后台自定义清单可能一整份贴进来（数千条），
 * 而注册/发码每次请求都要判定一次，不缓存就是每个请求白跑几千次正则。
 * 纯函数结果 ⇒ 按原文做 key 是安全的。
 */
let memoRaw: string | null = null;
let memoList: readonly string[] = [];
function parseDomainsMemo(raw: string): readonly string[] {
  if (raw !== memoRaw) {
    memoRaw = raw;
    memoList = parseDomains(raw);
  }
  return memoList;
}

/** 域名归一化：取 @ 之后、小写、去尾部点（`a@YOPMAIL.com.` 也要能拦） */
function domainOf(email: string): string {
  const at = email.lastIndexOf('@');
  if (at < 0) return '';
  return email
    .slice(at + 1)
    .trim()
    .toLowerCase()
    .replace(/\.+$/, '');
}

/** 后缀匹配：相等或以 `.x` 结尾（覆盖子域） */
function suffixHit(domain: string, list: readonly string[]): string | null {
  for (const d of list) {
    if (domain === d || domain.endsWith('.' + d)) return d;
  }
  return null;
}

/** 关键词命中：逐段比对（见 KW_EXACT / KW_PREFIX 注释） */
function keywordHit(domain: string): string | null {
  for (const label of domain.split('.')) {
    if (KW_EXACT.includes(label)) return label;
    for (const kw of KW_PREFIX) {
      if (label.startsWith(kw)) return kw;
    }
  }
  return null;
}

export interface DisposableHit {
  /** 归一化后的域名（统计表按这个聚合） */
  domain: string;
  /** list = 名单命中；keyword = 关键词命中 */
  reason: 'list' | 'keyword';
  /** 命中的名单项或关键词，便于后台判断该往黑名单补什么 */
  pattern: string;
}

/**
 * 一次性邮箱判定：命中返回命中详情（用于统计），未命中返回 null。
 * 纯函数、无副作用；`extra` 是后台自定义清单（已解析的数组或原文均可）。
 */
export function disposableHit(email: string, extra?: string | readonly string[]): DisposableHit | null {
  const domain = domainOf(email);
  if (!domain) return null;
  if (suffixHit(domain, EMAIL_DOMAIN_WHITELIST)) return null;

  const custom =
    typeof extra === 'string' ? parseDomainsMemo(extra) : (extra ?? []);
  const byList = suffixHit(domain, DISPOSABLE_EMAIL_DOMAINS) ?? suffixHit(domain, custom);
  if (byList) return { domain, reason: 'list', pattern: byList };

  const byKw = keywordHit(domain);
  if (byKw) return { domain, reason: 'keyword', pattern: byKw };
  return null;
}

/** 是否一次性邮箱（调用方不关心命中原因的场合用这个） */
export function isDisposableEmail(email: string, extra?: string | readonly string[]): boolean {
  return disposableHit(email, extra) !== null;
}
