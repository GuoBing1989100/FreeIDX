/**
 * PayPal 通道插件（§15.5，与 stripe 同构的外部通道）。纯 REST（无重 SDK）：
 *   - OAuth2 client credentials 取 Bearer token（每次操作现取现用，无本地状态）；
 *   - Orders v2 托管收银台：processing_instruction=ORDER_COMPLETE_ON_PAYMENT_APPROVAL，
 *     买家批准即自动入账，无需服务端二次 capture，天然适配 redirect 跳转流；
 *   - webhook 验签走官方 /v1/notifications/verify-webhook-signature（需配置 webhookId）；
 *   - 退款先查订单取 capture id，再 POST /v2/payments/captures/{id}/refund。
 * 出厂 installed=1、enable=0：后台填 clientId/clientSecret 即热启用；未启用通道收银台自动隐藏。
 * 通道差异全部收敛在本文件，payment-core 不含 PayPal 逻辑（与 stripe 同一契约）。
 */
import type { PayOrder, PaymentProvider, PaymentConfig, PaymentCapabilities, ProviderEvent } from '@freeidx/shared';
import type { ExtensionManifest, ExtSchema } from '@freeidx/shared';
import type { ExtensionApi, ExtensionModule } from '../../core/extensions/registry';
import { registerProvider } from '../../core/payment/registry';
import { L, t0 } from '../../core/i18n';

const CAPS: PaymentCapabilities = {
  currencies: ['USD', 'EUR', 'GBP', 'HKD', 'JPY', 'SGD', 'AUD', 'CAD', 'NZD', 'CHF', 'SEK', 'NOK', 'DKK', 'PLN', 'CZK', 'HUF', 'BRL', 'MXN', 'PHP', 'TWD', 'THB'],
  modes: ['redirect'],
  refund: true,
};

const PAYPAL_MANIFEST: ExtensionManifest = {
  id: 'paypal',
  name: L('PayPal 支付', 'PayPal 付款'),
  version: '1.0.0',
  installed: 1,
  enable: 0,
  dependencies: { 'payment-core': '>=1.0' },
  capabilities: { currencies: [...CAPS.currencies], modes: [...CAPS.modes], refund: CAPS.refund },
};

/** 后台配置表单 schema（插件自声明）：clientSecret 为私密项，键名与 ext:paypal:config/secret 一一对应（勿改名） */
const PAYPAL_SCHEMA: ExtSchema = {
  brief: L('PayPal 国际支付通道：跳转 PayPal 收银页完成付款，支付结果自动回调确认，支持多币种与退款。', 'PayPal 國際支付通道：跳轉 PayPal 收銀頁完成付款，支付結果自動回呼確認，支援多幣種與退款。'),
  intro: L('填好下方凭据并启用本插件后，收银台会自动出现 PayPal 跳转支付（未启用或未配置时对用户完全隐藏，不影响其他通道）。沙箱/生产由「生产环境」开关切换，切换后需同步换用对应环境的凭据。', '填好下方憑證並啟用本外掛後，收銀台會自動出現 PayPal 跳轉支付（未啟用或未設定時對使用者完全隱藏，不影響其他通道）。沙箱/生產由「生產環境」開關切換，切換後需同步換用對應環境的憑證。'),
  fields: [
    {
      key: 'clientId',
      type: 'text',
      label: 'Client ID',
      placeholder: L('PayPal 应用 Client ID，留空保持不变', 'PayPal 應用 Client ID，留空保持不變'),
      help: L('developer.paypal.com → Apps & Credentials → 创建/选择应用，复制 Client ID。与下方 Secret 一起构成收款凭据。', 'developer.paypal.com → Apps & Credentials → 建立/選擇應用，複製 Client ID。與下方 Secret 一起構成收款憑證。'),
    },
    {
      key: 'clientSecret',
      target: 'secret',
      type: 'password',
      label: 'Client Secret',
      placeholder: L('PayPal 应用 Secret，留空保持不变', 'PayPal 應用 Secret，留空保持不變'),
      help: L('与 Client ID 同页的 Secret key。这是收款必填项，只存加密的私密项且永不回显。', '與 Client ID 同頁的 Secret key。這是收款必填項，只存加密的私密項且永不回顯。'),
    },
    {
      key: 'webhookId',
      type: 'text',
      label: 'Webhook ID',
      placeholder: L('如 4XY12345AB678901C，留空保持不变', '如 4XY12345AB678901C，留空保持不變'),
      help: L('同一应用页 → Webhooks 添加端点（指向站点的 PayPal 回调地址 /api/payments/webhook/paypal）后，复制 Webhook ID。不填则回调验签关闭（一律拒绝落账），订单状态只能靠主动查询。', '同一應用頁 → Webhooks 新增端點（指向站點的 PayPal 回呼位址 /api/payments/webhook/paypal）後，複製 Webhook ID。不填則回呼驗簽關閉（一律拒絕落帳），訂單狀態只能靠主動查詢。'),
    },
    {
      key: 'env',
      type: 'switch',
      label: L('生产环境（Live）', '生產環境（Live）'),
      onValue: 'live',
      offValue: 'sandbox',
      defaultOn: false,
      help: L('关闭时走沙箱环境（api-m.sandbox.paypal.com），用测试账号联调；正式收款前开启并换用 Live 凭据。', '關閉時走沙箱環境（api-m.sandbox.paypal.com），用測試帳號聯調；正式收款前開啟並換用 Live 憑證。'),
    },
    {
      key: 'successUrl',
      type: 'text',
      label: L('支付成功跳转地址', '付款成功跳轉位址'),
      placeholder: L('留空使用站点默认', '留空使用站點預設'),
      help: L('用户在 PayPal 付款成功后浏览器跳回的完整 URL（https:// 开头）。留空时由站点按当前域名默认处理。', '使用者在 PayPal 付款成功後瀏覽器跳回的完整 URL（https:// 開頭）。留空時由站點按目前網域預設處理。'),
    },
    {
      key: 'cancelUrl',
      type: 'text',
      label: L('取消支付跳转地址', '取消付款跳轉位址'),
      placeholder: L('留空使用站点默认', '留空使用站點預設'),
      help: L('用户在 PayPal 收银页点取消后跳回的完整 URL（https:// 开头）。留空时由站点按当前域名默认处理。', '使用者在 PayPal 收銀頁點取消後跳回的完整 URL（https:// 開頭）。留空時由站點按目前網域預設處理。'),
    },
  ],
};

interface PaypalCfg extends PaymentConfig {
  clientId?: string;
  clientSecret?: string;
  /** 'sandbox'（默认）| 'live' */
  env?: string;
  webhookId?: string;
  apiUrl?: string; // 默认按 env 选 api-m(.sandbox)?.paypal.com（测试可注入本地 mock 基址）
  successUrl?: string;
  cancelUrl?: string;
}

const LIVE_API = 'https://api-m.paypal.com';
const SANDBOX_API = 'https://api-m.sandbox.paypal.com';
/** 零小数位币种（PayPal 按币种表决定 minor unit，本通道支持列表里仅这两个） */
const ZERO_DECIMAL = new Set(['JPY', 'KRW']);

/** 出网基址校验：仅允许 http/https（该请求携带 Bearer token，须锁死协议，与 stripe 同口径） */
function safeBase(cfg: PaypalCfg): string {
  const raw = cfg.apiUrl ?? (cfg.env === 'live' ? LIVE_API : SANDBOX_API);
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error(t0('pay.paypalApiUrlInvalid'));
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error(t0('pay.paypalApiUrlProtocol'));
  return raw.replace(/\/+$/, '');
}

function toAmount(cents: number, currency: string): string {
  const exp = ZERO_DECIMAL.has(currency.toUpperCase()) ? 0 : 2;
  return (cents / 10 ** exp).toFixed(exp);
}
function toCents(value: string, currency: string): number {
  const exp = ZERO_DECIMAL.has(currency.toUpperCase()) ? 0 : 2;
  return Math.round(Number(value) * 10 ** exp);
}

/** OAuth2 client credentials：凭据缺失/鉴权失败返回 null（调用侧判 null 处理） */
async function token(base: string, cfg: PaypalCfg): Promise<string | null> {
  if (!cfg.clientId || !cfg.clientSecret) return null;
  const res = await fetch(`${base}/v1/oauth2/token`, {
    method: 'POST',
    headers: { Authorization: `Basic ${btoa(`${cfg.clientId}:${cfg.clientSecret}`)}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=client_credentials',
  });
  if (!res.ok) return null;
  return ((await res.json()) as { access_token?: string }).access_token ?? null;
}

/** createCheckout 判别联合的结构性扩展：携带 provider_ref（PayPal order id）供核心回填做 webhook 反查 */
interface PaypalCheckoutResult {
  mode: 'redirect';
  url: string;
  providerRef: string;
}

async function createCheckout(order: PayOrder, cfg: PaypalCfg): Promise<PaypalCheckoutResult> {
  const base = safeBase(cfg);
  const access = await token(base, cfg);
  if (!access) throw new Error(t0('pay.paypalNoCreds'));
  const body = {
    intent: 'CAPTURE',
    /** 买家批准即自动完成入账：redirect 流无服务端 return 处理器，避免 APPROVED 悬挂 */
    processing_instruction: 'ORDER_COMPLETE_ON_PAYMENT_APPROVAL',
    purchase_units: [
      {
        reference_id: order.orderNo,
        custom_id: order.orderNo,
        amount: { currency_code: order.currency.toUpperCase(), value: toAmount(order.amountCents, order.currency) },
      },
    ],
    application_context: {
      user_action: 'PAY_NOW',
      return_url: cfg.successUrl ?? `${base}/done`,
      cancel_url: cfg.cancelUrl ?? `${base}/cancel`,
    },
  };
  const res = await fetch(`${base}/v2/checkout/orders`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${access}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(t0('pay.paypalCheckoutFailed'));
  const j = (await res.json()) as { id?: string; links?: { rel?: string; href?: string }[] };
  const approve = j.links?.find((l) => l.rel === 'approve')?.href ?? '';
  if (!j.id || !approve) throw new Error(t0('pay.paypalNoApprove'));
  return { mode: 'redirect', url: approve, providerRef: j.id };
}

/** 从 capture 级事件 resource 反查 PayPal 订单 id：优先 supplementary_data.related_ids.order，回落 links 的 order/up href */
function orderRefOf(resource: Record<string, unknown>): string {
  const sup = resource['supplementary_data'] as { related_ids?: { order?: string } } | undefined;
  if (sup?.related_ids?.order) return String(sup.related_ids.order);
  const links = resource['links'] as { rel?: string; href?: string }[] | undefined;
  const href = links?.find((l) => l.rel === 'order' || l.rel === 'up')?.href ?? '';
  const m = /\/v2\/checkout\/orders\/([A-Z0-9]+)/.exec(href);
  return m?.[1] ?? '';
}

function amountOf(resource: Record<string, unknown>): number | undefined {
  const a = resource['amount'] as { value?: string; currency_code?: string } | undefined;
  if (!a?.value) return undefined;
  const cents = toCents(a.value, a.currency_code ?? 'USD');
  return Number.isFinite(cents) ? cents : undefined;
}

/**
 * 从 capture 级事件 resource 解析站内订单号：下单时写入 purchase_units[0].custom_id
 * （PayPal 会复制到 capture），CHECKOUT.ORDER 事件则由 purchase_units[0].reference_id 携带。
 * 供 core/payment/orchestrator 做二级反查（退款/失败事件的 providerRef 语义与下单不同）。
 */
function orderNoOf(resource: Record<string, unknown>): string {
  const direct = resource['custom_id'];
  if (typeof direct === 'string' && direct.trim()) return direct.trim();
  const pu = (resource['purchase_units'] as { custom_id?: string; reference_id?: string }[] | undefined)?.[0];
  const ref = pu?.custom_id ?? pu?.reference_id ?? resource['reference_id'];
  return typeof ref === 'string' ? ref.trim() : '';
}

/**
 * 验签走官方 verify-webhook-signature 接口（HMAC 材料在 PayPal 侧，本地无从自算）：
 * webhookId/clientId/clientSecret 任一缺失 → null（拒绝落账，同 stripe「未配置即拒绝」口径）。
 * 事件映射：CHECKOUT.ORDER.COMPLETED 与 PAYMENT.CAPTURE.COMPLETED → paid；
 * PAYMENT.CAPTURE.DENIED/DECLINED → failed；PAYMENT.CAPTURE.REFUNDED/REVERSED → refunded。
 * APPROVED（悬挂中间态）与未知事件 → null 忽略，绝不回落 failed。
 */
async function verifyWebhook(req: Request, cfg: PaypalCfg): Promise<ProviderEvent | null> {
  if (!cfg.webhookId || !cfg.clientId || !cfg.clientSecret) return null;
  const body = await req.text();
  let evt: { event_type?: string; resource?: Record<string, unknown> };
  try {
    evt = JSON.parse(body) as { event_type?: string; resource?: Record<string, unknown> };
  } catch {
    return null;
  }
  const base = safeBase(cfg);
  const access = await token(base, cfg);
  if (!access) return null;
  // webhook_event 必须与 PayPal 侧签名所覆盖的报文逐字节一致：外层辅助字段用 JSON.stringify 转义，
  // webhook_event 直接内嵌原始 body（上面已 JSON.parse 成功，必为合法 JSON，无注入风险），
  // 避免把解析对象重新序列化后字段顺序/数字表示漂移导致验签误拒。
  const vpayload =
    `{"auth_algo":${JSON.stringify(req.headers.get('paypal-auth-algo') ?? '')}` +
    `,"cert_url":${JSON.stringify(req.headers.get('paypal-cert-url') ?? '')}` +
    `,"transmission_id":${JSON.stringify(req.headers.get('paypal-transmission-id') ?? '')}` +
    `,"transmission_sig":${JSON.stringify(req.headers.get('paypal-transmission-sig') ?? '')}` +
    `,"transmission_time":${JSON.stringify(req.headers.get('paypal-transmission-time') ?? '')}` +
    `,"webhook_id":${JSON.stringify(cfg.webhookId)}` +
    `,"webhook_event":${body}}`;
  const vres = await fetch(`${base}/v1/notifications/verify-webhook-signature`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${access}`, 'Content-Type': 'application/json' },
    body: vpayload,
  });
  if (!vres.ok) return null;
  const vj = (await vres.json()) as { verification_status?: string };
  if (vj.verification_status !== 'SUCCESS') return null;

  const resource = evt.resource ?? {};
  const type = String(evt.event_type ?? '');
  const orderNo = orderNoOf(resource);
  const orderNoField = orderNo ? { orderNo } : {};
  if (type === 'CHECKOUT.ORDER.COMPLETED') {
    // resource = checkout order：capture 金额在 purchase_units[0].payments.captures[0].amount
    const pu = (resource['purchase_units'] as { payments?: { captures?: { amount?: { value?: string; currency_code?: string } }[] } }[] | undefined)?.[0];
    const cap = pu?.payments?.captures?.[0];
    const cents = cap?.amount?.value ? toCents(cap.amount.value, cap.amount.currency_code ?? 'USD') : undefined;
    return { providerRef: String(resource['id'] ?? ''), ...orderNoField, status: 'paid', amountCents: cents || undefined, raw: resource };
  }
  if (type === 'PAYMENT.CAPTURE.COMPLETED') {
    const ref = orderRefOf(resource);
    if (!ref) return null;
    return { providerRef: ref, ...orderNoField, status: 'paid', amountCents: amountOf(resource), raw: resource };
  }
  if (type === 'PAYMENT.CAPTURE.DENIED' || type === 'PAYMENT.CAPTURE.DECLINED') {
    const ref = orderRefOf(resource);
    if (!ref) return null;
    return { providerRef: ref, ...orderNoField, status: 'failed', raw: resource };
  }
  if (type === 'PAYMENT.CAPTURE.REFUNDED' || type === 'PAYMENT.CAPTURE.REVERSED') {
    const ref = orderRefOf(resource);
    if (!ref) return null;
    return { providerRef: ref, ...orderNoField, status: 'refunded', raw: resource };
  }
  return null;
}

/** 掉单对账：查询失败绝不判死（429/5xx/网络）→ pending 留待下一轮；仅 COMPLETED/VOIDED 终态可判 */
async function queryOrder(ref: string, cfg: PaypalCfg): Promise<'pending' | 'paid' | 'failed'> {
  if (!cfg.clientId || !cfg.clientSecret || !ref) return 'pending';
  const base = safeBase(cfg);
  const access = await token(base, cfg);
  if (!access) return 'pending';
  const res = await fetch(`${base}/v2/checkout/orders/${encodeURIComponent(ref)}`, {
    headers: { Authorization: `Bearer ${access}` },
  });
  if (!res.ok) return 'pending';
  const j = (await res.json()) as { status?: string };
  if (j.status === 'COMPLETED') return 'paid';
  if (j.status === 'VOIDED') return 'failed';
  return 'pending';
}

async function refund(order: PayOrder, cfg: PaypalCfg): Promise<{ ok: boolean; reason?: string }> {
  if (!cfg.clientId || !cfg.clientSecret) return { ok: false, reason: 'pay.refundNoCreds' };
  // 退款目标必须是 PayPal 侧真实 capture id；provider_ref（PayPal order id）由核心 OrderRow 随单带入，
  // 先查订单取 captures[0].id，再发起退款（内部订单号 FI… 必被拒）。
  const ref = (order as PayOrder & { providerRef?: string }).providerRef?.trim() ?? '';
  if (!ref) return { ok: false, reason: 'pay.refundNoRef' };
  const base = safeBase(cfg);
  const access = await token(base, cfg);
  if (!access) return { ok: false, reason: 'pay.refundAuthFailed' };
  const o = await fetch(`${base}/v2/checkout/orders/${encodeURIComponent(ref)}`, {
    headers: { Authorization: `Bearer ${access}` },
  });
  if (!o.ok) return { ok: false, reason: 'pay.refundQueryFailed' };
  const oj = (await o.json()) as { purchase_units?: { payments?: { captures?: { id?: string }[] } }[] };
  const capId = oj.purchase_units?.[0]?.payments?.captures?.[0]?.id ?? '';
  if (!capId) return { ok: false, reason: 'pay.refundNoTarget' };
  const r = await fetch(`${base}/v2/payments/captures/${encodeURIComponent(capId)}/refund`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${access}`, 'Content-Type': 'application/json' },
    body: '{}',
  });
  return r.ok ? { ok: true } : { ok: false, reason: 'pay.refundRejected' };
}

const paypalProvider: PaymentProvider = {
  id: 'paypal',
  capabilities: CAPS,
  createCheckout: createCheckout as PaymentProvider['createCheckout'],
  verifyWebhook: verifyWebhook as PaymentProvider['verifyWebhook'],
  queryOrder: queryOrder as PaymentProvider['queryOrder'],
  refund: refund as PaymentProvider['refund'],
};

export function registerPaypal(): void {
  // 出厂安装但停用：需后台填入凭据后 enable=1 才进收银台/接受回调
  registerProvider(paypalProvider, { installed: 1, enable: 0 });
}

/** 通道在扩展目录的登记项：manifest 供后台启停/配置表单（§15.4 走 /api/admin/extensions/{id}）；运行时行为经 registerProvider */
export const paypalExtensionModule: ExtensionModule = {
  manifest: PAYPAL_MANIFEST,
  schema: PAYPAL_SCHEMA,
  setup(_api: ExtensionApi): void {
    /* 无 bootstrap 贡献/事件订阅：外部通道仅按请求装配 checkout/webhook */
  },
};
