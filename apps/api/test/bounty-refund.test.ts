/**
 * v21 悬赏退款资金闭环函数级测试（不经过 HTTP，直接驱动核心模块）：
 *  - 主题真删 refundBountyForThreadDelete：进行中(status=0)→全额退款 type=19、不发通知；
 *    无悬赏 / 已采纳(status=1)→不退款（赏金已结算）。
 *  - 过期 cron refundExpiredBounties：到期行逐条退款 status=2 + type=19 + 通知；
 *    空列表返回 0；抢锁翻转 changes=0（并发已处理）时不计入、不放款。
 * 退款核心 refundBountyCore 的 flip 条件守卫 + 同批入账由 fakeD1Sql 的 run/all 元数据模拟。
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { fakeD1Sql, fakeKv, type SqlRule } from './helpers/fake-d1';
import { Cache, l0Clear } from '../src/core/cache';
import { refundBountyForThreadDelete, refundExpiredBounties } from '../src/modules/thread/bounty';

const TS = 1_700_000_000;
const BOUNTY_ROW = {
  tid: 11, uid: 7, amount: 5, fee: 0, status: 0,
  accepted_pid: 0, accepted_uid: 0, create_date: TS - 100, expire_date: TS + 86400, settle_date: 0,
};

function rules(over: Record<string, Partial<SqlRule>> = {}): SqlRule[] {
  const base: SqlRule[] = [
    // 过期列表（.all 结果集）
    { test: /SELECT tid,uid,amount FROM bbs_thread_bounty/, rows: [BOUNTY_ROW] },
    // 删帖前置状态点查
    { test: /SELECT status FROM bbs_thread_bounty/, first: { status: 0 } },
    // 退款核心行
    { test: /SELECT \* FROM bbs_thread_bounty WHERE tid = \?/, first: BOUNTY_ROW },
    // 抢锁翻转（条件 UPDATE，meta.changes 模拟是否抢到）
    { test: /UPDATE bbs_thread_bounty SET status = \?, settle_date/, rows: [], changes: 1 },
    // 同批入账：金币回补 + type=19 退款流水 + 可选通知
    { test: /UPDATE bbs_user SET/, rows: [], changes: 1 },
    { test: /INSERT INTO bbs_user_pay/, rows: [], changes: 1 },
    { test: /INSERT INTO bbs_notice/, rows: [], changes: 1 },
    // 缓存失效（L0/L2，L1 走 fakeKv）
    { test: /DELETE FROM bbs_cache/, rows: [], changes: 1 },
    { test: /SELECT v FROM bbs_cache/, first: null },
    { test: /REPLACE INTO bbs_cache/, rows: [], changes: 1 },
    { test: /SELECT v FROM bbs_kv/, first: null },
  ];
  if (!Object.keys(over).length) return base;
  return base.map((r) => {
    const patch = over[r.test.source];
    return patch ? ({ ...r, ...patch } as SqlRule) : r;
  });
}

function makeCache(rs: SqlRule[]) {
  const { db, calls } = fakeD1Sql(rs);
  const d1 = db as never; // 测试替身满足运行时面，D1b 包装类型仅在生产装配层强制
  const cache = new Cache({ DB: db, CACHE: fakeKv() } as never, d1);
  return { db: d1, cache, calls };
}

const flipOf = (calls: { sql: string; params: readonly unknown[] }[]) =>
  calls.find((c) => /UPDATE bbs_thread_bounty SET status/.test(c.sql));
const payOf = (calls: { sql: string; params: readonly unknown[] }[]) =>
  calls.find((c) => /INSERT INTO bbs_user_pay/.test(c.sql));

beforeEach(() => l0Clear());

describe('refundBountyForThreadDelete（主题真删退款）', () => {
  it('悬赏进行中 → 翻转 status=3、type=19 全额退款、不发通知', async () => {
    const { db, cache, calls } = makeCache(rules());
    const ok = await refundBountyForThreadDelete(db, cache, 11, 1, TS);
    expect(ok).toBe(true);

    const flip = flipOf(calls);
    expect(flip).toBeTruthy();
    expect(flip!.params[0]).toBe(3); // 删帖/取消目标状态

    const pay = payOf(calls);
    expect(pay).toBeTruthy();
    expect(pay!.sql).toMatch(/19,2,/); // type=19 退款支出
    expect(pay!.params).toContain('bounty:refund:11');

    // 删帖退款为静默退款，不写站内通知
    expect(calls.some((c) => /INSERT INTO bbs_notice/.test(c.sql))).toBe(false);
  });

  it('无悬赏记录 → false，不翻转、不放款', async () => {
    const { db, cache, calls } = makeCache(rules({
      'SELECT status FROM bbs_thread_bounty': { first: null },
    }));
    const ok = await refundBountyForThreadDelete(db, cache, 99, 1, TS);
    expect(ok).toBe(false);
    expect(flipOf(calls)).toBeUndefined();
    expect(payOf(calls)).toBeUndefined();
  });

  it('悬赏已采纳(status=1) → false，赏金已结算不重复退款', async () => {
    const { db, cache, calls } = makeCache(rules({
      'SELECT status FROM bbs_thread_bounty': { first: { status: 1 } },
    }));
    const ok = await refundBountyForThreadDelete(db, cache, 11, 1, TS);
    expect(ok).toBe(false);
    expect(flipOf(calls)).toBeUndefined();
    expect(payOf(calls)).toBeUndefined();
  });
});

describe('refundExpiredBounties（过期 cron 退款）', () => {
  it('到期进行中悬赏 → status=2、type=19 退款并通知，返回处理数 1', async () => {
    const { db, cache, calls } = makeCache(rules());
    const n = await refundExpiredBounties(db, cache, TS, 100);
    expect(n).toBe(1);

    const flip = flipOf(calls);
    expect(flip).toBeTruthy();
    expect(flip!.params[0]).toBe(2); // 过期退款目标状态

    const pay = payOf(calls);
    expect(pay).toBeTruthy();
    expect(pay!.sql).toMatch(/19,2,/);
    expect(pay!.params).toContain('bounty:refund:11');

    // 过期退款需通知楼主
    expect(calls.some((c) => /INSERT INTO bbs_notice/.test(c.sql))).toBe(true);
  });

  it('无到期行 → 返回 0，不产生任何写操作', async () => {
    const { db, cache, calls } = makeCache(rules({
      'SELECT tid,uid,amount FROM bbs_thread_bounty': { rows: [] },
    }));
    const n = await refundExpiredBounties(db, cache, TS);
    expect(n).toBe(0);
    expect(flipOf(calls)).toBeUndefined();
    expect(payOf(calls)).toBeUndefined();
  });

  it('抢锁翻转 changes=0（并发已处理）→ 不计入、不放款', async () => {
    const { db, cache, calls } = makeCache(rules({
      'UPDATE bbs_thread_bounty SET status = \\?, settle_date': { changes: 0 },
    }));
    const n = await refundExpiredBounties(db, cache, TS);
    expect(n).toBe(0);
    expect(payOf(calls)).toBeUndefined();
    expect(calls.some((c) => /INSERT INTO bbs_notice/.test(c.sql))).toBe(false);
  });
});
