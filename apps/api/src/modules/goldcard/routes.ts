/**
 * 兑换中心前台路由（v8，迁移 0047）：
 *  POST /api/gold-cards/redeem  金币卡密兑换金币（登录）
 *  POST /api/vip/buy-with-gold  金币购买 VIP 套餐（登录；复用订单状态机 + fulfillOrder 履约）
 *  POST /api/redeem-code        聚合兑换：自动识别金币卡 / VIP 卡（登录）
 * 金币卡（bbs_gold_card）与 VIP 卡（bbs_card）相互独立；VIP 卡兑换仍走「建单→认领→markPaid→履约」。
 */
import { Hono, type Context } from 'hono';
import { Code, type ApiKey } from '@freeidx/shared';
import { AppError, ok } from '../../middleware/envelope';
import { loadViewer } from '../../core/loaders';
import type { D1b } from '../../core/db';
import type { Cache } from '../../core/cache';
import { chargePoints } from '../../core/points';
import {
  claimPendingOrder,
  closeOrder,
  createOrder,
  findPlan,
  findRecentGoldOrder,
  fulfillOrder,
  getOrder,
  markPaid,
  releaseOrderClaim,
  type OrderRow,
} from '../../core/order';
import { cardProvider } from '../../extensions/card';
import { resolveProviderConfig, type RedeemResult } from '../../core/payment/registry';
import { redeemGoldCard, type GoldCardOut } from './core';
import { intParam, readJsonObject, type ReadEnv } from '../shared';

type Ctx = Context<ReadEnv>;
const now = (): number => Math.floor(Date.now() / 1000);

async function requireUser(c: Ctx): Promise<{ core: { db: D1b; cache: Cache }; uid: number }> {
  const core = { db: c.get('db') as D1b, cache: c.get('cache') as Cache };
  const v = await loadViewer(core.cache, core.db, c);
  if (v.uid <= 0) throw new AppError(Code.NOT_LOGIN, c.get('t')('common.pleaseLogin'));
  return { core, uid: v.uid };
}

async function goldBalance(db: D1b, uid: number): Promise<number> {
  const u = await db.prepare<{ golds: number }>('SELECT golds FROM bbs_user WHERE uid = ?').bind(uid).first<{ golds: number }>();
  return Number(u?.golds ?? 0);
}

/** POST /api/gold-cards/redeem —— 金币卡密兑换金币 */
async function redeemGold(c: Ctx): Promise<Response> {
  const t = c.get('t');
  const { core, uid } = await requireUser(c);
  const body = await readJsonObject(c);
  const r = await redeemGoldCard(core, uid, String(body.code ?? ''), now());
  if (!r.ok) throw new AppError(Code.VALIDATION_ERROR, t(r.reason as ApiKey));
  return ok(c, t('pay.redeemDone'), { data: { kind: 'gold', amount: r.amount, golds: r.golds, code: r.code } });
}

/** POST /api/vip/buy-with-gold —— 金币购买 VIP（防双击复用近 60s 金单；扣款→落账→履约） */
async function buyVipWithGold(c: Ctx): Promise<Response> {
  const t = c.get('t');
  const { core, uid } = await requireUser(c);
  const body = await readJsonObject(c);
  const planId = intParam(String(body.planId ?? body.plan_id ?? ''));
  if (planId <= 0) throw new AppError(Code.VALIDATION_ERROR, t('order.planRequired'));
  const plan = await findPlan(core.db, planId);
  if (!plan || Number(plan.enabled) !== 1) throw new AppError(Code.NOT_FOUND, t('common.planNotFoundOrOff'));
  const goldPrice = Math.trunc(Number(plan.gold_price ?? 0));
  if (goldPrice <= 0) throw new AppError(Code.VALIDATION_ERROR, t('goldcard.planNotGold'));

  const ts = now();
  // 近 60s 同套餐金单：fulfilled 幂等返回；paid 补发履约；pending 复用走扣款；closed/refunded 不复用
  const recent = await findRecentGoldOrder(core.db, uid, planId, ts - 60);
  let order: OrderRow;
  if (recent && (recent.status === 'pending' || recent.status === 'paid' || recent.status === 'fulfilled')) {
    order = recent;
  } else {
    order = await createOrder(core, { uid, plan, provider: 'gold', ts, payGold: goldPrice });
  }

  // 已履约：直接幂等返回（双击/重试不重复扣款）
  if (order.status === 'fulfilled') {
    return ok(c, t('pay.redeemDone'), {
      data: { order_no: order.orderNo, status: order.status, plan_id: planId, golds: await goldBalance(core.db, uid) },
    });
  }
  // 已扣款待履约（上次 fulfill 失败）：不重复扣款，直接补发履约
  if (order.status === 'paid') {
    const fulfilled = await fulfillOrder(core, order.orderNo, ts, t);
    return ok(c, t('pay.redeemDone'), {
      data: { order_no: fulfilled.orderNo, status: fulfilled.status, plan_id: planId, golds: await goldBalance(core.db, uid) },
    });
  }

  // pending：订单级占位防并发重复扣款
  const claim = await claimPendingOrder(core.db, order.orderNo);
  if (!claim) {
    const cur = await getOrder(core.db, order.orderNo);
    if (cur?.status === 'fulfilled') {
      return ok(c, t('pay.redeemDone'), {
        data: { order_no: cur.orderNo, status: cur.status, plan_id: planId, golds: await goldBalance(core.db, uid) },
      });
    }
    if (cur?.status === 'paid') {
      const fulfilled = await fulfillOrder(core, cur.orderNo, ts, t);
      return ok(c, t('pay.redeemDone'), {
        data: { order_no: fulfilled.orderNo, status: fulfilled.status, plan_id: planId, golds: await goldBalance(core.db, uid) },
      });
    }
    throw new AppError(Code.VALIDATION_ERROR, t('pay.orderProcessed'));
  }

  const charge = await chargePoints(core, {
    uid,
    price: goldPrice,
    reason: 'vip_buy_gold',
    bizKey: `vipgold:${order.orderNo}`,
    ts,
    creditType: 2, // 金币（golds）直扣；chargePoints 默认 creditType=1 经验，必须显式指定
  });
  if (charge === 'insufficient') {
    await releaseOrderClaim(core.db, order.orderNo, claim);
    throw new AppError(Code.VALIDATION_ERROR, t('credits.insufficient'));
  }
  // charged / already（golds 无唯一键，already 理论不出现）→ 落账 + 履约
  await markPaid(core.db, order.orderNo, `gold:${order.orderNo}`, ts, t);
  const fulfilled = await fulfillOrder(core, order.orderNo, ts, t);
  return ok(c, t('pay.redeemDone'), {
    data: { order_no: fulfilled.orderNo, status: fulfilled.status, plan_id: planId, golds: await goldBalance(core.db, uid) },
  });
}

/** POST /api/redeem-code —— 聚合兑换：金币卡 → 金币；VIP 卡 → 建单兑换开通 */
async function redeemCode(c: Ctx): Promise<Response> {
  const t = c.get('t');
  const { core, uid } = await requireUser(c);
  const body = await readJsonObject(c);
  const code = String(body.code ?? '').replace(/\s+/g, '').toUpperCase();
  if (!code) throw new AppError(Code.VALIDATION_ERROR, t('card.codeRequired'));

  // 1) 金币卡（独立表，G 前缀）
  const goldCard = await core.db
    .prepare<GoldCardOut>(
      'SELECT id,code,amount,batch_no,status,redeemed_uid,redeemed_date,expire_date,create_date FROM bbs_gold_card WHERE code = ?',
    )
    .bind(code)
    .first<GoldCardOut>();
  if (goldCard) {
    const r = await redeemGoldCard(core, uid, code, now());
    if (!r.ok) throw new AppError(Code.VALIDATION_ERROR, t(r.reason as ApiKey));
    return ok(c, t('pay.redeemDone'), { data: { kind: 'gold', amount: r.amount, golds: r.golds } });
  }

  // 2) VIP 卡（bbs_card，强绑 plan_id）
  const card = await core.db
    .prepare<{ id: number; plan_id: number; status: number; expire_date: number }>(
      'SELECT id,plan_id,status,expire_date FROM bbs_card WHERE code = ?',
    )
    .bind(code)
    .first<{ id: number; plan_id: number; status: number; expire_date: number }>();
  if (!card) throw new AppError(Code.VALIDATION_ERROR, t('card.codeInvalid'));
  if (Number(card.status) !== 0 || (Number(card.expire_date) > 0 && Number(card.expire_date) <= now())) {
    throw new AppError(Code.VALIDATION_ERROR, t('card.codeInvalid'));
  }
  const plan = await findPlan(core.db, Number(card.plan_id));
  if (!plan) throw new AppError(Code.NOT_FOUND, t('common.planNotFound'));

  const ts = now();
  const order = await createOrder(core, { uid, plan, provider: 'card', ts });
  const claim = await claimPendingOrder(core.db, order.orderNo);
  if (!claim) {
    const cur = await getOrder(core.db, order.orderNo);
    return ok(c, t('pay.orderProcessed'), {
      data: { kind: 'vip', order_no: order.orderNo, status: cur?.status ?? order.status },
    });
  }

  let result: RedeemResult;
  try {
    const config = await resolveProviderConfig(core.cache, core.db, c.env, 'card');
    result = await cardProvider.redeem(order, code, { db: core.db, cache: core.cache, env: c.env, config, ts });
  } catch (e) {
    await releaseOrderClaim(core.db, order.orderNo, claim);
    throw e;
  }
  if (!result.ok) {
    await releaseOrderClaim(core.db, order.orderNo, claim);
    await closeOrder(core.db, order.orderNo, t);
    throw new AppError(Code.VALIDATION_ERROR, result.reason ? t(result.reason as ApiKey) : t('pay.redeemFailed'));
  }
  await markPaid(core.db, order.orderNo, result.providerRef ?? `card:${code}`, ts, t);
  const fulfilled = await fulfillOrder(core, order.orderNo, ts, t);
  return ok(c, t('pay.redeemDone'), {
    data: {
      kind: 'vip',
      order_no: fulfilled.orderNo,
      status: fulfilled.status,
      plan_id: plan.id,
      plan_name: plan.name,
    },
  });
}

export function goldcardRoutes(): Hono<ReadEnv> {
  const app = new Hono<ReadEnv>();
  app.post('/api/gold-cards/redeem', redeemGold);
  app.post('/api/vip/buy-with-gold', buyVipWithGold);
  app.post('/api/redeem-code', redeemCode);
  return app;
}
