/**
 * v21 悬赏发帖资金入口测试（函数级，直接驱动核心模块）：
 *  - validateBountyForCreate：功能关闭/未填金额→跳过冻结；NaN/越界→VALIDATION_ERROR；
 *    余额不足/用户缺失→FORM_INSUFFICIENT_CREDITS；合法→返回金额与过期时间。
 *  - buildFreezeStmts：发帖冻结固定 3 条同批语句（type=17 冻结流水 → 条件扣减守卫 → 悬赏托管行），
 *    锁定 SQL 形态与 bind 参数顺序，防止资金入口被改坏。
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { Code } from '@freeidx/shared';
import { fakeD1Sql, fakeKv, type SqlRule } from './helpers/fake-d1';
import { Cache, l0Clear } from '../src/core/cache';
import { validateBountyForCreate, buildFreezeStmts } from '../src/modules/thread/bounty';

const CFG = JSON.stringify({ enabled: 1, min: 1, max: 10000, feeRate: 0, expireDays: 7, allowStaffAccept: 1 });
const CFG_OFF = JSON.stringify({ enabled: 0, min: 1, max: 10000, feeRate: 0, expireDays: 7, allowStaffAccept: 1 });
const CFG_MIN5 = JSON.stringify({ enabled: 1, min: 5, max: 10000, feeRate: 0, expireDays: 7, allowStaffAccept: 1 });
const TS = 1_700_000_000;

function rules(cfg: string = CFG, golds: number | null = 100): SqlRule[] {
  return [
    // 配置缓存 L2 miss → 回源 bbs_kv → 回填 L2
    { test: /SELECT v FROM bbs_cache/, first: null },
    { test: /SELECT v FROM bbs_kv WHERE k = \?/, first: { v: cfg } },
    { test: /REPLACE INTO bbs_cache/, rows: [], changes: 1 },
    // 发帖人余额
    { test: /SELECT golds FROM bbs_user WHERE uid = \?/, first: golds === null ? null : { golds } },
    // 冻结同批语句（仅 buildFreezeStmts 执行时命中）
    { test: /INSERT INTO bbs_user_pay/, rows: [], changes: 1 },
    { test: /UPDATE bbs_user SET/, rows: [], changes: 1 },
    { test: /INSERT INTO bbs_thread_bounty/, rows: [], changes: 1 },
  ];
}

function makeCache(rs: SqlRule[]) {
  const { db, calls } = fakeD1Sql(rs);
  const d1 = db as never;
  const cache = new Cache({ DB: db, CACHE: fakeKv() } as never, d1);
  return { db: d1, cache, calls };
}

async function expectCode(fn: () => Promise<unknown>, code: number) {
  let err: unknown = null;
  try {
    await fn();
  } catch (e) {
    err = e;
  }
  expect(err, '应当抛出业务错误').toBeTruthy();
  expect((err as { code?: number }).code).toBe(code);
}

beforeEach(() => l0Clear());

describe('validateBountyForCreate（发帖悬赏校验）', () => {
  it('合法金额且余额充足 → 返回冻结金额与约 7 天过期时间', async () => {
    const { db, cache } = makeCache(rules());
    const f = await validateBountyForCreate(db, cache, 7, 10);
    expect(f.amount).toBe(10);
    expect(f.expireDate).toBeGreaterThan(Math.floor(Date.now() / 1000) + 6 * 86400);
  });

  it('功能关闭 → 即使填写金额也返回 amount=0（调用方跳过冻结）', async () => {
    const { db, cache } = makeCache(rules(CFG_OFF));
    const f = await validateBountyForCreate(db, cache, 7, 10);
    expect(f).toEqual({ amount: 0, expireDate: 0 });
  });

  it('未填金额（0）→ amount=0，不冻结', async () => {
    const { db, cache } = makeCache(rules());
    const f = await validateBountyForCreate(db, cache, 7, 0);
    expect(f).toEqual({ amount: 0, expireDate: 0 });
  });

  it('金额非数字（NaN）→ VALIDATION_ERROR', async () => {
    const { db, cache } = makeCache(rules());
    await expectCode(() => validateBountyForCreate(db, cache, 7, Number.NaN), Code.VALIDATION_ERROR);
  });

  it('低于后台下限（min=5，填 2）→ VALIDATION_ERROR', async () => {
    const { db, cache } = makeCache(rules(CFG_MIN5));
    await expectCode(() => validateBountyForCreate(db, cache, 7, 2), Code.VALIDATION_ERROR);
  });

  it('高于后台上限（max=10000，填 99999）→ VALIDATION_ERROR', async () => {
    const { db, cache } = makeCache(rules());
    await expectCode(() => validateBountyForCreate(db, cache, 7, 99999), Code.VALIDATION_ERROR);
  });

  it('余额不足（golds=3，悬赏 10）→ FORM_INSUFFICIENT_CREDITS', async () => {
    const { db, cache } = makeCache(rules(CFG, 3));
    await expectCode(() => validateBountyForCreate(db, cache, 7, 10), Code.FORM_INSUFFICIENT_CREDITS);
  });

  it('发帖用户不存在 → FORM_INSUFFICIENT_CREDITS', async () => {
    const { db, cache } = makeCache(rules(CFG, null));
    await expectCode(() => validateBountyForCreate(db, cache, 7, 10), Code.FORM_INSUFFICIENT_CREDITS);
  });
});

describe('buildFreezeStmts（发帖冻结同批语句）', () => {
  it('固定 3 条：type=17 冻结流水 → 条件扣减守卫 → 悬赏托管行，参数顺序正确', async () => {
    const { db, calls } = makeCache(rules());
    const expireDate = TS + 7 * 86400;
    const stmts = buildFreezeStmts(db, { tid: 9, uid: 7, amount: 10, expireDate, ts: TS });
    expect(stmts).toHaveLength(3);

    await (stmts[0] as unknown as { run: () => Promise<unknown> }).run();
    await (stmts[1] as unknown as { run: () => Promise<unknown> }).run();
    await (stmts[2] as unknown as { run: () => Promise<unknown> }).run();

    const c0 = calls[0]!;
    const c1 = calls[1]!;
    const c2 = calls[2]!;

    // ① 冻结流水（type=17，credit_type=2），SELECT 余额守卫
    expect(c0.sql).toMatch(/INSERT INTO bbs_user_pay/);
    expect(c0.sql).toMatch(/17,2/);
    expect(c0.params).toEqual([7, 10, 'bounty:freeze:9', TS, 'bounty-freeze:9', 7, 10]);

    // ② 条件扣减（golds >= ? 且存在同 nonce 冻结流水，防重复/超扣）
    expect(c1.sql).toMatch(/UPDATE bbs_user SET golds/);
    expect(c1.params).toEqual([10, 7, 10, 7, 'bounty-freeze:9']);

    // ③ 悬赏托管行
    expect(c2.sql).toMatch(/INSERT INTO bbs_thread_bounty/);
    expect(c2.params).toEqual([9, 7, 10, TS, expireDate]);
  });
});
