/**
 * 金币打赏（v20）：普通用户对主题打赏金币。
 *
 * 复用现有资产，不新造账本：
 *  - bbs_thread_reward：公开奖励账本（详情接口已下发、ThreadRewards 已渲染），biz_key 兼作幂等锚；
 *  - bbs_user_pay：资金流水 type=14 打赏支出 / 15 打赏收入 / 16 平台抽成（0008 注释预留 14+）；
 *  - bbs_notice：作者站内通知（同事务写入）。
 *
 * 资金安全：全部余额变动与流水/账本/通知在同一个 DB.batch() 事务内，
 *  ① 先插 bbs_thread_reward 幂等锚（撞 uq_thread_reward_biz 整批回滚）→
 *  ② 打赏者支出锚行（余额不足 SELECT 0 行）→ ③ 条件扣减 → ④ 作者入账 → ⑤ 收入流水 →
 *  ⑥ 平台抽成（可选）→ ⑦ 通知。任一步失败整批回滚，杜绝「只扣不入」与重复扣款。
 *
 * 口径：金币整数（与 /api/me/credits/transfer 一致，bbs_thread_reward.gold 为 INTEGER）；
 *  余额列 golds 允许一位小数（抽奖 0.2/0.5 累积），扣款 SQL 内 ROUND 到 0.1。
 */
import { Code } from '@freeidx/shared';
import type { D1b, Stmt } from '../../core/db';
import type { Cache } from '../../core/cache';
import { dayNo } from '../../core/points';
import { AppError } from '../../middleware/envelope';
import type { ApiT } from '../../core/i18n';

export const TIP_CONFIG_KEY = 'tip_config';

export const TIP_CONFIG_DEFAULTS = {
  enabled: 1,
  min: 1,
  max: 10000,
  /** 平台抽成百分比 0-50（整数），0=不抽成；抽成进 uid=1 平台账户（不存在则不抽，资金守恒） */
  feeRate: 0,
  /** 每用户每日打赏笔数上限（0=不限） */
  dailyLimit: 50,
  /** 每用户每日打赏总额上限（0=不限） */
  dailyAmount: 5000,
} as const;

export interface TipConfig {
  enabled: number;
  min: number;
  max: number;
  feeRate: number;
  dailyLimit: number;
  dailyAmount: number;
}

export function normalizeTipConfig(raw: unknown): TipConfig {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const num = (v: unknown, d: number): number => {
    const n = Math.trunc(Number(v));
    return Number.isFinite(n) ? n : d;
  };
  const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));
  return {
    enabled: num(o.enabled, TIP_CONFIG_DEFAULTS.enabled) === 1 ? 1 : 0,
    min: clamp(num(o.min, TIP_CONFIG_DEFAULTS.min), 1, 1_000_000),
    max: clamp(num(o.max, TIP_CONFIG_DEFAULTS.max), 1, 100_000_000),
    feeRate: clamp(num(o.feeRate, TIP_CONFIG_DEFAULTS.feeRate), 0, 50),
    dailyLimit: clamp(num(o.dailyLimit, TIP_CONFIG_DEFAULTS.dailyLimit), 0, 10_000),
    dailyAmount: clamp(num(o.dailyAmount, TIP_CONFIG_DEFAULTS.dailyAmount), 0, 100_000_000),
  };
}

/** 读取打赏配置：L0/L2 缓存（tip_config 非 KV 白名单键，不写 KV），后台保存后 cache.del 即生效。 */
export async function loadTipConfig(cache: Cache, db: D1b): Promise<TipConfig> {
  const cached = await cache.get<TipConfig>(TIP_CONFIG_KEY);
  if (cached && typeof cached === 'object') return normalizeTipConfig(cached);
  const row = await db
    .prepare<{ v: string }>('SELECT v FROM bbs_kv WHERE k = ?')
    .bind(TIP_CONFIG_KEY)
    .first<{ v: string }>();
  let cfg = normalizeTipConfig({});
  if (row?.v) {
    try {
      cfg = normalizeTipConfig(JSON.parse(row.v));
    } catch {
      /* 配置损坏时回落默认值，不阻断打赏读路径 */
    }
  }
  await cache.set(TIP_CONFIG_KEY, cfg, 3600);
  return cfg;
}

export async function saveTipConfig(db: D1b, cache: Cache, cfg: TipConfig): Promise<void> {
  await db
    .prepare('REPLACE INTO bbs_kv (k,v,expiry) VALUES (?,?,0)')
    .bind(TIP_CONFIG_KEY, JSON.stringify(cfg))
    .run();
  await cache.del(TIP_CONFIG_KEY);
}

export interface TipCoreArgs {
  db: D1b;
  cache: Cache;
  t: ApiT;
  viewer: { uid: number; username: string; gid: number };
  tid: number;
  amount: number;
  nonce: string;
  /** 由路由层用站点语言 + escapeHtml 构造的作者通知 HTML（空串则不发通知） */
  noticeHtml: string;
}

export interface TipResult {
  /** true=同 nonce 重复提交，回查已成功记录幂等返回（未重复扣款） */
  duplicated: boolean;
  tid: number;
  amount: number;
  fee: number;
  authorGold: number;
  balance: number;
}

const NONCE_RE = /^[A-Za-z0-9_-]{6,64}$/;

export async function createTipCore(a: TipCoreArgs): Promise<TipResult> {
  const { db, cache, t, viewer, tid, amount, nonce, noticeHtml } = a;
  const cfg = await loadTipConfig(cache, db);
  if (!cfg.enabled) throw new AppError(Code.NO_PERMISSION, t('tip.disabled'));
  if (!Number.isInteger(amount) || amount <= 0) {
    throw new AppError(Code.VALIDATION_ERROR, t('tip.amountInvalid'));
  }
  if (amount < cfg.min || amount > cfg.max) {
    throw new AppError(Code.VALIDATION_ERROR, t('tip.amountRange', { min: cfg.min, max: cfg.max }));
  }
  if (!NONCE_RE.test(nonce)) throw new AppError(Code.VALIDATION_ERROR, t('tip.nonceInvalid'));

  const thread = await db
    .prepare<{ uid: number; username: string }>('SELECT uid,username FROM bbs_thread WHERE tid = ?')
    .bind(tid)
    .first<{ uid: number; username: string }>();
  if (!thread) throw new AppError(Code.NOT_FOUND, t('common.threadNotFoundOrDeleted'));
  const authorUid = Number(thread.uid);
  if (authorUid === viewer.uid) throw new AppError(Code.VALIDATION_ERROR, t('tip.selfNotAllowed'));

  // 当日频控（type=14 打赏支出流水；软限制，并发下允许极小超发，资金安全由事务守卫兜底）
  const dayStart = dayNo(Math.floor(Date.now() / 1000)) * 86400;
  const freq = await db
    .prepare<{ c: number; s: number }>(
      'SELECT COUNT(*) AS c, COALESCE(SUM(num),0) AS s FROM bbs_user_pay WHERE uid = ? AND type = 14 AND time >= ?',
    )
    .bind(viewer.uid, dayStart)
    .first<{ c: number; s: number }>();
  if (cfg.dailyLimit > 0 && Number(freq?.c ?? 0) >= cfg.dailyLimit) {
    throw new AppError(Code.RATE_LIMITED, t('tip.dailyLimit'));
  }
  if (cfg.dailyAmount > 0 && Number(freq?.s ?? 0) + amount > cfg.dailyAmount) {
    throw new AppError(Code.RATE_LIMITED, t('tip.dailyAmount'));
  }

  // 幂等前置：同 biz_key 已成功 → 直接回查返回，不重复扣款（事务唯一索引为并发兜底）
  const existed = await db
    .prepare<{ gold: number; fee: number }>(
      'SELECT gold,fee FROM bbs_thread_reward WHERE tid = ? AND uid = ? AND biz_key = ?',
    )
    .bind(tid, viewer.uid, nonce)
    .first<{ gold: number; fee: number }>();
  if (existed) {
    const bal = await db
      .prepare<{ golds: number }>('SELECT golds FROM bbs_user WHERE uid = ?')
      .bind(viewer.uid)
      .first<{ golds: number }>();
    return {
      duplicated: true,
      tid,
      amount: Number(existed.gold),
      fee: Number(existed.fee),
      authorGold: Number(existed.gold) - Number(existed.fee),
      balance: Number(bal?.golds ?? 0),
    };
  }

  // 平台账户存在才抽成；不存在则不抽（fee=0、全额给作者），保证资金守恒
  let platformUid = 0;
  if (cfg.feeRate > 0) {
    const p = await db.prepare<{ uid: number }>('SELECT uid FROM bbs_user WHERE uid = 1').first<{ uid: number }>();
    if (p) platformUid = 1;
  }
  const fee = platformUid ? Math.floor((amount * cfg.feeRate) / 100) : 0;
  const authorGold = amount - fee;
  const ts = Math.floor(Date.now() / 1000);
  const anchor = 'EXISTS (SELECT 1 FROM bbs_user_pay WHERE uid = ? AND nonce = ?)';

  const stmts: Stmt[] = [
    // ① 公开账本 + 幂等锚（撞 uq_thread_reward_biz → 整批回滚）
    db
      .prepare(
        `INSERT INTO bbs_thread_reward (tid,uid,author_uid,gold,fee,note,biz_key,create_date)
         VALUES (?,?,?,?,?,'',?,?)`,
      )
      .bind(tid, viewer.uid, authorUid, amount, fee, nonce, ts) as unknown as Stmt,
    // ② 打赏者支出流水锚行（余额不足或作者不存在时 SELECT 不产出行 → changes=0）
    db
      .prepare(
        `INSERT INTO bbs_user_pay (uid,status,num,type,credit_type,code,time,nonce)
         SELECT ?,1,?,14,2,?, ?,? FROM bbs_user WHERE uid = ? AND golds >= ?`,
      )
      .bind(viewer.uid, amount, `tip:${tid}`, ts, nonce, viewer.uid, amount) as unknown as Stmt,
    // ③ 扣减打赏者（余额守卫 + 锚行存在）
    db
      .prepare(`UPDATE bbs_user SET golds = ROUND(golds - ?, 1) WHERE uid = ? AND golds >= ? AND ${anchor}`)
      .bind(amount, viewer.uid, amount, viewer.uid, nonce) as unknown as Stmt,
  ];
  if (authorGold > 0) {
    // ④ 作者入账
    stmts.push(
      db
        .prepare(`UPDATE bbs_user SET golds = ROUND(golds + ?, 1) WHERE uid = ?`)
        .bind(authorGold, authorUid) as unknown as Stmt,
      // ⑤ 作者收入流水（锚行存在才写）
      db
        .prepare(
          `INSERT INTO bbs_user_pay (uid,status,num,type,credit_type,code,time,nonce)
           SELECT ?,1,?,15,2,?, ?,? WHERE EXISTS (SELECT 1 FROM bbs_user_pay WHERE uid = ? AND nonce = ?)`,
        )
        .bind(authorUid, authorGold, `tip:${tid}`, ts, `${nonce}:in`, viewer.uid, nonce) as unknown as Stmt,
    );
  }
  if (platformUid && fee > 0) {
    // ⑥ 平台抽成入账 + 流水
    stmts.push(
      db.prepare(`UPDATE bbs_user SET golds = ROUND(golds + ?, 1) WHERE uid = 1`).bind(fee) as unknown as Stmt,
      db
        .prepare(
          `INSERT INTO bbs_user_pay (uid,status,num,type,credit_type,code,time,nonce)
           SELECT 1,1,?,16,2,?, ?,? WHERE EXISTS (SELECT 1 FROM bbs_user_pay WHERE uid = ? AND nonce = ?)`,
        )
        .bind(fee, `tip-fee:${tid}`, ts, `${nonce}:fee`, viewer.uid, nonce) as unknown as Stmt,
    );
  }
  if (noticeHtml) {
    // ⑦ 作者通知（同事务，type=99 其他）
    stmts.push(
      db
        .prepare(`INSERT INTO bbs_notice (fromuid,recvuid,create_date,isread,type,message) VALUES (?,?,?,0,99,?)`)
        .bind(viewer.uid, authorUid, ts, noticeHtml) as unknown as Stmt,
    );
  }

  let results: { meta?: { changes?: number } }[];
  try {
    results = (await db.batch(stmts)) as unknown as { meta?: { changes?: number } }[];
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/UNIQUE constraint failed/i.test(msg)) {
      // 并发双击撞幂等键：回查已成功记录，按幂等成功返回（不重复扣款）
      const row = await db
        .prepare<{ gold: number; fee: number }>(
          'SELECT gold,fee FROM bbs_thread_reward WHERE tid = ? AND uid = ? AND biz_key = ?',
        )
        .bind(tid, viewer.uid, nonce)
        .first<{ gold: number; fee: number }>();
      if (row) {
        const bal = await db
          .prepare<{ golds: number }>('SELECT golds FROM bbs_user WHERE uid = ?')
          .bind(viewer.uid)
          .first<{ golds: number }>();
        return {
          duplicated: true,
          tid,
          amount: Number(row.gold),
          fee: Number(row.fee),
          authorGold: Number(row.gold) - Number(row.fee),
          balance: Number(bal?.golds ?? 0),
        };
      }
    }
    throw e;
  }

  // ② 锚行或 ③ 扣款 0 行 → 余额不足（batch 已回滚，不会有半账）
  if (Number(results[1]?.meta?.changes ?? 0) <= 0 || Number(results[2]?.meta?.changes ?? 0) <= 0) {
    throw new AppError(Code.FORM_INSUFFICIENT_CREDITS, t('credits.balanceInsufficient'));
  }

  const bal = await db
    .prepare<{ golds: number }>('SELECT golds FROM bbs_user WHERE uid = ?')
    .bind(viewer.uid)
    .first<{ golds: number }>();
  await cache.del(`user:${viewer.uid}`);
  await cache.del(`user:${authorUid}`);
  if (platformUid) await cache.del('user:1');
  return {
    duplicated: false,
    tid,
    amount,
    fee,
    authorGold,
    balance: Number(bal?.golds ?? 0),
  };
}
