/**
 * v20 金币打赏路由级测试（POST /api/threads/:tid/tip）
 * 覆盖：未登录 / 自赏 / 余额不足 / 成功（type=14/15 + 通知）/ 幂等重复 nonce /
 *      日笔数与日总额频控 / 平台抽成（type=16）/ 功能关闭 / 非法 nonce / 金额越界。
 * 事务由 fakeD1Sql 的 db.batch（逐条 all() 回 meta.changes）模拟，真实 D1 由迁移与集成保证。
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { app } from '../src/index';
import { Code } from '@freeidx/shared';
import { fakeD1Sql, fakeKv, type SqlRule } from './helpers/fake-d1';
import { l0Clear } from '../src/core/cache';

const now = () => Math.floor(Date.now() / 1000);
const BUYER = { uid: 2, gid: 1, username: 'buyer', avatar: 0, password: 'x', salt: '', token_version: 0, email: 'b@x.c', threads: 0, posts: 0, credits: 1000, golds: 500, rmbs: 0 };
const GROUP_ADMIN = { gid: 1, name: '管理员', creditsfrom: 0, creditsto: 0, allowread: 1, allowthread: 1, allowpost: 1, allowattach: 1, allowdown: 1 };
const FORUM = { fid: 1, name: '默认版块', rank: 1, threads: 1, todayposts: 0, todaythreads: 0, brief: '', announcement: '', accesson: 0, orderby: 0, icon: 0, moduids: '', seo_title: '', seo_keywords: '' };
const TIP_CFG_FEE10 = JSON.stringify({ enabled: 1, min: 1, max: 10000, feeRate: 10, dailyLimit: 50, dailyAmount: 5000 });
const TIP_CFG_OFF = JSON.stringify({ enabled: 0, min: 1, max: 10000, feeRate: 0, dailyLimit: 50, dailyAmount: 5000 });

function rules(over: Record<string, Partial<SqlRule>> = {}): SqlRule[] {
  const base: SqlRule[] = [
    // —— 写语句默认成功（batch 内锚行/扣款/入账/抽成/通知）——
    { test: /INSERT INTO bbs_thread_reward/, rows: [], changes: 1 },
    { test: /INSERT INTO bbs_user_pay/, rows: [], changes: 1 },
    { test: /INSERT INTO bbs_notice/, rows: [], changes: 1 },
    { test: /UPDATE bbs_user SET/, rows: [], changes: 1 },
    // —— 精确读（^ 锚定，先于 viewer 宽规则）——
    { test: /^SELECT v FROM bbs_kv WHERE k = \?/, first: null },
    { test: /^SELECT fid,ok,uid,subject FROM bbs_thread WHERE tid = \?/, first: { fid: 1, ok: 1, uid: 7, subject: '测试主题' } },
    { test: /^SELECT uid,username FROM bbs_thread WHERE tid = \?/, first: { uid: 7, username: 'author' } },
    { test: /^SELECT COUNT\(\*\) AS c, COALESCE\(SUM\(num\),0\) AS s FROM bbs_user_pay WHERE uid = \? AND type = 14/, first: { c: 0, s: 0 } },
    { test: /^SELECT gold,fee FROM bbs_thread_reward WHERE tid = \? AND uid = \? AND biz_key = \?/, first: null },
    { test: /^SELECT uid FROM bbs_user WHERE uid = 1/, first: null },
    { test: /^SELECT golds FROM bbs_user WHERE uid = \?/, first: { golds: 500 } },
    // —— 缓存层 ——
    { test: /SELECT v FROM bbs_cache/, first: null },
    { test: /REPLACE INTO bbs_cache/, rows: [], changes: 1 },
    { test: /DELETE FROM bbs_cache/, rows: [], changes: 1 },
    // —— viewer / 装配 ——
    { test: /FROM bbs_session WHERE sid/, first: () => ({ uid: 2, last_date: now() }) },
    { test: /FROM bbs_user WHERE uid = \?/, first: () => BUYER },
    { test: /FROM bbs_group/, rows: [GROUP_ADMIN] },
    { test: /FROM bbs_forum ORDER BY/, rows: [FORUM] },
    { test: /bbs_forum_access/, rows: [] },
  ];
  if (!Object.keys(over).length) return base;
  return base.map((r) => {
    const patch = over[r.test.source];
    return patch ? ({ ...r, ...patch } as SqlRule) : r;
  });
}

function makeEnv(rs: SqlRule[]) {
  const { db, calls } = fakeD1Sql(rs);
  return { env: { DB: db, CACHE: fakeKv(), FILES: {}, SITE_URL: 'http://localhost' } as never, calls };
}

const headers = (): HeadersInit => ({ 'content-type': 'application/json', cookie: 'sid=sessB; csrf=tok123', 'x-csrf-token': 'tok123' });
const jsonOf = async (res: Response) => (await res.json()) as { code: number; message?: string } & Record<string, unknown>;
const body = (extra: Record<string, unknown> = {}) => JSON.stringify({ amount: 10, nonce: 'tip-abc12345', ...extra });

beforeEach(() => l0Clear());

describe('POST /api/threads/:tid/tip（金币打赏）', () => {
  it('未登录（session uid=0）→ NOT_LOGIN', async () => {
    const r = makeEnv(rules({ 'FROM bbs_session WHERE sid': { first: () => ({ uid: 0, last_date: now() }) } }));
    const res = await app.request('/api/threads/9/tip', { method: 'POST', headers: headers(), body: body() }, r.env);
    expect((await jsonOf(res)).code).toBe(Code.NOT_LOGIN);
  });

  it('打赏自己的帖子 → VALIDATION_ERROR，且不写奖励账本', async () => {
    const r = makeEnv(rules({
      '^SELECT fid,ok,uid,subject FROM bbs_thread WHERE tid = \\?': { first: { fid: 1, ok: 1, uid: 2, subject: '自己的主题' } },
      '^SELECT uid,username FROM bbs_thread WHERE tid = \\?': { first: { uid: 2, username: 'buyer' } },
    }));
    const res = await app.request('/api/threads/9/tip', { method: 'POST', headers: headers(), body: body() }, r.env);
    expect((await jsonOf(res)).code).toBe(Code.VALIDATION_ERROR);
    expect(r.calls.some((c) => /INSERT INTO bbs_thread_reward/.test(c.sql))).toBe(false);
  });

  it('余额不足（锚行 changes=0）→ FORM_INSUFFICIENT_CREDITS', async () => {
    const r = makeEnv(rules({ 'INSERT INTO bbs_user_pay': { rows: [], changes: 0 } }));
    const res = await app.request('/api/threads/9/tip', { method: 'POST', headers: headers(), body: body({ amount: 100 }) }, r.env);
    expect((await jsonOf(res)).code).toBe(Code.FORM_INSUFFICIENT_CREDITS);
  });

  it('成功（fee=0）：账本锚 + type=14 支出 / type=15 收入 + 扣款入账 + type=99 通知', async () => {
    const r = makeEnv(rules());
    const res = await app.request('/api/threads/9/tip', { method: 'POST', headers: headers(), body: body({ amount: 10 }) }, r.env);
    const j = await jsonOf(res);
    expect(j.code).toBe(Code.OK);
    const d = j.data as { duplicated: boolean; amount: number; fee: number; authorGold: number; balance: number };
    expect(d.duplicated).toBe(false);
    expect(d.amount).toBe(10);
    expect(d.fee).toBe(0);
    expect(d.authorGold).toBe(10);
    expect(d.balance).toBe(500);
    const sqls = r.calls.map((c) => c.sql).join('\n');
    expect(sqls).toMatch(/INSERT INTO bbs_thread_reward[\s\S]*biz_key/);
    expect(sqls).toMatch(/INSERT INTO bbs_user_pay[\s\S]*SELECT \?,1,\?,14,/);
    expect(sqls).toMatch(/INSERT INTO bbs_user_pay[\s\S]*SELECT \?,1,\?,15,/);
    expect(sqls).toMatch(/UPDATE bbs_user SET golds = ROUND\(golds - \?/);
    expect(sqls).toMatch(/UPDATE bbs_user SET golds = ROUND\(golds \+ \?/);
    expect(sqls).toMatch(/INSERT INTO bbs_notice[\s\S]*99/);
  });

  it('同 nonce 重复提交 → duplicated=true 幂等返回，不重复写账本/流水', async () => {
    const r = makeEnv(rules({
      '^SELECT gold,fee FROM bbs_thread_reward WHERE tid = \\? AND uid = \\? AND biz_key = \\?': { first: { gold: 10, fee: 0 } },
    }));
    const res = await app.request('/api/threads/9/tip', { method: 'POST', headers: headers(), body: body() }, r.env);
    const j = await jsonOf(res);
    expect(j.code).toBe(Code.OK);
    expect((j.data as { duplicated: boolean }).duplicated).toBe(true);
    expect(r.calls.some((c) => /INSERT INTO bbs_thread_reward/.test(c.sql))).toBe(false);
    expect(r.calls.some((c) => /INSERT INTO bbs_user_pay/.test(c.sql))).toBe(false);
  });

  it('当日笔数达上限 → RATE_LIMITED（写库前拦截）', async () => {
    const r = makeEnv(rules({
      '^SELECT COUNT\\(\\*\\) AS c, COALESCE\\(SUM\\(num\\),0\\) AS s FROM bbs_user_pay WHERE uid = \\? AND type = 14': { first: { c: 50, s: 0 } },
    }));
    const res = await app.request('/api/threads/9/tip', { method: 'POST', headers: headers(), body: body() }, r.env);
    expect((await jsonOf(res)).code).toBe(Code.RATE_LIMITED);
    expect(r.calls.some((c) => /INSERT INTO bbs_thread_reward/.test(c.sql))).toBe(false);
  });

  it('当日总额超限 → RATE_LIMITED', async () => {
    const r = makeEnv(rules({
      '^SELECT COUNT\\(\\*\\) AS c, COALESCE\\(SUM\\(num\\),0\\) AS s FROM bbs_user_pay WHERE uid = \\? AND type = 14': { first: { c: 3, s: 4990 } },
    }));
    const res = await app.request('/api/threads/9/tip', { method: 'POST', headers: headers(), body: body({ amount: 20 }) }, r.env);
    expect((await jsonOf(res)).code).toBe(Code.RATE_LIMITED);
  });

  it('平台抽成 10%：100 金币 → fee=10 / 作者实得 90，写 type=16 抽成流水', async () => {
    const r = makeEnv(rules({
      '^SELECT v FROM bbs_kv WHERE k = \\?': { first: (p: readonly unknown[]) => (String(p[0]) === 'tip_config' ? { v: TIP_CFG_FEE10 } : null) },
      '^SELECT uid FROM bbs_user WHERE uid = 1': { first: { uid: 1 } },
    }));
    const res = await app.request('/api/threads/9/tip', { method: 'POST', headers: headers(), body: body({ amount: 100 }) }, r.env);
    const j = await jsonOf(res);
    expect(j.code).toBe(Code.OK);
    const d = j.data as { fee: number; authorGold: number };
    expect(d.fee).toBe(10);
    expect(d.authorGold).toBe(90);
    const sqls = r.calls.map((c) => c.sql).join('\n');
    expect(sqls).toMatch(/INSERT INTO bbs_user_pay[\s\S]*SELECT 1,1,\?,16,/);
  });

  it('功能关闭（enabled=0）→ NO_PERMISSION', async () => {
    const r = makeEnv(rules({ '^SELECT v FROM bbs_kv WHERE k = \\?': { first: (p: readonly unknown[]) => (String(p[0]) === 'tip_config' ? { v: TIP_CFG_OFF } : null) } }));
    const res = await app.request('/api/threads/9/tip', { method: 'POST', headers: headers(), body: body() }, r.env);
    expect((await jsonOf(res)).code).toBe(Code.NO_PERMISSION);
  });

  it('nonce 非法（含特殊字符/过短）→ VALIDATION_ERROR', async () => {
    const r = makeEnv(rules());
    const res = await app.request('/api/threads/9/tip', { method: 'POST', headers: headers(), body: body({ nonce: 'bad!' }) }, r.env);
    expect((await jsonOf(res)).code).toBe(Code.VALIDATION_ERROR);
  });

  it('金额超单笔上限 → VALIDATION_ERROR', async () => {
    const r = makeEnv(rules());
    const res = await app.request('/api/threads/9/tip', { method: 'POST', headers: headers(), body: body({ amount: 99999 }) }, r.env);
    expect((await jsonOf(res)).code).toBe(Code.VALIDATION_ERROR);
  });
});
