/**
 * 金币卡系统（v8，迁移 0047）：后台按固定面额（10/20/50/100）批量生成卡密，
 * 前台输码兑换为金币（bbs_user.golds）。与 VIP 卡（extensions/card，强绑 plan_id、走订单履约）
 * 相互独立：
 *  - 金币卡只记面额 amount，兑换即入账金币，不产生订单/不延长 VIP；
 *  - 幂等由卡密原子认领（status 0→1，changes=1）保证，一张卡只能被兑换一次；
 *  - 入账走 creditDeltaStmts(creditType=2)（golds 无 point_log 账本）；认领成功后入账，
 *    入账异常 best-effort 回滚卡状态（status 1→0）以便用户重试。
 */
import type { D1b } from '../../core/db';
import type { Cache } from '../../core/cache';
import { creditDeltaStmts } from '../../core/points';
import { normalizeCardCode } from '../../extensions/card';

/** 后台允许的固定面额档位（金币）；服务端白名单校验，拒绝任意面额 */
export const GOLD_CARD_AMOUNTS = [10, 20, 50, 100] as const;

export interface GoldCardOut {
  id: number;
  code: string;
  amount: number;
  batch_no: string;
  status: number;
  redeemed_uid: number;
  redeemed_date: number;
  expire_date: number;
  create_date: number;
}

/** 卡密码生成：G 前缀区别于 VIP 卡（C 前缀），大写去歧义字符集（去除 I/O/0/1）。
 *  导出供抽奖轮盘（v16）中奖即生成金币卡密复用，保证全站卡密格式与去歧义字符集一致。 */
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export function genGoldCardCode(): string {
  let body = '';
  try {
    const a = new Uint8Array(12);
    crypto.getRandomValues(a);
    for (const b of a) body += ALPHABET[b % ALPHABET.length];
  } catch {
    for (let i = 0; i < 12; i++) body += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
  }
  return `G${body.slice(0, 4)}-${body.slice(4, 8)}-${body.slice(8, 12)}`;
}

interface GoldCardGenInput {
  amount: number;
  count: number;
  batchNo: string;
  expireDate: number;
}

/** 后台批量生成金币卡：一次 count 张，落库返回码文明文（生成时仅此一次回显给管理员） */
export async function generateGoldCards(db: D1b, input: GoldCardGenInput, ts: number): Promise<GoldCardOut[]> {
  const amount = GOLD_CARD_AMOUNTS.includes(input.amount as (typeof GOLD_CARD_AMOUNTS)[number]) ? input.amount : 0;
  const n = Math.max(1, Math.min(200, Math.trunc(input.count) || 1));
  const created: GoldCardOut[] = [];
  // 多值 INSERT 分段提交：每段 20 张（与 VIP 卡生成同口径，避 D1 单语句参数上限与查询预算）
  const SEG = 20;
  for (let off = 0; off < n; off += SEG) {
    const m = Math.min(SEG, n - off);
    const values = Array.from({ length: m }, () => '(?,?,?,0,?,?)').join(',');
    const params: (string | number)[] = [];
    for (let i = 0; i < m; i++) {
      const code = genGoldCardCode();
      params.push(code, amount, input.batchNo, ts, input.expireDate);
      created.push({
        id: 0,
        code,
        amount,
        batch_no: input.batchNo,
        status: 0,
        redeemed_uid: 0,
        redeemed_date: 0,
        expire_date: input.expireDate,
        create_date: ts,
      });
    }
    const r = await db
      .prepare<{ id: number }>(
        `INSERT INTO bbs_gold_card (code,amount,batch_no,status,create_date,expire_date) VALUES ${values} RETURNING id`,
      )
      .bind(...params)
      .all();
    const ids = (r.results ?? []).map((x) => Number(x.id));
    for (let i = 0; i < m; i++) {
      const row = created[off + i];
      if (row) row.id = ids[i] ?? 0;
    }
  }
  return created;
}

/** 后台金币卡列表：可选批次/状态过滤，有界分页守预算 */
export async function listGoldCards(
  db: D1b,
  opts: { batchNo?: string; status?: 0 | 1 | 2; limit: number; offset: number },
): Promise<GoldCardOut[]> {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (opts.batchNo) {
    where.push('batch_no = ?');
    params.push(opts.batchNo);
  }
  if (opts.status !== undefined) {
    where.push('status = ?');
    params.push(opts.status);
  }
  const sql = `SELECT id,code,amount,batch_no,status,redeemed_uid,redeemed_date,expire_date,create_date FROM bbs_gold_card${
    where.length ? ' WHERE ' + where.join(' AND ') : ''
  } ORDER BY id DESC LIMIT ? OFFSET ?`;
  const r = await db.prepare<GoldCardOut>(sql).bind(...params, opts.limit, opts.offset).all();
  return r.results;
}

/** 后台批量作废：仅未使用（status=0）可作废置 2；已使用卡保留账目，返回实际张数 */
export async function voidGoldCards(db: D1b, ids: number[], _ts: number): Promise<number> {
  if (!ids.length) return 0;
  const marks = ids.map(() => '?').join(',');
  const r = await db.prepare(`UPDATE bbs_gold_card SET status = 2 WHERE status = 0 AND id IN (${marks})`).bind(...ids).run();
  return Number(r.meta?.changes ?? 0);
}

/** 后台批量删除：仅未使用（0）/已作废（2）可删；已使用卡保留兑换账目，返回实际张数 */
export async function deleteGoldCards(db: D1b, ids: number[]): Promise<number> {
  if (!ids.length) return 0;
  const marks = ids.map(() => '?').join(',');
  const r = await db.prepare(`DELETE FROM bbs_gold_card WHERE status IN (0,2) AND id IN (${marks})`).bind(...ids).run();
  return Number(r.meta?.changes ?? 0);
}

export type GoldRedeemResult =
  | { ok: true; amount: number; code: string; golds: number }
  | { ok: false; reason: string };

/**
 * 前台兑换金币卡：校验 → 原子认领 → 金币入账。
 * reason 为 API 词典键（路由层 t() 翻译）：card.codeRequired / card.codeInvalid /
 * goldcard.void / goldcard.usedSelf / goldcard.usedOther / goldcard.expired。
 */
export async function redeemGoldCard(
  core: { db: D1b; cache: Cache },
  uid: number,
  rawCode: string,
  ts: number,
): Promise<GoldRedeemResult> {
  const code = normalizeCardCode(rawCode);
  if (!code) return { ok: false, reason: 'card.codeRequired' };
  const card = await core.db
    .prepare<GoldCardOut>(
      'SELECT id,code,amount,batch_no,status,redeemed_uid,redeemed_date,expire_date,create_date FROM bbs_gold_card WHERE code = ?',
    )
    .bind(code)
    .first<GoldCardOut>();
  if (!card) return { ok: false, reason: 'card.codeInvalid' };
  if (card.status === 2) return { ok: false, reason: 'goldcard.void' };
  if (card.status === 1) return { ok: false, reason: 'goldcard.used' };
  if (card.expire_date > 0 && card.expire_date <= ts) return { ok: false, reason: 'goldcard.expired' };

  // 原子认领：仅未使用且未过期的卡可置已用，changes=1 才算抢到（防并发重复兑换）
  const claim = await core.db
    .prepare(
      `UPDATE bbs_gold_card SET status = 1, redeemed_uid = ?, redeemed_date = ?
       WHERE code = ? AND status = 0 AND (expire_date = 0 OR expire_date > ?)`,
    )
    .bind(uid, ts, code, ts)
    .run();
  if (Number(claim.meta?.changes ?? 0) !== 1) return { ok: false, reason: 'card.codeInvalid' };

  // 金币入账（golds 仅余额 UPDATE，无 point_log；bizKey 对 golds 不生效，幂等由卡认领保证）
  const stmts = creditDeltaStmts(core, {
    uid,
    creditType: 2,
    change: Number(card.amount),
    reason: 'gold_card',
    bizKey: `goldcard:${code}`,
    ts,
  });
  try {
    await core.db.batch(stmts);
  } catch (e) {
    // 入账失败：回滚卡状态，允许用户换码/重试（best-effort；D1 持续故障时由对账/人工处理）
    await core.db
      .prepare('UPDATE bbs_gold_card SET status = 0, redeemed_uid = 0, redeemed_date = 0 WHERE code = ? AND status = 1')
      .bind(code)
      .run();
    throw e;
  }
  const u = await core.db
    .prepare<{ golds: number }>('SELECT golds FROM bbs_user WHERE uid = ?')
    .bind(uid)
    .first<{ golds: number }>();
  return { ok: true, amount: Number(card.amount), code, golds: Number(u?.golds ?? 0) };
}
