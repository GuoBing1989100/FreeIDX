/**
 * HTTP 邮件 API 通道（§11.3 唯一的投递通道）。
 *
 * 为什么只走它：SMTP 依赖 `cloudflare:sockets` 的出站 TCP，而部分 Worker 出站环境会把
 * 到邮件服务器的 TCP 连接判定为「TCP Loop」直接拒绝（DNS 正常、465/587 均失败，与授权码无关）。
 * 这类环境里只有 `fetch`（443/HTTPS）可用，因此投递统一改走服务商的 REST API。
 *
 * 支持的服务商（都是「POST 一段 JSON + 一个 Key」的最简形态）：
 *  - resend   https://api.resend.com/emails            Authorization: Bearer
 *  - sendgrid https://api.sendgrid.com/v3/mail/send    Authorization: Bearer
 *  - brevo    https://api.brevo.com/v3/smtp/email      api-key
 *  - mailjet  https://api.mailjet.com/v3.1/send        Basic（APIKey:SecretKey 双凭证）
 *  - plunk    https://api.useplunk.com/v1/send         Authorization: Bearer
 *  - aliyun   阿里云邮件推送 SingleSendMail（RPC 表单 + HMAC-SHA1 签名，AccessKeyId:AccessKeySecret）
 *  - custom   自建/其他中转（POST JSON {from,to,subject,text}，Authorization: Bearer）
 *
 * 约束：from 必须是**在服务商侧已验证**的地址（自有域名最佳）；`@qq.com` 这类你无法验证的
 * 邮箱多数服务商会拒收（403/422），面板会把服务商返回的原文透出来。
 */

/** 支持的 HTTP 服务商标识 */
export const HTTP_PROVIDERS = [
  'resend',
  'sendgrid',
  'brevo',
  'postmark',
  'mailersend',
  'mailgun',
  'smtp2go',
  'aliyun',
  'mailjet',
  'plunk',
  'custom',
] as const;
export type HttpProvider = (typeof HTTP_PROVIDERS)[number];

/** 必须在后台「接口地址」里填 url 的服务商：custom 填完整接口，mailgun 填账号 v3 域名基址 */
export const URL_PROVIDERS = new Set<HttpProvider>(['custom', 'mailgun']);

/** 需要「ID:Secret」双凭证的服务商（后台 Key 一栏按 `AccessKeyId:AccessKeySecret` 填） */
export const DUAL_KEY_PROVIDERS = new Set<HttpProvider>(['aliyun', 'mailjet']);

/** 拆双凭证：只认第一个冒号，Secret 里允许出现冒号（阿里云 Secret 不会，但别自找麻烦） */
export function splitDualKey(key: string): { id: string; secret: string } | null {
  const i = key.indexOf(':');
  if (i <= 0 || i === key.length - 1) return null;
  return { id: key.slice(0, i).trim(), secret: key.slice(i + 1).trim() };
}

export interface HttpMailConfig {
  provider: HttpProvider;
  /** 发件地址（服务商侧已验证） */
  from: string;
  /** provider=custom（完整接口）或 mailgun（账号里 v3 域名基址）时的接口地址（https） */
  url?: string;
}

export interface HttpMailRequest {
  url: string;
  headers: Record<string, string>;
  body: unknown;
  /** 表单编码体（Mailgun 只吃 form/multipart）；给了它就忽略 body，改发 x-www-form-urlencoded */
  form?: Record<string, string>;
}

/** 请求超时（单次 API 调用） */
const HTTP_TIMEOUT = 15_000;
/** 错误原文截断长度（落到 kv 与面板，避免服务商返回大段 HTML 撑爆） */
const ERR_MAX = 300;

/**
 * 双凭证取用：缺失冒号时明确报「凭证格式」而不是发出去等 401/签名错，
 * 后台会把这条原文直接显示给管理员（stage=config，不消耗每日额度）。
 */
function dualOf(key: string): { id: string; secret: string } {
  const pair = splitDualKey(key);
  if (!pair) throw new HttpSendError('credential must be "id:secret"', 'config');
  return pair;
}

/** 阿里云 RPC 签名用的 RFC3986 编码（encodeURIComponent 不转 !'()* 与空格，这里补齐） */
function pe(v: string): string {
  return encodeURIComponent(v).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/**
 * 阿里云 API 签名（HMAC-SHA1）：
 * StringToSign = `POST&%2F&` + pe(按 key 字典序拼接的 `k=pe(v)` 串)，密钥是 `AccessKeySecret&`。
 * 签名自身不参与 StringToSign（否则自证循环），只在最后追加进表单。
 */
async function aliyunSign(secret: string, params: Record<string, string>): Promise<string> {
  const canonical = Object.keys(params)
    .sort()
    .map((k) => `${pe(k)}=${pe(params[k] ?? '')}`)
    .join('&');
  const toSign = `POST&${pe('/')}&${pe(canonical)}`;
  const enc = new TextEncoder();
  const ck = await crypto.subtle.importKey(
    'raw',
    enc.encode(`${secret}&`),
    { name: 'HMAC', hash: 'SHA-1' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', ck, enc.encode(toSign));
  let bin = '';
  for (const b of new Uint8Array(sig)) bin += String.fromCharCode(b);
  return btoa(bin);
}

/**
 * 按服务商组装请求（无副作用，便于单测）。
 * 阿里云要现算 HMAC 签名（WebCrypto 只有异步接口），所以这里是 async。
 */
export async function buildHttpMailRequest(
  cfg: HttpMailConfig,
  key: string,
  to: string,
  subject: string,
  text: string,
  html = '',
  /** 阿里云签名用的时间戳/随机串（测试注入固定值；运行时不传即现取） */
  sign?: { timestamp?: string; nonce?: string },
): Promise<HttpMailRequest> {
  switch (cfg.provider) {
    case 'resend':
      return {
        url: 'https://api.resend.com/emails',
        headers: { authorization: `Bearer ${key}` },
        body: { from: cfg.from, to: [to], subject, text, ...(html ? { html } : {}) },
      };
    case 'sendgrid':
      return {
        url: 'https://api.sendgrid.com/v3/mail/send',
        headers: { authorization: `Bearer ${key}` },
        body: {
          personalizations: [{ to: [{ email: to }] }],
          from: { email: cfg.from },
          subject,
          /* SendGrid 要求正文按 part 排列：纯文本在前、HTML 在后（后者是客户端优先显示的一份） */
          content: [
            { type: 'text/plain', value: text },
            ...(html ? [{ type: 'text/html', value: html }] : []),
          ],
        },
      };
    case 'brevo':
      return {
        url: 'https://api.brevo.com/v3/smtp/email',
        headers: { 'api-key': key },
        body: {
          sender: { email: cfg.from },
          to: [{ email: to }],
          subject,
          textContent: text,
          ...(html ? { htmlContent: html } : {}),
        },
      };
    case 'postmark':
      return {
        url: 'https://api.postmarkapp.com/email',
        /* Postmark 用自定义头而不是 Authorization，写错就是 401 且错误码不提头名 */
        headers: { 'x-postmark-server-token': key },
        body: { From: cfg.from, To: to, Subject: subject, TextBody: text, ...(html ? { HtmlBody: html } : {}) },
      };
    case 'mailersend':
      return {
        url: 'https://api.mailersend.com/v1/email',
        headers: { authorization: `Bearer ${key}` },
        body: { from: { email: cfg.from }, to: [{ email: to }], subject, text, ...(html ? { html } : {}) },
      };
    case 'mailgun':
      /* 账号域名在 url 里（后台按 https://api.mailgun.net/v3/<your-domain> 填），此处只拼 /messages。
         鉴权是 HTTP Basic：用户名固定 api，密码是 key（private API key 才是这个形态）。 */
      return {
        url: `${(cfg.url ?? '').replace(/\/+$/, '')}/messages`,
        headers: { authorization: `Basic ${btoa(`api:${key}`)}` },
        body: null,
        form: { from: cfg.from, to, subject, text, ...(html ? { html } : {}) },
      };
    case 'smtp2go':
      return {
        /* SMTP2GO 的 key 走 JSON 体里的 api_key（不是头），放头里会被当成未授权 */
        url: 'https://api.smtp2go.com/v3/email/send',
        headers: {},
        body: { api_key: key, sender: cfg.from, to: [to], subject, text_body: text, ...(html ? { html_body: html } : {}) },
      };
    case 'mailjet':
      /* Mailjet 同账号两把钥匙：API Key 当用户名、Secret Key 当密码（单填只会 401） */
      return {
        url: 'https://api.mailjet.com/v3.1/send',
        headers: { authorization: `Basic ${btoa(`${dualOf(key).id}:${dualOf(key).secret}`)}` },
        body: {
          Messages: [
            {
              From: { Email: cfg.from },
              To: [{ Email: to }],
              Subject: subject,
              TextPart: text,
              ...(html ? { HTMLPart: html } : {}),
            },
          ],
        },
      };
    case 'plunk':
      /* Plunk 只吃 HTML 体：没有 html 时把纯文本塞进 body，至少内容不丢 */
      return {
        url: 'https://api.useplunk.com/v1/send',
        headers: { authorization: `Bearer ${key}` },
        body: { to, subject, body: html || text },
      };
    case 'aliyun': {
      /* 阿里云邮件推送走 RPC 风格：全部参数（含签名）放在表单体里，签名用 HMAC-SHA1。
         这套签名只对「排序 + RFC3986 编码 + POST&%2F&」敏感，错一半就报 SignatureDoesNotMatch。 */
      const { id, secret } = dualOf(key);
      const params: Record<string, string> = {
        AccessKeyId: id,
        Action: 'SingleSendMail',
        AccountName: cfg.from,
        AddressType: '1',
        ReplyToAddress: 'false',
        ToAddress: to,
        Subject: subject,
        TextBody: text,
        ...(html ? { HtmlBody: html } : {}),
        Format: 'JSON',
        SignatureMethod: 'HMAC-SHA1',
        SignatureVersion: '1.0',
        SignatureNonce: sign?.nonce ?? crypto.randomUUID(),
        Timestamp: sign?.timestamp ?? new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
        Version: '2015-11-23',
      };
      params.Signature = await aliyunSign(secret, params);
      return { url: 'https://dm.aliyuncs.com/', headers: {}, body: null, form: params };
    }
    case 'custom':
      return {
        url: cfg.url ?? '',
        headers: { authorization: `Bearer ${key}` },
        body: { from: cfg.from, to, subject, text, ...(html ? { html } : {}) },
      };
  }
}

/**
 * 从失败响应里抠出可读原因：不同服务商的错误结构不同
 * （resend: {message} / sendgrid: {errors:[{message}]} / brevo: {message} / 网关: 纯文本）。
 */
export function httpErrorDetail(status: number, raw: string): string {
  const text = raw.trim();
  let detail = text;
  try {
    const j = JSON.parse(text) as Record<string, unknown>;
    const errors = j.errors as { message?: string }[] | undefined;
    detail =
      (typeof j.message === 'string' && j.message) ||
      (typeof j.error === 'string' && j.error) ||
      (Array.isArray(errors) && errors[0]?.message) ||
      (typeof j.detail === 'string' && j.detail) ||
      text;
  } catch {
    /* 非 JSON：原样使用 */
  }
  const one = String(detail).replace(/\s+/g, ' ').trim().slice(0, ERR_MAX);
  return one ? `HTTP ${status}: ${one}` : `HTTP ${status}`;
}

/** 失败阶段：config=配置不全 / http=服务商明确拒绝 / rate-limit=限流 / timeout|network=结果未知 */
export type HttpFailStage = 'config' | 'http' | 'rate-limit' | 'timeout' | 'network';

/**
 * 投递失败（含阶段与「是否可能已被受理」）。
 *
 * `ambiguous` 是账号池 failover 的判据：服务商明确回 4xx/5xx 说明**没有受理**，换下一个账号重发是安全的；
 * 而超时/网络中断时请求可能已经进了对方的队列，此时换号重发会让收件人收到两封，
 * 所以这类失败只记账、不再换号（对应 SMTP 时代「DATA 后 250 之前/之后」的同一类问题）。
 */
export class HttpSendError extends Error {
  constructor(
    message: string,
    readonly stage: HttpFailStage,
    /** 服务商 HTTP 状态码（网络层失败无此值） */
    readonly status?: number,
    /** true = 结果未知，禁止换号重发 */
    readonly ambiguous = false,
  ) {
    super(message);
    this.name = 'HttpSendError';
  }
}

/**
 * 经 HTTP API 投递一封邮件（text 必填，html 可选：服务商侧作为 alternative part 附带）；失败抛错（原因含服务商原文），由上层判失败与展示。
 * 成功判定：HTTP 2xx（各服务商的受理码 200/201/202 均在此范围）。
 */
export async function sendViaHttp(
  cfg: HttpMailConfig,
  key: string,
  to: string,
  subject: string,
  text: string,
  html = '',
): Promise<void> {
  const req = await buildHttpMailRequest(cfg, key, to, subject, text, html);
  if (!req.url) throw new HttpSendError('HTTP endpoint missing', 'config');
  /* 表单型服务商（Mailgun / 阿里云）与 JSON 型分流：编码方式由服务商决定，不能统一 JSON.stringify。
     阿里云按 RFC3986 校验签名，body 必须用同一个 pe() 编码（URLSearchParams 会把 * 漏成原字符、
     空格编成 +，签名与实际参数对不上就直接 SignatureNotMatch），Mailgun 也接受这一编码。 */
  const form = req.form;
  const payload = form
    ? Object.keys(form)
        .map((k) => `${pe(k)}=${pe(form[k] ?? '')}`)
        .join('&')
    : JSON.stringify(req.body);
  const contentType = form ? 'application/x-www-form-urlencoded' : 'application/json';
  let res: Response;
  try {
    res = await fetch(req.url, {
      method: 'POST',
      headers: { 'content-type': contentType, accept: 'application/json', ...req.headers },
      body: payload,
      signal: AbortSignal.timeout(HTTP_TIMEOUT),
    });
  } catch (e) {
    // fetch 抛错 = 没拿到任何 HTTP 响应：请求可能已到达服务商（超时）也可能根本没出网。
    // 两种情况都无法确认未被受理，按「结果未知」处理，绝不换号重发。
    const name = e instanceof Error ? e.name : '';
    const msg = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
    throw new HttpSendError(msg, name === 'TimeoutError' ? 'timeout' : 'network', undefined, true);
  }
  if (res.ok) return;
  const raw = await res.text().catch(() => '');
  const detail = httpErrorDetail(res.status, raw);
  // 429 是限流：明确没受理，换下一个账号立刻能发；其余 4xx/5xx 同样视为未受理。
  throw new HttpSendError(detail, res.status === 429 ? 'rate-limit' : 'http', res.status);
}
