/**
 * stripe 通道插件（T5-6，§15.5；官方外部通道之一）。
 * 纯 REST（无重 SDK）：Checkout Sessions 托管收银台 + webhook HMAC-SHA256 验签（WebCrypto 原生）。
 * 出厂 installed=1、enable=0：后台填 secretKey + webhookSecret 即热启用；未启用通道收银台自动隐藏（providerLifecycle 门控）。
 * 通道差异全部收敛在 createCheckout/verifyWebhook（+ refund/queryOrder），payment-core 不含本文件任何逻辑。
 */
import type { PayOrder, PaymentProvider, PaymentConfig, PaymentCapabilities, ProviderEvent } from '@freeidx/shared';
import type { ExtensionManifest, ExtSchema } from '@freeidx/shared';
import type { ExtensionApi, ExtensionModule } from '../../core/extensions/registry';
import { registerProvider } from '../../core/payment/registry';
import { L, t0 } from '../../core/i18n';

const CAPS: PaymentCapabilities = { currencies: ['USD', 'EUR', 'GBP', 'HKD', 'JPY', 'SGD'], modes: ['redirect'], refund: true };

const STRIPE_MANIFEST: ExtensionManifest = {
  id: 'stripe',
  name: L('Stripe 卡支付', 'Stripe 卡付款'),
  version: '1.0.0',
  installed: 1,
  enable: 0,
  dependencies: { 'payment-core': '>=1.0' },
  capabilities: { currencies: [...CAPS.currencies], modes: [...CAPS.modes], refund: CAPS.refund },
};

/** 后台配置表单 schema（插件自声明）：secretKey/webhookSecret 为私密项，键名与 ext:stripe:config/secret 一一对应（勿改名） */
const STRIPE_SCHEMA: ExtSchema = {
  brief: L('Stripe 国际支付通道：跳转 Stripe 托管收银台完成付款，支付结果自动回调确认，支持多币种与退款。', 'Stripe 國際支付通道：跳轉 Stripe 託管收銀台完成付款，支付結果自動回呼確認，支援多幣種與退款。'),
  intro: L('填好下方密钥并启用本插件后，收银台会自动出现 Stripe 跳转支付（未启用或未配置时对用户完全隐藏，不影响其他通道）。', '填好下方密鑰並啟用本外掛後，收銀台會自動出現 Stripe 跳轉支付（未啟用或未設定時對使用者完全隱藏，不影響其他通道）。'),
  fields: [
    {
      key: 'secretKey',
      target: 'secret',
      type: 'password',
      label: 'Stripe Secret Key',
      placeholder: L('sk_live_… 或 sk_test_…，留空保持不变', 'sk_live_… 或 sk_test_…，留空保持不變'),
      help: L('Stripe 后台 → Developers → API keys → Secret key。测试模式用 sk_test_ 开头，正式收款用 sk_live_ 开头。这是收款必填项。', 'Stripe 後台 → Developers → API keys → Secret key。測試模式用 sk_test_ 開頭，正式收款用 sk_live_ 開頭。這是收款必填項。'),
    },
    {
      key: 'webhookSecret',
      target: 'secret',
      type: 'password',
      label: L('Webhook 签名密钥', 'Webhook 簽名密鑰'),
      placeholder: L('whsec_…，留空保持不变', 'whsec_…，留空保持不變'),
      help: L('Stripe 后台 → Developers → Webhooks 添加端点（指向站点的 Stripe 回调地址）后，点击签名密钥（Signing secret）复制 whsec_ 开头的值。不填则回调验签关闭，订单状态只能靠主动查询。', 'Stripe 後台 → Developers → Webhooks 新增端點（指向站點的 Stripe 回呼位址）後，點擊簽名密鑰（Signing secret）複製 whsec_ 開頭的值。不填則回呼驗簽關閉，訂單狀態只能靠主動查詢。'),
    },
    {
      key: 'successUrl',
      type: 'text',
      label: L('支付成功跳转地址', '付款成功跳轉位址'),
      placeholder: L('留空使用站点默认', '留空使用站點預設'),
      help: L('用户在 Stripe 付款成功后浏览器跳回的完整 URL（https:// 开头）。留空时由站点按当前域名默认处理。', '使用者在 Stripe 付款成功後瀏覽器跳回的完整 URL（https:// 開頭）。留空時由站點按目前網域預設處理。'),
    },
    {
      key: 'cancelUrl',
      type: 'text',
      label: L('取消支付跳转地址', '取消付款跳轉位址'),
      placeholder: L('留空使用站点默认', '留空使用站點預設'),
      help: L('用户在 Stripe 收银台点取消后跳回的完整 URL（https:// 开头）。留空时由站点按当前域名默认处理。', '使用者在 Stripe 收銀台點取消後跳回的完整 URL（https:// 開頭）。留空時由站點按目前網域預設處理。'),
    },
  ],
};

interface StripeCfg extends PaymentConfig {
  secretKey?: string; // sk_live / sk_test
  webhookSecret?: string; // whsec_...
  apiUrl?: string; // 默认 https://api.stripe.com（测试可注入本地 mock 基址）
  successUrl?: string;
  cancelUrl?: string;
}

const API = 'https://api.stripe.com';
// webhook 重放容忍窗口（Stripe 官方默认 5 分钟）：|now - t| 超此值即拒绝，防被截获的签名体重放。
const WEBHOOK_TOLERANCE_SEC = 300;

/** 出网基址校验：仅允许 http/https（该请求携带 secretKey Bearer，须锁死协议、拒绝 file/gopher/注入改写目标）。 */
function safeBase(cfg: StripeCfg): string {
  const raw = cfg.apiUrl ?? API;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error(t0('pay.stripeApiUrlInvalid'));
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error(t0('pay.stripeApiUrlProtocol'));
  return raw.replace(/\/+$/, '');
}

/** createCheckout 判别联合的结构性扩展：携带 provider_ref（session id）供核心回填做 webhook 反查 */
interface StripeCheckoutResult {
  mode: 'redirect';
  url: string;
  providerRef: string;
}

function hmacHex(secret: string, payload: string): Promise<string> {
  return (async () => {
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload));
    return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
  })();
}

function safeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function form(fields: Record<string, string>): string {
  return new URLSearchParams(fields).toString();
}

async function createCheckout(order: PayOrder, cfg: StripeCfg): Promise<StripeCheckoutResult> {
  const base = safeBase(cfg);
  if (!cfg.secretKey) throw new Error('pay.refundNoCreds');
  const line = form({
    'mode': 'payment',
    'client_reference_id': order.orderNo,
    'line_items[0][quantity]': '1',
    'line_items[0][price_data][currency]': order.currency.toLowerCase(),
    'line_items[0][price_data][unit_amount]': String(order.amountCents),
    'line_items[0][price_data][product_data][name]': order.orderNo,
    'success_url': cfg.successUrl ?? `${base}/done`,
    'cancel_url': cfg.cancelUrl ?? `${base}/cancel`,
    'metadata[order_no]': order.orderNo,
  });
  const res = await fetch(`${base}/v1/checkout/sessions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${cfg.secretKey}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: line,
  });
  const j = (await res.json()) as { id?: string; url?: string };
  if (!j.id || !j.url) throw new Error(t0('pay.stripeCheckoutFailed'));
  return { mode: 'redirect', url: j.url, providerRef: j.id };
}

/** Stripe 签名头：`t=<ts>,v1=<hex>[,v1=...]`；signed = `${t}.${rawBody}` 的 HMAC-SHA256(secret) */
async function verifyWebhook(req: Request, cfg: StripeCfg): Promise<ProviderEvent | null> {
  const header = req.headers.get('stripe-signature') ?? '';
  const secret = cfg.webhookSecret;
  if (!header || !secret) return null;
  const parts = Object.fromEntries(
    header.split(',').map((kv) => {
      const idx = kv.indexOf('=');
      return [kv.slice(0, idx).trim(), kv.slice(idx + 1).trim()] as const;
    }),
  );
  const ts = parts['t'];
  const sigs = header.split(',').map((kv) => kv.trim()).filter((kv) => kv.startsWith('v1=')).map((kv) => kv.slice(3));
  if (!ts || sigs.length === 0) return null;
  // 重放防护：签名时间戳须在当前容忍窗口内（否则被截获的合法签名体可无限重放）。
  const tsNum = Number(ts);
  if (!Number.isFinite(tsNum) || Math.abs(Math.floor(Date.now() / 1000) - tsNum) > WEBHOOK_TOLERANCE_SEC) return null;
  const body = await req.text();
  const expected = await hmacHex(secret, `${ts}.${body}`);
  if (!sigs.some((s) => safeEqualHex(s, expected))) return null; // 验签失败 → 拒绝落账

  let evt: { type?: string; data?: { object?: Record<string, unknown> } };
  try {
    evt = JSON.parse(body);
  } catch {
    return null;
  }
  const obj = evt.data?.object ?? {};
  const providerRef = String(obj['id'] ?? obj['reference'] ?? '');
  if (!providerRef) return null;
  // 站内订单号：下单时写入 session 的 metadata.order_no（Stripe 会复制到 PaymentIntent/Charge），
  // 以及 session 的 client_reference_id。退款/失败类事件的 providerRef 是 ch_/re_/pi_ 而非下单存的
  // cs_，无法反查订单，必须靠此标识兜底（core/payment/orchestrator 二级反查），否则钱退了单不动。
  const meta = obj['metadata'] as Record<string, unknown> | undefined;
  const orderNo = String(meta?.['order_no'] ?? obj['client_reference_id'] ?? '').trim();
  const base = { providerRef, ...(orderNo ? { orderNo } : {}) };
  const type = String(evt.type ?? '');
  // Checkout Session 事件金额在 amount_total；PaymentIntent 事件金额在 amount（无 amount_total）。
  // 二者字段名不同，必须按对象类型分别取，否则 payment_intent.succeeded 取到 undefined → 金额一致性校验被跳过。
  if (type === 'checkout.session.completed') {
    // 异步支付方式（SEPA/银行转账等）completed 事件到达时 payment_status 仍为 unpaid，
    // 必须等 async_payment_succeeded 才算到账；此时若按 paid 履约，会出现「未付款先发会员」。
    const ps = String(obj['payment_status'] ?? '');
    // 未到账：返回 ignored（HTTP 200 ack），等 async_payment_succeeded 再落账；
    // 不能返回 null（=验签失败 400），否则 Stripe 会重试同一事件。
    if (ps !== 'paid' && ps !== 'no_payment_required') return { ...base, status: 'ignored', raw: obj };
    return { ...base, status: 'paid', amountCents: Number(obj['amount_total'] ?? 0) || undefined, raw: obj };
  }
  if (type === 'checkout.session.async_payment_succeeded') {
    return { ...base, status: 'paid', amountCents: Number(obj['amount_total'] ?? 0) || undefined, raw: obj };
  }
  if (type === 'payment_intent.succeeded') {
    return { ...base, status: 'paid', amountCents: Number(obj['amount'] ?? 0) || undefined, raw: obj };
  }
  if (type === 'charge.refunded') {
    // amount_refunded 是累计退款额：只有累计达到订单全额，核心才回收会员/积分（部分退款仅记录）
    return { ...base, status: 'refunded', amountCents: Number(obj['amount_refunded'] ?? 0) || undefined, raw: obj };
  }
  if (type === 'refund.created') {
    return { ...base, status: 'refunded', amountCents: Number(obj['amount'] ?? 0) || undefined, raw: obj };
  }
  if (
    type === 'checkout.session.expired' ||
    type === 'checkout.session.async_payment_failed' ||
    type === 'payment_intent.payment_failed'
  ) {
    return { ...base, status: 'failed', raw: obj };
  }
  // 争议关闭 ≠ 支付失败：dispute 发生在支付之后（订单多已 paid/fulfilled），failed→closeOrder 会触发
  // 非法迁移或误关已履约单；败诉由 Stripe 另发 charge.refunded 走 refunded 分支，胜诉无需动作。
  // 未知/无关事件类型（含 charge.dispute.closed）：忽略（返回 null），绝不回落 failed。
  return null;
}

async function queryOrder(ref: string, cfg: StripeCfg): Promise<'pending' | 'paid' | 'failed'> {
  const base = safeBase(cfg);
  if (!cfg.secretKey || !ref) return 'pending';
  const res = await fetch(`${base}/v1/checkout/sessions/${encodeURIComponent(ref)}`, {
    headers: { Authorization: `Bearer ${cfg.secretKey}` },
  });
  // 查询失败（限流 429/网络/5xx/资源暂不可见）绝不判死：返回 pending 留待下一轮对账或 webhook 定论。
  // failed→closeOrder 会把可支付订单推进终态 closed（closed 无出边），此后真实 paid webhook
  // 落在 closed 单上被 applyProviderEvent 忽略 → 用户已付却永不履约。
  if (!res.ok) return 'pending';
  const j = (await res.json()) as { payment_status?: string };
  // Checkout 会话 payment_status 仅 paid/unpaid/no_payment_required；未确认已付一律 pending。
  if (j.payment_status === 'paid') return 'paid';
  return 'pending';
}

async function refund(order: PayOrder, cfg: StripeCfg): Promise<{ ok: boolean; reason?: string }> {
  const base = safeBase(cfg);
  if (!cfg.secretKey) return { ok: false, reason: 'pay.refundNoCreds' };
  // 退款目标必须是 Stripe 侧真实对象（payment_intent pi_ / charge ch_），内部订单号 FI… 必被拒。
  // provider_ref（Checkout 会话 id cs_）由 payment-core 的 OrderRow 随 order 一并带入。
  const ref = (order as PayOrder & { providerRef?: string }).providerRef?.trim() ?? '';
  if (!ref) return { ok: false, reason: 'pay.refundNoRef' };
  let paymentIntent = '';
  if (/^(pi_|ch_)/.test(ref)) {
    paymentIntent = ref;
  } else {
    const s = await fetch(`${base}/v1/checkout/sessions/${encodeURIComponent(ref)}`, {
      headers: { Authorization: `Bearer ${cfg.secretKey}` },
    });
    if (!s.ok) return { ok: false, reason: 'pay.refundQueryFailed' };
    const sj = (await s.json()) as { payment_intent?: string };
    paymentIntent = sj.payment_intent ?? '';
  }
  if (!paymentIntent) return { ok: false, reason: 'pay.refundNoTarget' };
  const res = await fetch(`${base}/v1/refunds`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${cfg.secretKey}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form({ 'payment_intent': paymentIntent }),
  });
  return res.ok ? { ok: true } : { ok: false, reason: 'pay.refundRejected' };
}

export const stripeProvider: PaymentProvider = {
  id: 'stripe',
  capabilities: CAPS,
  createCheckout: createCheckout as PaymentProvider['createCheckout'],
  verifyWebhook: verifyWebhook as PaymentProvider['verifyWebhook'],
  queryOrder: queryOrder as PaymentProvider['queryOrder'],
  refund: refund as PaymentProvider['refund'],
};

export function registerStripe(): void {
  // 出厂安装但停用：需后台填入密钥后 enable=1 才进收银台/接受回调
  registerProvider(stripeProvider, { installed: 1, enable: 0 });
}

/** 通道在扩展目录的登记项：manifest 供后台启停/配置表单（§15.4 走 /api/admin/extensions/{id}）；运行时行为经 registerProvider */
export const stripeExtensionModule: ExtensionModule = {
  manifest: STRIPE_MANIFEST,
  schema: STRIPE_SCHEMA,
  setup(_api: ExtensionApi): void {
    /* 无 bootstrap 贡献/事件订阅：外部通道仅按请求装配 checkout/webhook */
  },
};
