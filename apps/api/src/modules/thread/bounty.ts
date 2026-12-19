/**
 * 悬赏帖（v21）：发帖冻结金币 → 楼主/版主采纳最佳回复结算 → 取消/过期/删帖退款。
 *
 * 与 0041 reply_gold（首次回复即发、无冻结/采纳/退款）相互独立；资金全部走 bbs_user_pay 流水：
 *  - type=17 悬赏冻结（发帖者支出，金币从余额扣出托管）
 *  - type=18 悬赏采纳收入（答主入账，amount-fee）
 *  - type=19 悬赏退款（取消/过期/删帖，退回发帖者）
 *  - type=20 悬赏平台抽成（fee>0 时进 uid=1）
 *
 * 并发安全（复刻 core/order.ts 状态机范式）：采纳/退款先以「status 条件翻转」独立 run 抢锁，
 * changes=1 才进入资金 batch；重复点击/并发只有一次翻转成功，其余幂等回查，绝不重复放款/退款。
 * 资金守恒：冻结时楼主 -amount；采纳时答主 +(amount-fee)、平台 +fee；退款时楼主 +amount。
 */
import { Code, type ThreadListBounty } from '@freeidx/shared';
import type { D1b, Stmt } from '../../core/db';
import type { Cache } from '../../core/cache';
import { AppError } from '../../middleware/envelope';
import { escapeHtml } from '../../core/notice';
import { t0, type ApiT } from '../../core/i18n';
import { forumAccessMod, type AccessCtx } from '../../core/access';

export const BOUNTY_CONFIG_KEY = 'bounty_config';

export const BOUNTY_DEFAULTS = {
  enabled: 1,
  min: 1,
  max: 10000,
  /** 平台抽成百分比 0-50（整数），0=不抽；抽成进 uid=1，账户不存在则不抽以保证资金守恒 */
  feeRate: 0,
  /** 悬赏有效期天数 1-30；到期由 cronDaily 退款 */
  expireDays: 7,
  /** 版主/超管可代楼主采纳（默认 1）；楼主本人永远不能采纳自己的回复（硬规则，防刷） */
  allowStaffAccept: 1,
} as const;

export interface BountyConfig {
  enabled: number;
  min: number;
  max: number;
  feeRate: number;
  expireDays: number;
  allowStaffAccept: number;
}

export function normalizeBountyConfig(raw: unknown): BountyConfig {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const num = (v: unknown, d: number): number => {
    const n = Math.trunc(Number(v));
    return Number.isFinite(n) ? n : d;
  };
  const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));
  return {
    enabled: num(o.enabled, BOUNTY_DEFAULTS.enabled) === 1 ? 1 : 0,
    min: clamp(num(o.min, BOUNTY_DEFAULTS.min), 1, 1_000_000),
    max: clamp(num(o.max, BOUNTY_DEFAULTS.max), 1, 100_000_000),
    feeRate: clamp(num(o.feeRate, BOUNTY_DEFAULTS.feeRate), 0, 50),
    expireDays: clamp(num(o.expireDays, BOUNTY_DEFAULTS.expireDays), 1, 30),
    allowStaffAccept: num(o.allowStaffAccept, BOUNTY_DEFAULTS.allowStaffAccept) === 1 ? 1 : 0,
  };
}

/** 读取悬赏配置：L0/L2 缓存（bounty_config 非 KV 白名单键，不写 KV），后台保存后 cache.del 即生效。 */
export async function loadBountyConfig(cache: Cache, db: D1b): Promise<BountyConfig> {
  const cached = await cache.get<BountyConfig>(BOUNTY_CONFIG_KEY);
  if (cached && typeof cached === 'object') return normalizeBountyConfig(cached);
  const row = await db
    .prepare<{ v: string }>('SELECT v FROM bbs_kv WHERE k = ?')
    .bind(BOUNTY_CONFIG_KEY)
    .first<{ v: string }>();
  let cfg = normalizeBountyConfig({});
  if (row?.v) {
    try {
      cfg = normalizeBountyConfig(JSON.parse(row.v));
    } catch {
      /* 配置损坏回落默认，不阻断发帖/详情读路径 */
    }
  }
  await cache.set(BOUNTY_CONFIG_KEY, cfg, 3600);
  return cfg;
}

export async function saveBountyConfig(db: D1b, cache: Cache, cfg: BountyConfig): Promise<void> {
  await db
    .prepare('REPLACE INTO bbs_kv (k,v,expiry) VALUES (?,?,0)')
    .bind(BOUNTY_CONFIG_KEY, JSON.stringify(cfg))
    .run();
  await cache.del(BOUNTY_CONFIG_KEY);
}

/* --------------------------------- 详情视图 --------------------------------- */

export interface BountyView {
  tid: number;
  uid: number;
  amount: number;
  fee: number;
  status: number;
  createDate: number;
  expireDate: number;
  settleDate: number;
  acceptedPid: number;
  acceptedUid: number;
  acceptedUsername: string;
  /** 当前访问者是否可采纳（楼主本人或有权限的版主，且悬赏进行中） */
  canAccept: boolean;
  /** 当前访问者是否可取消（楼主本人或版主，且进行中） */
  canCancel: boolean;
  /** 进行中但已过有效期（等待 cron 退款，前端可提示） */
  expired: boolean;
}

interface BountyRow {
  tid: number;
  uid: number;
  amount: number;
  fee: number;
  status: number;
  accepted_pid: number;
  accepted_uid: number;
  create_date: number;
  expire_date: number;
  settle_date: number;
}

/** 详情页悬赏视图；无悬赏返回 null。canAccept/canCancel 由服务端按 viewer+版块权限裁定。 */
export async function loadBountyView(
  db: D1b,
  cache: Cache,
  tid: number,
  viewer: { uid: number; gid: number },
  ctx: AccessCtx,
  forum: { fid: number; moduids?: string },
  nowTs: number,
): Promise<BountyView | null> {
  const row = await db
    .prepare<BountyRow>(
      `SELECT tid,uid,amount,fee,status,accepted_pid,accepted_uid,create_date,expire_date,settle_date
       FROM bbs_thread_bounty WHERE tid = ?`,
    )
    .bind(tid)
    .first<BountyRow>();
  if (!row) return null;
  const cfg = await loadBountyConfig(cache, db);
  const isOwner = Number(viewer.uid) === Number(row.uid);
  const isStaff = cfg.allowStaffAccept === 1 && forumAccessMod(ctx, Number(forum.fid), 'allowtop');
  const active = Number(row.status) === 0;
  let acceptedUsername = '';
  if (Number(row.accepted_uid) > 0) {
    const u = await db
      .prepare<{ username: string }>('SELECT username FROM bbs_user WHERE uid = ?')
      .bind(Number(row.accepted_uid))
      .first<{ username: string }>();
    acceptedUsername = String(u?.username ?? '');
  }
  return {
    tid: Number(row.tid),
    uid: Number(row.uid),
    amount: Number(row.amount),
    fee: Number(row.fee),
    status: Number(row.status),
    createDate: Number(row.create_date),
    expireDate: Number(row.expire_date),
    settleDate: Number(row.settle_date),
    acceptedPid: Number(row.accepted_pid),
    acceptedUid: Number(row.accepted_uid),
    acceptedUsername,
    canAccept: active && (isOwner || isStaff),
    canCancel: active && (isOwner || forumAccessMod(ctx, Number(forum.fid), 'allowtop')),
    expired: active && Number(row.expire_date) > 0 && Number(row.expire_date) <= nowTs,
  };
}

/** 列表页批量取悬赏摘要（v22）：一次 IN 查询覆盖整页主题，避免逐帖 N+1；
 *  bbs_thread_bounty 以 tid 为主键，每帖至多一行，Map 按 tid 索引。 */
export async function fetchThreadBountyMap(db: D1b, tids: number[]): Promise<Map<number, ThreadListBounty>> {
  const uniq = [...new Set(tids.map(Number).filter((t) => t > 0))];
  if (!uniq.length) return new Map();
  const r = await db
    .prepare<{ tid: number; amount: number; status: number }>(
      `SELECT tid,amount,status FROM bbs_thread_bounty WHERE tid IN (${uniq.map(() => '?').join(',')})`,
    )
    .bind(...uniq)
    .all();
  return new Map(r.results.map((b) => [Number(b.tid), { amount: Number(b.amount), status: Number(b.status) }]));
}

/* --------------------------------- 发帖冻结 --------------------------------- */

export interface BountyFreeze {
  amount: number;
  expireDate: number;
}

/** 发帖前校验悬赏金额与余额；功能关闭或未填金额返回 amount=0（调用方据此跳过冻结）。 */
export async function validateBountyForCreate(
  db: D1b,
  cache: Cache,
  uid: number,
  rawAmount: number,
): Promise<BountyFreeze> {
  const cfg = await loadBountyConfig(cache, db);
  const amount = Math.trunc(Number(rawAmount ?? 0));
  if (!cfg.enabled || amount <= 0) return { amount: 0, expireDate: 0 };
  if (!Number.isFinite(amount) || amount <= 0) throw new AppError(Code.VALIDATION_ERROR, t0('bounty.amountInvalid'));
  if (amount < cfg.min || amount > cfg.max) {
    throw new AppError(Code.VALIDATION_ERROR, t0('bounty.amountRange', { min: cfg.min, max: cfg.max }));
  }
  const u = await db
    .prepare<{ golds: number }>('SELECT golds FROM bbs_user WHERE uid = ?')
    .bind(uid)
    .first<{ golds: number }>();
  if (!u || Number(u.golds) < amount) {
    throw new AppError(Code.FORM_INSUFFICIENT_CREDITS, t0('credits.balanceInsufficient'));
  }
  const ts = Math.floor(Date.now() / 1000);
  return { amount, expireDate: cfg.expireDays > 0 ? ts + cfg.expireDays * 86400 : 0 };
}

/** 发帖冻结同批语句：① 余额守卫锚行(type17) ② 条件扣减 ③ 悬赏托管行。返回顺序固定，扣款为第 2 条。 */
export function buildFreezeStmts(db: D1b, a: { tid: number; uid: number; amount: number; expireDate: number; ts: number }): Stmt[] {
  const { tid, uid, amount, expireDate, ts } = a;
  const nonce = `bounty-freeze:${tid}`;
  return [
    db
      .prepare(
        `INSERT INTO bbs_user_pay (uid,status,num,type,credit_type,code,time,nonce)
         SELECT ?,1,?,17,2,?, ?,? FROM bbs_user WHERE uid = ? AND golds >= ?`,
      )
      .bind(uid, amount, `bounty:freeze:${tid}`, ts, nonce, uid, amount) as unknown as Stmt,
    db
      .prepare(
        `UPDATE bbs_user SET golds = ROUND(golds - ?, 1) WHERE uid = ? AND golds >= ?
         AND EXISTS (SELECT 1 FROM bbs_user_pay WHERE uid = ? AND nonce = ?)`,
      )
      .bind(amount, uid, amount, uid, nonce) as unknown as Stmt,
    db
      .prepare(
        `INSERT INTO bbs_thread_bounty (tid,uid,amount,fee,status,create_date,expire_date)
         VALUES (?,?,?,0,0,?,?)`,
      )
      .bind(tid, uid, amount, ts, expireDate) as unknown as Stmt,
  ];
}

/* --------------------------------- 采纳结算 --------------------------------- */

export interface AcceptBountyArgs {
  tid: number;
  pid: number;
  operator: { uid: number; gid: number };
  isStaff: boolean;
  subject: string;
  t: ApiT;
}

export interface BountySettleResult {
  duplicated: boolean;
  status: number;
  amount: number;
  fee: number;
  authorGold: number;
  acceptedUid: number;
}

/** 采纳最佳回复：status 0→1 抢锁 → 答主入账(type18)+平台抽成(type20)+通知，同批事务。 */
export async function acceptBountyCore(db: D1b, cache: Cache, a: AcceptBountyArgs): Promise<BountySettleResult> {
  const { tid, pid, operator, isStaff, subject, t } = a;
  const bounty = await db
    .prepare<BountyRow>('SELECT * FROM bbs_thread_bounty WHERE tid = ?')
    .bind(tid)
    .first<BountyRow>();
  if (!bounty) throw new AppError(Code.NOT_FOUND, t('bounty.notFound'));
  if (Number(bounty.status) !== 0) {
    return {
      duplicated: true,
      status: Number(bounty.status),
      amount: Number(bounty.amount),
      fee: Number(bounty.fee),
      authorGold: Number(bounty.amount) - Number(bounty.fee),
      acceptedUid: Number(bounty.accepted_uid),
    };
  }
  const cfg = await loadBountyConfig(cache, db);
  const isOwner = Number(operator.uid) === Number(bounty.uid);
  if (!isOwner && !isStaff) throw new AppError(Code.NO_PERMISSION, t('bounty.acceptForbidden'));
  // 版主「代采纳」受后台开关约束；楼主本人采纳自己主题不受此开关限制（但仍受禁自采纳硬规则约束）
  if (isStaff && !isOwner && cfg.allowStaffAccept !== 1) throw new AppError(Code.NO_PERMISSION, t('bounty.staffAcceptDisabled'));

  const post = await db
    .prepare<{ pid: number; tid: number; uid: number; isfirst: number; ok: number }>(
      'SELECT pid,tid,uid,isfirst,ok FROM bbs_post WHERE pid = ?',
    )
    .bind(pid)
    .first<{ pid: number; tid: number; uid: number; isfirst: number; ok: number }>();
  if (!post || Number(post.tid) !== tid || Number(post.isfirst) !== 0 || Number(post.ok) !== 1) {
    throw new AppError(Code.VALIDATION_ERROR, t('bounty.invalidReply'));
  }
  // 硬规则：悬赏发起人不能采纳自己的回复（防刷悬赏）；版主代采纳同样受限。
  if (Number(post.uid) === Number(bounty.uid)) throw new AppError(Code.VALIDATION_ERROR, t('bounty.selfNotAllowed'));

  const ts = Math.floor(Date.now() / 1000);
  const fee = cfg.feeRate > 0 ? Math.floor((Number(bounty.amount) * cfg.feeRate) / 100) : 0;
  const authorGold = Number(bounty.amount) - fee;

  // 抢锁：只有 status 0→1 成功的一次才放款（并发重复采纳幂等）
  const flip = await db
    .prepare(
      `UPDATE bbs_thread_bounty SET status = 1, accepted_pid = ?, accepted_uid = ?, operator_uid = ?,
       settle_date = ?, fee = ? WHERE tid = ? AND status = 0`,
    )
    .bind(pid, post.uid, operator.uid, ts, fee, tid)
    .run();
  if (Number((flip as { meta?: { changes?: number } }).meta?.changes ?? 0) === 0) {
    const cur = await db.prepare<BountyRow>('SELECT * FROM bbs_thread_bounty WHERE tid = ?').bind(tid).first<BountyRow>();
    return {
      duplicated: true,
      status: Number(cur?.status ?? 1),
      amount: Number(bounty.amount),
      fee: Number(cur?.fee ?? fee),
      authorGold: Number(bounty.amount) - Number(cur?.fee ?? fee),
      acceptedUid: Number(cur?.accepted_uid ?? post.uid),
    };
  }

  // 平台账户存在才抽成（不存在则 fee=0、全额给答主，保证资金守恒）
  let platformUid = 0;
  if (fee > 0) {
    const p = await db.prepare<{ uid: number }>('SELECT uid FROM bbs_user WHERE uid = 1').first<{ uid: number }>();
    if (p) platformUid = 1;
  }

  const stmts: Stmt[] = [];
  if (authorGold > 0) {
    stmts.push(
      db.prepare('UPDATE bbs_user SET golds = ROUND(golds + ?, 1) WHERE uid = ?').bind(authorGold, post.uid) as unknown as Stmt,
      db
        .prepare(
          `INSERT INTO bbs_user_pay (uid,status,num,type,credit_type,code,time,nonce)
           VALUES (?,1,?,18,2,?, ?,?)`,
        )
        .bind(post.uid, authorGold, `bounty:accept:${tid}`, ts, `bounty-accept:${tid}:${pid}`) as unknown as Stmt,
    );
  }
  if (platformUid && fee > 0) {
    stmts.push(
      db.prepare('UPDATE bbs_user SET golds = ROUND(golds + ?, 1) WHERE uid = 1').bind(fee) as unknown as Stmt,
      db
        .prepare(
          `INSERT INTO bbs_user_pay (uid,status,num,type,credit_type,code,time,nonce)
           VALUES (1,1,?,20,2,?, ?,?)`,
        )
        .bind(fee, `bounty:fee:${tid}`, ts, `bounty-fee:${tid}`) as unknown as Stmt,
    );
  }
  // 答主站内通知（同事务，type=99 其他）
  const topic = `<a href="/thread/${tid}">${escapeHtml(String(subject ?? ''))}</a>`;
  const noticeHtml = t('bounty.acceptedNotice', { amount: String(authorGold), topic });
  stmts.push(
    db
      .prepare('INSERT INTO bbs_notice (fromuid,recvuid,create_date,isread,type,message) VALUES (?,?,?,0,99,?)')
      .bind(operator.uid, post.uid, ts, noticeHtml) as unknown as Stmt,
  );
  await db.batch(stmts);

  await cache.del(`user:${post.uid}`);
  if (platformUid) await cache.del('user:1');
  return { duplicated: false, status: 1, amount: Number(bounty.amount), fee, authorGold, acceptedUid: Number(post.uid) };
}

/* --------------------------------- 退款（取消/过期/删帖） --------------------------------- */

export interface RefundBountyArgs {
  tid: number;
  /** 3=楼主/版主取消；2=过期退款 */
  targetStatus: 2 | 3;
  operatorUid: number;
  ts: number;
  /** 是否给楼主发退款通知（过期/版主代取消发；楼主自己取消/删帖不发） */
  notify: boolean;
  t: ApiT;
}

/** 退款核心：status 0→target 抢锁 → 楼主入账(type19)，同批事务。返回是否实际退款。 */
export async function refundBountyCore(db: D1b, cache: Cache, a: RefundBountyArgs): Promise<boolean> {
  const { tid, targetStatus, operatorUid, ts, notify, t } = a;
  const bounty = await db
    .prepare<BountyRow>('SELECT * FROM bbs_thread_bounty WHERE tid = ?')
    .bind(tid)
    .first<BountyRow>();
  if (!bounty || Number(bounty.status) !== 0) return false;

  const flip = await db
    .prepare('UPDATE bbs_thread_bounty SET status = ?, settle_date = ?, operator_uid = ? WHERE tid = ? AND status = 0')
    .bind(targetStatus, ts, operatorUid, tid)
    .run();
  if (Number((flip as { meta?: { changes?: number } }).meta?.changes ?? 0) === 0) return false;

  const amount = Number(bounty.amount);
  const stmts: Stmt[] = [
    db.prepare('UPDATE bbs_user SET golds = ROUND(golds + ?, 1) WHERE uid = ?').bind(amount, bounty.uid) as unknown as Stmt,
    db
      .prepare(
        `INSERT INTO bbs_user_pay (uid,status,num,type,credit_type,code,time,nonce)
         VALUES (?,1,?,19,2,?, ?,?)`,
      )
      .bind(bounty.uid, amount, `bounty:refund:${tid}`, ts, `bounty-refund:${tid}`) as unknown as Stmt,
  ];
  if (notify) {
    const noticeHtml = t('bounty.refundNotice', { amount: String(amount) });
    stmts.push(
      db
        .prepare('INSERT INTO bbs_notice (fromuid,recvuid,create_date,isread,type,message) VALUES (?,?,?,0,99,?)')
        .bind(operatorUid || 0, bounty.uid, ts, noticeHtml) as unknown as Stmt,
    );
  }
  await db.batch(stmts);
  await cache.del(`user:${bounty.uid}`);
  return true;
}

/** 楼主/版主主动取消（status=3）。 */
export async function cancelBountyCore(
  db: D1b,
  cache: Cache,
  args: { tid: number; operatorUid: number; isStaff: boolean; t: ApiT },
): Promise<{ duplicated: boolean; amount: number }> {
  const bounty = await db
    .prepare<BountyRow>('SELECT * FROM bbs_thread_bounty WHERE tid = ?')
    .bind(args.tid)
    .first<BountyRow>();
  if (!bounty) throw new AppError(Code.NOT_FOUND, args.t('bounty.notFound'));
  if (Number(bounty.status) !== 0) return { duplicated: true, amount: Number(bounty.amount) };
  const ts = Math.floor(Date.now() / 1000);
  const refunded = await refundBountyCore(db, cache, {
    tid: args.tid,
    targetStatus: 3,
    operatorUid: args.operatorUid,
    ts,
    notify: args.isStaff && Number(args.operatorUid) !== Number(bounty.uid),
    t: args.t,
  });
  return { duplicated: !refunded, amount: Number(bounty.amount) };
}

/** cronDaily：过期悬赏（status=0 且 expire_date<=now）逐条退款（status=2），失败隔离。 */
export async function refundExpiredBounties(db: D1b, cache: Cache, nowTs: number, limit = 100): Promise<number> {
  const rows = await db
    .prepare<{ tid: number; uid: number; amount: number }>(
      `SELECT tid,uid,amount FROM bbs_thread_bounty
       WHERE status = 0 AND expire_date > 0 AND expire_date <= ?
       ORDER BY expire_date ASC LIMIT ?`,
    )
    .bind(nowTs, limit)
    .all();
  let n = 0;
  for (const r of rows.results ?? []) {
    try {
      const ok = await refundBountyCore(db, cache, {
        tid: Number(r.tid),
        targetStatus: 2,
        operatorUid: 0,
        ts: nowTs,
        notify: true,
        t: t0,
      });
      if (ok) n += 1;
    } catch (e) {
      console.warn('[bounty] expire refund failed:', e instanceof Error ? e.message : e);
    }
  }
  return n;
}

/** 主题被真删时，若悬赏仍进行中则全额退款（已采纳 status=1 不退款，赏金已结算）。 */
export async function refundBountyForThreadDelete(
  db: D1b,
  cache: Cache,
  tid: number,
  operatorUid: number,
  ts: number,
): Promise<boolean> {
  const bounty = await db
    .prepare<{ status: number }>('SELECT status FROM bbs_thread_bounty WHERE tid = ?')
    .bind(tid)
    .first<{ status: number }>();
  if (!bounty || Number(bounty.status) !== 0) return false;
  return refundBountyCore(db, cache, { tid, targetStatus: 3, operatorUid, ts, notify: false, t: t0 });
}
