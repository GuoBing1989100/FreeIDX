/**
 * 发现页抽奖轮盘（v16，迁移 0048）。
 *
 * 数据模型：
 *  - bbs_lottery_config 单行(id=1)：开关 / 开放模式(0永久 1每日时段 2限时) / 每日次数 / 消耗币种与数额 / 时间窗 / 文案。
 *  - bbs_lottery_prize：奖品（1金币 2经验 3狗币rmbs分 4金币卡密），weight 权重、stock=-1 无限、win_count 累计中奖。
 *  - bbs_lottery_record：抽奖流水（奖品快照 + 发放额/卡密 + 消耗 + biz_key 幂等）。
 *
 * 安全口径：
 *  - 概率只在服务端按 weight 归一随机，前端仅负责转盘动画，无法指定奖品；
 *  - 抽奖为单 DB.batch() 事务：次数 / 库存 / 余额 / 幂等全部下推为 record INSERT...SELECT 的守卫，
 *    后续扣款/发放/库存语句再用 EXISTS(record uid,biz_key) 锚定；record 未插入则其余语句 0 行，整批无脏写；
 *  - biz_key(uid,biz_key) 唯一索引兜底双击/重试；金币卡中奖即生成 status=0 卡密（不自动兑换，用户去兑换中心输入）。
 */
import type { D1b, Stmt } from '../../core/db';
import type { Cache } from '../../core/cache';
import { genGoldCardCode, GOLD_CARD_AMOUNTS } from '../goldcard/core';

export interface LotteryConfig {
  id: number;
  enabled: number;
  mode: number;
  daily_limit: number;
  cost_credit_type: number;
  cost_amount: number;
  daily_start: number;
  daily_end: number;
  start_at: number;
  end_at: number;
  title: string;
  subtitle: string;
  big_win_threshold: number;
  big_win_limit: number;
  updated_at: number;
}

export interface LotteryPrize {
  id: number;
  name: string;
  reward_type: number;
  amount: number;
  weight: number;
  icon: string;
  sort: number;
  enabled: number;
  stock: number;
  win_count: number;
  create_date: number;
}

export interface LotteryRecord {
  id: number;
  uid: number;
  prize_id: number;
  prize_name: string;
  reward_type: number;
  reward_amount: number;
  card_code: string;
  cost: number;
  biz_key: string;
  create_date: number;
}

/** 公开大奖公示条目（v23）：join 用户昵称/头像；v24 纳入全部发奖类型，带出奖励类型供前端格式化 */
export interface LotteryBigWin {
  id: number;
  uid: number;
  username: string;
  avatar: number;
  prize_name: string;
  reward_type: number;
  reward_amount: number;
  create_date: number;
}

/** 大奖公示默认阈值与条数（后台可配，覆盖落库值） */
export const BIG_WIN_THRESHOLD = 50;
export const BIG_WIN_LIMIT = 10;

export interface LotteryCore {
  db: D1b;
  cache: Cache;
}

/** 出厂默认配置（表行缺失时返回，不写库；后台保存时 UPSERT） */
export const DEFAULT_CONFIG: LotteryConfig = {
  id: 1,
  enabled: 0,
  mode: 0,
  daily_limit: 1,
  cost_credit_type: 2,
  cost_amount: 0,
  daily_start: 0,
  daily_end: 86400,
  start_at: 0,
  end_at: 0,
  title: '',
  subtitle: '',
  big_win_threshold: BIG_WIN_THRESHOLD,
  big_win_limit: BIG_WIN_LIMIT,
  updated_at: 0,
};

const CONFIG_COLS =
  'id,enabled,mode,daily_limit,cost_credit_type,cost_amount,daily_start,daily_end,start_at,end_at,title,subtitle,big_win_threshold,big_win_limit,updated_at';

export async function getConfig(db: D1b): Promise<LotteryConfig> {
  const row = await db.prepare<LotteryConfig>(`SELECT ${CONFIG_COLS} FROM bbs_lottery_config WHERE id = 1`).first<LotteryConfig>();
  return row ? { ...DEFAULT_CONFIG, ...row } : { ...DEFAULT_CONFIG };
}

/** 后台保存配置：白名单字段 + 服务端校验/归一，返回保存后的整行 */
export async function saveConfig(db: D1b, input: Record<string, unknown>, ts: number): Promise<LotteryConfig> {
  const num = (v: unknown, d = 0): number => {
    const n = Number(v);
    return Number.isFinite(n) ? n : d;
  };
  const enabled = num(input.enabled, 0) === 1 ? 1 : 0;
  const mode = [0, 1, 2].includes(num(input.mode, 0)) ? Math.trunc(num(input.mode, 0)) : 0;
  const dailyLimit = Math.min(999, Math.max(0, Math.trunc(num(input.daily_limit, 1))));
  const costType = num(input.cost_credit_type, 2) === 3 ? 3 : 2;
  // 金币消耗允许一位小数；狗币（分）为整数
  const costAmount = costType === 3
    ? Math.max(0, Math.trunc(num(input.cost_amount, 0)))
    : Math.max(0, Math.round(num(input.cost_amount, 0) * 10) / 10);
  let dailyStart = Math.min(86399, Math.max(0, Math.trunc(num(input.daily_start, 0))));
  let dailyEnd = Math.min(86400, Math.max(0, Math.trunc(num(input.daily_end, 86400))));
  if (mode === 1 && dailyStart === dailyEnd) {
    dailyStart = 0;
    dailyEnd = 86400;
  }
  const startAt = Math.max(0, Math.trunc(num(input.start_at, 0)));
  let endAt = Math.max(0, Math.trunc(num(input.end_at, 0)));
  if (mode === 2 && endAt > 0 && startAt > 0 && endAt <= startAt) endAt = startAt + 1;
  const title = String(input.title ?? '').trim().slice(0, 40) || DEFAULT_CONFIG.title;
  const subtitle = String(input.subtitle ?? '').trim().slice(0, 120);
  const bigWinThreshold = Math.min(999_999, Math.max(1, Math.trunc(num(input.big_win_threshold, BIG_WIN_THRESHOLD))));
  const bigWinLimit = Math.min(50, Math.max(1, Math.trunc(num(input.big_win_limit, BIG_WIN_LIMIT))));

  await db
    .prepare(
      `INSERT INTO bbs_lottery_config
        (id,enabled,mode,daily_limit,cost_credit_type,cost_amount,daily_start,daily_end,start_at,end_at,title,subtitle,big_win_threshold,big_win_limit,updated_at)
       VALUES (1,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(id) DO UPDATE SET
        enabled=excluded.enabled, mode=excluded.mode, daily_limit=excluded.daily_limit,
        cost_credit_type=excluded.cost_credit_type, cost_amount=excluded.cost_amount,
        daily_start=excluded.daily_start, daily_end=excluded.daily_end,
        start_at=excluded.start_at, end_at=excluded.end_at,
        title=excluded.title, subtitle=excluded.subtitle,
        big_win_threshold=excluded.big_win_threshold, big_win_limit=excluded.big_win_limit,
        updated_at=excluded.updated_at`,
    )
    .bind(
      enabled, mode, dailyLimit, costType, costAmount, dailyStart, dailyEnd,
      startAt, endAt, title, subtitle, bigWinThreshold, bigWinLimit, ts,
    )
    .run();
  return getConfig(db);
}

export async function listPrizes(db: D1b, onlyEnabled = false): Promise<LotteryPrize[]> {
  const sql = `SELECT id,name,reward_type,amount,weight,icon,sort,enabled,stock,win_count,create_date
    FROM bbs_lottery_prize${onlyEnabled ? ' WHERE enabled = 1' : ''} ORDER BY sort ASC, id ASC`;
  const r = await db.prepare<LotteryPrize>(sql).all();
  return r.results;
}

/** 奖品入参校验/归一；返回错误文案 key（null=通过）。reward_type：0 谢谢参与 / 1 金币 / 2 经验 / 3 狗币(分) / 4 金币卡密 */
export function validatePrizeInput(input: Record<string, unknown>): string | null {
  const name = String(input.name ?? '').trim();
  if (!name) return 'lottery.prizeNameRequired';
  if (name.length > 30) return 'lottery.prizeNameTooLong';
  const type = Math.trunc(Number(input.reward_type ?? 0));
  if (![0, 1, 2, 3, 4].includes(type)) return 'lottery.prizeTypeInvalid';
  const amount = Number(input.amount ?? 0);
  if (type === 0) {
    // 谢谢参与：不发奖，数额必须为 0
    if (!Number.isFinite(amount) || amount !== 0) return 'lottery.prizeAmountInvalid';
  } else {
    if (!Number.isFinite(amount) || amount <= 0) return 'lottery.prizeAmountInvalid';
    if (type === 4 && !GOLD_CARD_AMOUNTS.includes(Math.trunc(amount) as (typeof GOLD_CARD_AMOUNTS)[number])) {
      return 'lottery.goldCardAmountInvalid';
    }
    if (type === 3 && Math.trunc(amount) !== amount) return 'lottery.rmbAmountInteger';
  }
  const weight = Math.trunc(Number(input.weight ?? 1));
  if (!Number.isFinite(weight) || weight < 1 || weight > 100000) return 'lottery.weightInvalid';
  const stock = Math.trunc(Number(input.stock ?? -1));
  if (!Number.isFinite(stock) || (stock !== -1 && stock < 0) || stock > 1_000_000) return 'lottery.stockInvalid';
  return null;
}

function prizeParams(input: Record<string, unknown>, ts: number) {
  const type = Math.trunc(Number(input.reward_type ?? 1));
  const rawAmount = Number(input.amount ?? 0);
  // 谢谢参与固定 0；狗币（分）与金币卡面额为整数；金币/经验保留一位小数
  const amount = type === 0 ? 0 : type === 3 || type === 4 ? Math.trunc(rawAmount) : Math.round(rawAmount * 10) / 10;
  return {
    name: String(input.name ?? '').trim().slice(0, 30),
    reward_type: type,
    amount,
    weight: Math.min(100000, Math.max(1, Math.trunc(Number(input.weight ?? 1)))),
    icon: String(input.icon ?? '').trim().slice(0, 200),
    sort: Math.min(9999, Math.max(0, Math.trunc(Number(input.sort ?? 0)))),
    enabled: Number(input.enabled ?? 1) === 1 ? 1 : 0,
    stock: Math.trunc(Number(input.stock ?? -1)),
    create_date: ts,
  };
}

export async function createPrize(db: D1b, input: Record<string, unknown>, ts: number): Promise<LotteryPrize> {
  const p = prizeParams(input, ts);
  const r = await db
    .prepare<{ id: number }>(
      `INSERT INTO bbs_lottery_prize (name,reward_type,amount,weight,icon,sort,enabled,stock,win_count,create_date)
       VALUES (?,?,?,?,?,?,?,?,0,?) RETURNING id`,
    )
    .bind(p.name, p.reward_type, p.amount, p.weight, p.icon, p.sort, p.enabled, p.stock, p.create_date)
    .all();
  const id = Number(r.results?.[0]?.id ?? 0);
  const row = await db.prepare<LotteryPrize>('SELECT * FROM bbs_lottery_prize WHERE id = ?').bind(id).first<LotteryPrize>();
  return row!;
}

export async function updatePrize(db: D1b, id: number, input: Record<string, unknown>): Promise<number> {
  const p = prizeParams(input, 0);
  const r = await db
    .prepare(
      `UPDATE bbs_lottery_prize SET name=?,reward_type=?,amount=?,weight=?,icon=?,sort=?,enabled=?,stock=? WHERE id=?`,
    )
    .bind(p.name, p.reward_type, p.amount, p.weight, p.icon, p.sort, p.enabled, p.stock, id)
    .run();
  return Number(r.meta?.changes ?? 0);
}

export async function deletePrize(db: D1b, id: number): Promise<number> {
  const r = await db.prepare('DELETE FROM bbs_lottery_prize WHERE id = ?').bind(id).run();
  return Number(r.meta?.changes ?? 0);
}

/** UTC+8 当日 0 点 unix 秒（中国站固定东八区，每日次数/时段按北京时间） */
export function dayStartCST(ts: number): number {
  return Math.floor((ts + 8 * 3600) / 86400) * 86400 - 8 * 3600;
}

/** 每日时段判定（支持跨零点，如 22:00-02:00） */
function inDailyWindow(sec: number, start: number, end: number): boolean {
  if (start === end) return true;
  if (start < end) return sec >= start && sec < end;
  return sec >= start || sec < end;
}

export interface OpenState {
  open: boolean;
  reason?: string;
  /** mode=1 时距下次开放/关闭的秒数（前端倒计时用，0 表示无） */
  nextIn?: number;
}

/** 活动开放判定（enabled + 模式时间窗） */
export function checkOpen(cfg: LotteryConfig, ts: number): OpenState {
  if (cfg.enabled !== 1) return { open: false, reason: 'lottery.disabled' };
  if (cfg.mode === 0) return { open: true };
  if (cfg.mode === 1) {
    const sec = (ts + 8 * 3600) % 86400;
    if (inDailyWindow(sec, cfg.daily_start, cfg.daily_end)) return { open: true };
    return { open: false, reason: 'lottery.closedWindow' };
  }
  // mode=2 限时起止
  if (cfg.start_at > 0 && ts < cfg.start_at) return { open: false, reason: 'lottery.notStarted' };
  if (cfg.end_at > 0 && ts >= cfg.end_at) return { open: false, reason: 'lottery.ended' };
  return { open: true };
}

/** 服务端权重随机：仅在启用、weight>0、有库存的奖品中按权重归一抽取 */
export function pickWeighted(prizes: LotteryPrize[], rnd: () => number = Math.random): LotteryPrize | null {
  const pool = prizes.filter((p) => p.enabled === 1 && p.weight > 0 && (p.stock < 0 || p.stock > 0));
  if (pool.length === 0) return null;
  const total = pool.reduce((s, p) => s + Math.max(1, Math.trunc(p.weight)), 0);
  let r = rnd() * total;
  for (const p of pool) {
    r -= Math.max(1, Math.trunc(p.weight));
    if (r < 0) return p;
  }
  return pool[pool.length - 1] ?? null;
}

export async function todayCount(db: D1b, uid: number, ts: number): Promise<number> {
  const row = await db
    .prepare<{ c: number }>('SELECT COUNT(*) AS c FROM bbs_lottery_record WHERE uid = ? AND create_date >= ?')
    .bind(uid, dayStartCST(ts))
    .first<{ c: number }>();
  return Number(row?.c ?? 0);
}

export async function listMyRecords(db: D1b, uid: number, limit: number, offset: number): Promise<LotteryRecord[]> {
  const r = await db
    .prepare<LotteryRecord>(
      `SELECT id,uid,prize_id,prize_name,reward_type,reward_amount,card_code,cost,biz_key,create_date
       FROM bbs_lottery_record WHERE uid = ? ORDER BY id DESC LIMIT ? OFFSET ?`,
    )
    .bind(uid, limit, offset)
    .all();
  return r.results;
}

/**
 * 公开大奖榜（v23；v24 纳入全部发奖类型、门槛/条数由配置传入）：
 * 排除谢谢参与(reward_type=0)，其余 1 金币 / 2 经验 / 3 狗币 / 4 金币卡 达到展示数额门槛上榜。
 * 门槛按展示单位比较：狗币按分存储，换算回狗币(÷100)后再比；金币/经验/卡密面额为原值。
 * 按中奖时间倒序取近 limit 条。LEFT JOIN 用户取昵称/头像；用户被删除时 username 回落空串，前端兜底。
 */
export async function listBigWins(
  db: D1b,
  threshold: number = BIG_WIN_THRESHOLD,
  limit: number = BIG_WIN_LIMIT,
): Promise<LotteryBigWin[]> {
  const r = await db
    .prepare<LotteryBigWin>(
      `SELECT r.id AS id, r.uid AS uid, u.username AS username, u.avatar AS avatar,
              r.prize_name AS prize_name, r.reward_type AS reward_type,
              r.reward_amount AS reward_amount, r.create_date AS create_date
       FROM bbs_lottery_record r
       LEFT JOIN bbs_user u ON u.uid = r.uid
       WHERE r.reward_type IN (1,2,3,4)
         AND CASE r.reward_type WHEN 3 THEN r.reward_amount / 100.0 ELSE r.reward_amount END >= ?
       ORDER BY r.id DESC LIMIT ?`,
    )
    .bind(Math.max(1, Number(threshold) || BIG_WIN_THRESHOLD), Math.max(1, Math.min(50, Math.trunc(limit))))
    .all();
  return r.results;
}

export async function listAllRecords(
  db: D1b,
  opts: { uid?: number; prizeId?: number; limit: number; offset: number },
): Promise<LotteryRecord[]> {
  const where: string[] = [];
  const params: (number | string)[] = [];
  if (opts.uid && opts.uid > 0) {
    where.push('uid = ?');
    params.push(opts.uid);
  }
  if (opts.prizeId && opts.prizeId > 0) {
    where.push('prize_id = ?');
    params.push(opts.prizeId);
  }
  const sql = `SELECT id,uid,prize_id,prize_name,reward_type,reward_amount,card_code,cost,biz_key,create_date
    FROM bbs_lottery_record${where.length ? ' WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT ? OFFSET ?`;
  const r = await db.prepare<LotteryRecord>(sql).bind(...params, opts.limit, opts.offset).all();
  return r.results;
}

export interface DrawSuccess {
  ok: true;
  record: LotteryRecord;
  prize: LotteryPrize;
  balances: { golds: number; credits: number; rmbs: number };
  todayCount: number;
  remain: number;
}
export type DrawResult = DrawSuccess | { ok: false; reason: string };

/**
 * 抽奖主流程（登录态由路由保证）：
 * 预检（开关/时间/次数/余额/奖品）→ 权重随机 → 单事务 batch（守卫下推 + 锚定）→ 读回余额。
 * 并发/双击的最终一致性由 SQL 守卫与 biz_key 唯一索引保证。
 */
export async function drawLottery(
  core: LotteryCore,
  uid: number,
  ts: number,
  bizKey: string,
): Promise<DrawResult> {
  const { db, cache } = core;
  const cfg = await getConfig(db);
  const open = checkOpen(cfg, ts);
  if (!open.open) return { ok: false, reason: open.reason ?? 'lottery.closed' };

  const prizes = await listPrizes(db, true);
  if (prizes.length === 0) return { ok: false, reason: 'lottery.noPrize' };

  const used = await todayCount(db, uid, ts);
  if (cfg.daily_limit > 0 && used >= cfg.daily_limit) return { ok: false, reason: 'lottery.dailyLimit' };

  const cost = Math.max(0, Number(cfg.cost_amount ?? 0));
  const costType = cfg.cost_credit_type === 3 ? 3 : 2;
  const costCol = costType === 3 ? 'rmbs' : 'golds';
  if (cost > 0) {
    const u = await db
      .prepare<{ v: number }>(`SELECT ${costCol} AS v FROM bbs_user WHERE uid = ?`)
      .bind(uid)
      .first<{ v: number }>();
    if (!u || Number(u.v) < cost) return { ok: false, reason: 'credits.insufficient' };
  }

  const prize = pickWeighted(prizes);
  if (!prize) return { ok: false, reason: 'lottery.noStock' };

  // 幂等预检（串行重试 / 双击的第二次请求）：同 (uid,biz_key) 已落库则原样返回，
  // 绝不重复发放金币/卡密或累计库存；并发同 biz_key 由下方唯一索引 + batch 原子回滚兜底。
  const existed = await db
    .prepare<LotteryRecord>('SELECT * FROM bbs_lottery_record WHERE uid = ? AND biz_key = ?')
    .bind(uid, bizKey)
    .first<LotteryRecord>();
  if (existed) {
    const replayPrizeRow = await db
      .prepare<LotteryPrize>('SELECT * FROM bbs_lottery_prize WHERE id = ?')
      .bind(existed.prize_id)
      .first<LotteryPrize>();
    const replayPrize: LotteryPrize = replayPrizeRow ?? {
      id: existed.prize_id,
      name: existed.prize_name,
      reward_type: existed.reward_type,
      amount: existed.reward_amount,
      weight: 0,
      icon: '',
      sort: 0,
      enabled: 1,
      stock: -1,
      win_count: 0,
      create_date: existed.create_date,
    };
    return buildSuccess(db, cache, uid, existed, replayPrize, ts, cfg);
  }

  const rewardAmount = Number(prize.amount);
  const cardCode = prize.reward_type === 4 ? genGoldCardCode() : '';
  const dayStart = dayStartCST(ts);
  const dailyFlag = cfg.daily_limit > 0 ? 1 : 0;
  const stockFlag = prize.stock >= 0 ? 1 : 0;
  const balanceFlag = cost > 0 ? 1 : 0;

  // ① 流水锚行：次数 / 库存 / 余额 / 幂等 / 用户存在 全部作为 INSERT...SELECT 守卫
  const recordSql = `INSERT INTO bbs_lottery_record
      (uid,prize_id,prize_name,reward_type,reward_amount,card_code,cost,biz_key,create_date)
    SELECT ?,?,?,?,?,?,?,?,?
    WHERE EXISTS (SELECT 1 FROM bbs_user WHERE uid = ?)
      AND (? = 0 OR (SELECT COUNT(*) FROM bbs_lottery_record WHERE uid = ? AND create_date >= ?) < ?)
      AND (? = 0 OR EXISTS (SELECT 1 FROM bbs_lottery_prize WHERE id = ? AND enabled = 1 AND (stock < 0 OR stock > 0)))
      AND (? = 0 OR EXISTS (SELECT 1 FROM bbs_user WHERE uid = ? AND ${costCol} >= ?))`;
  const recordParams: (number | string)[] = [
    uid, prize.id, prize.name, prize.reward_type, rewardAmount, cardCode, cost, bizKey, ts,
    uid,
    dailyFlag, uid, dayStart, cfg.daily_limit,
    stockFlag, prize.id,
    balanceFlag, uid, cost,
  ];

  const anchor = `EXISTS (SELECT 1 FROM bbs_lottery_record r WHERE r.uid = ? AND r.biz_key = ?)`;
  const stmts: Stmt[] = [db.prepare(recordSql).bind(...recordParams) as unknown as Stmt];

  // ② 扣消耗（余额条件 + 锚定流水）
  if (cost > 0) {
    const debitExpr = costType === 3 ? 'rmbs - ?' : 'ROUND(golds - ?, 1)';
    stmts.push(
      db
        .prepare(`UPDATE bbs_user SET ${costCol} = ${debitExpr} WHERE uid = ? AND ${costCol} >= ? AND ${anchor}`)
        .bind(cost, uid, cost, uid, bizKey) as unknown as Stmt,
    );
  }

  // ③ 中奖发放（锚定流水，record 未插入则 0 行）
  if (prize.reward_type === 1) {
    stmts.push(
      db
        .prepare(`UPDATE bbs_user SET golds = ROUND(golds + ?, 1) WHERE uid = ? AND ${anchor}`)
        .bind(rewardAmount, uid, uid, bizKey) as unknown as Stmt,
    );
  } else if (prize.reward_type === 2) {
    stmts.push(
      db
        .prepare(`UPDATE bbs_user SET credits = ROUND(credits + ?, 1) WHERE uid = ? AND ${anchor}`)
        .bind(rewardAmount, uid, uid, bizKey) as unknown as Stmt,
      db
        .prepare(
          `INSERT INTO bbs_point_log (uid,change,balance,reason,biz_key,create_date)
           SELECT uid, ?, credits, 'lottery', ?, ? FROM bbs_user WHERE uid = ? AND ${anchor}`,
        )
        .bind(rewardAmount, bizKey, ts, uid, uid, bizKey) as unknown as Stmt,
    );
  } else if (prize.reward_type === 3) {
    stmts.push(
      db
        .prepare(`UPDATE bbs_user SET rmbs = rmbs + ? WHERE uid = ? AND ${anchor}`)
        .bind(rewardAmount, uid, uid, bizKey) as unknown as Stmt,
    );
  } else if (prize.reward_type === 4) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO bbs_gold_card (code,amount,batch_no,status,create_date,expire_date)
           SELECT ?, ?, 'LOTTERY', 0, ?, 0 WHERE ${anchor}`,
        )
        .bind(cardCode, Math.trunc(rewardAmount), ts, uid, bizKey) as unknown as Stmt,
    );
  }

  // ④ 库存与累计中奖（无限库存只增 win_count）
  stmts.push(
    db
      .prepare(
        `UPDATE bbs_lottery_prize SET win_count = win_count + 1,
           stock = CASE WHEN stock >= 0 THEN stock - 1 ELSE stock END
         WHERE id = ? AND enabled = 1 AND ${anchor}`,
      )
      .bind(prize.id, uid, bizKey) as unknown as Stmt,
  );

  let results: { meta?: { changes?: number } }[];
  try {
    results = (await db.batch(stmts)) as unknown as { meta?: { changes?: number } }[];
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/UNIQUE constraint failed: bbs_lottery_record/i.test(msg)) {
      const exist = await db
        .prepare<LotteryRecord>('SELECT * FROM bbs_lottery_record WHERE uid = ? AND biz_key = ?')
        .bind(uid, bizKey)
        .first<LotteryRecord>();
      if (exist) return buildSuccess(db, cache, uid, exist, prize, ts, cfg);
    }
    throw e;
  }

  if (Number(results[0]?.meta?.changes ?? 0) !== 1) {
    // 幂等双击：同 biz_key 已有流水 → 原样返回（不重复发奖）
    const exist = await db
      .prepare<LotteryRecord>('SELECT * FROM bbs_lottery_record WHERE uid = ? AND biz_key = ?')
      .bind(uid, bizKey)
      .first<LotteryRecord>();
    if (exist) {
      const p = prizes.find((x) => x.id === exist.prize_id) ?? prize;
      return buildSuccess(db, cache, uid, exist, p, ts, cfg);
    }
    // 并发兜底：判定具体原因
    const cnt = await todayCount(db, uid, ts);
    if (cfg.daily_limit > 0 && cnt >= cfg.daily_limit) return { ok: false, reason: 'lottery.dailyLimit' };
    const stockRow = await db
      .prepare<{ stock: number }>('SELECT stock FROM bbs_lottery_prize WHERE id = ?')
      .bind(prize.id)
      .first<{ stock: number }>();
    if (stockRow && stockRow.stock >= 0 && stockRow.stock <= 0) return { ok: false, reason: 'lottery.noStock' };
    if (cost > 0) {
      const u = await db.prepare<{ v: number }>(`SELECT ${costCol} AS v FROM bbs_user WHERE uid = ?`).bind(uid).first<{ v: number }>();
      if (!u || Number(u.v) < cost) return { ok: false, reason: 'credits.insufficient' };
    }
    return { ok: false, reason: 'lottery.drawFailed' };
  }

  const record = await db
    .prepare<LotteryRecord>('SELECT * FROM bbs_lottery_record WHERE uid = ? AND biz_key = ?')
    .bind(uid, bizKey)
    .first<LotteryRecord>();
  if (!record) return { ok: false, reason: 'lottery.drawFailed' };
  return buildSuccess(db, cache, uid, record, prize, ts, cfg);
}

async function buildSuccess(
  db: D1b,
  cache: Cache,
  uid: number,
  record: LotteryRecord,
  prize: LotteryPrize,
  ts: number,
  cfg: LotteryConfig,
): Promise<DrawSuccess> {
  await cache.del(`user:${uid}`);
  const u = await db
    .prepare<{ golds: number; credits: number; rmbs: number }>('SELECT golds,credits,rmbs FROM bbs_user WHERE uid = ?')
    .bind(uid)
    .first<{ golds: number; credits: number; rmbs: number }>();
  const used = await todayCount(db, uid, ts);
  const remain = cfg.daily_limit > 0 ? Math.max(0, cfg.daily_limit - used) : -1;
  return {
    ok: true,
    record,
    prize,
    balances: {
      golds: Number(u?.golds ?? 0),
      credits: Number(u?.credits ?? 0),
      rmbs: Number(u?.rmbs ?? 0),
    },
    todayCount: used,
    remain,
  };
}
