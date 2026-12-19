/**
 * v21 悬赏帖路由级测试（POST /api/threads/:tid/bounty/accept|cancel、GET /api/bounty/config）
 * 覆盖：未登录 / 楼主自采纳拒绝 / 无权用户拒绝 / 版主代采纳成功（type=18 + 通知 + 抢锁）/
 *      平台抽成（type=18 净额 + type=20）/ 重复采纳幂等 / 版主代采纳开关关闭 / pid 缺失 /
 *      楼主取消退款（type=19，不发通知）/ 无权取消 / 已取消幂等 / 版主代取消退款+通知 /
 *      公开配置脱敏（不下发 feeRate）。
 * 事务由 fakeD1Sql 的 db.batch（逐条 all() 回 meta.changes）模拟，真实 D1 由迁移与集成保证。
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { app } from '../src/index';
import { Code } from '@freeidx/shared';
import { fakeD1Sql, fakeKv, type SqlRule } from './helpers/fake-d1';
import { l0Clear } from '../src/core/cache';

const now = () => Math.floor(Date.now() / 1000);
const VIEWER = { uid: 2, gid: 1, username: 'staff', avatar: 0, password: 'x', salt: '', token_version: 0, email: 's@x.c', threads: 0, posts: 0, credits: 1000, golds: 500 };
const GROUP_ADMIN = { gid: 1, name: '管理员', creditsfrom: 0, creditsto: 0, allowread: 1, allowthread: 1, allowpost: 1, allowattach: 1, allowdown: 1, allowtop: 1 };
const GROUP_USER = { gid: 101, name: '普通会员', creditsfrom: 0, creditsto: 0, allowread: 1, allowthread: 1, allowpost: 1, allowattach: 1, allowdown: 1, allowtop: 0 };
const FORUM = { fid: 1, name: '默认版块', rank: 1, threads: 1, todayposts: 0, todaythreads: 0, brief: '', announcement: '', accesson: 0, orderby: 0, icon: 0, moduids: '', seo_title: '', seo_keywords: '' };
const THREAD = { fid: 1, ok: 1, uid: 7, subject: '悬赏主题' };
const BOUNTY_ACTIVE = { tid: 9, uid: 7, amount: 10, fee: 0, status: 0, accepted_pid: 0, accepted_uid: 0, create_date: now() - 100, expire_date: now() + 86400, settle_date: 0 };
const POST_OTHER = { pid: 100, tid: 9, uid: 3, isfirst: 0, ok: 1 };
const POST_SELF = { pid: 101, tid: 9, uid: 7, isfirst: 0, ok: 1 };
const CFG_FEE10 = JSON.stringify({ enabled: 1, min: 1, max: 10000, feeRate: 10, expireDays: 7, allowStaffAccept: 1 });
const CFG_STAFF_OFF = JSON.stringify({ enabled: 1, min: 1, max: 10000, feeRate: 0, expireDays: 7, allowStaffAccept: 0 });

function rules(over: Record<string, Partial<SqlRule>> = {}): SqlRule[] {
  const base: SqlRule[] = [
    // —— 写语句默认成功（batch 内入账/抽成/退款/通知；flip 抢锁单独给 changes）——
    { test: /INSERT INTO bbs_user_pay/, rows: [], changes: 1 },
    { test: /INSERT INTO bbs_notice/, rows: [], changes: 1 },
    { test: /UPDATE bbs_user SET/, rows: [], changes: 1 },
    { test: /INSERT INTO bbs_thread_bounty/, rows: [], changes: 1 },
    { test: /UPDATE bbs_thread_bounty SET status = 1/, rows: [], changes: 1 },
    { test: /UPDATE bbs_thread_bounty SET status = \?, settle_date/, rows: [], changes: 1 },
    // —— 精确读（^ 锚定，先于 viewer 宽规则）——
    { test: /^SELECT v FROM bbs_kv WHERE k = \?/, first: null },
    { test: /^SELECT fid,ok,uid,subject FROM bbs_thread WHERE tid = \?/, first: THREAD },
    { test: /^SELECT fid,ok,uid FROM bbs_thread WHERE tid = \?/, first: { fid: 1, ok: 1, uid: 7 } },
    { test: /^SELECT \* FROM bbs_thread_bounty WHERE tid = \?/, first: BOUNTY_ACTIVE },
    { test: /^SELECT pid,tid,uid,isfirst,ok FROM bbs_post WHERE pid = \?/, first: POST_OTHER },
    { test: /^SELECT uid FROM bbs_user WHERE uid = 1/, first: null },
    // —— 缓存层 ——
    { test: /SELECT v FROM bbs_cache/, first: null },
    { test: /REPLACE INTO bbs_cache/, rows: [], changes: 1 },
    { test: /DELETE FROM bbs_cache/, rows: [], changes: 1 },
    // —— viewer / 装配 ——
    { test: /FROM bbs_session WHERE sid/, first: () => ({ uid: 2, last_date: now() }) },
    { test: /FROM bbs_user WHERE uid = \?/, first: () => VIEWER },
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
const acceptBody = (extra: Record<string, unknown> = {}) => JSON.stringify({ pid: 100, ...extra });

beforeEach(() => l0Clear());

describe('POST /api/threads/:tid/bounty/accept（采纳最佳答案）', () => {
  it('未登录（session uid=0）→ NOT_LOGIN', async () => {
    const r = makeEnv(rules({ 'FROM bbs_session WHERE sid': { first: () => ({ uid: 0, last_date: now() }) } }));
    const res = await app.request('/api/threads/9/bounty/accept', { method: 'POST', headers: headers(), body: acceptBody() }, r.env);
    expect((await jsonOf(res)).code).toBe(Code.NOT_LOGIN);
  });

  it('楼主采纳自己的回复 → VALIDATION_ERROR（selfNotAllowed），且不执行抢锁/放款', async () => {
    const r = makeEnv(rules({
      'FROM bbs_session WHERE sid': { first: () => ({ uid: 7, last_date: now() }) },
      'FROM bbs_user WHERE uid = \\?': { first: () => ({ ...VIEWER, uid: 7 }) },
      '^SELECT pid,tid,uid,isfirst,ok FROM bbs_post WHERE pid = \\?': { first: POST_SELF },
    }));
    const res = await app.request('/api/threads/9/bounty/accept', { method: 'POST', headers: headers(), body: acceptBody({ pid: 101 }) }, r.env);
    expect((await jsonOf(res)).code).toBe(Code.VALIDATION_ERROR);
    expect(r.calls.some((c) => /UPDATE bbs_thread_bounty SET status = 1/.test(c.sql))).toBe(false);
    expect(r.calls.some((c) => /18,2,/.test(c.sql))).toBe(false);
  });

  it('非楼主且非版主（普通组）→ NO_PERMISSION，不进结算', async () => {
    const r = makeEnv(rules({
      'FROM bbs_user WHERE uid = \\?': { first: () => ({ ...VIEWER, gid: 101 }) },
      'FROM bbs_group': { rows: [GROUP_USER] },
    }));
    const res = await app.request('/api/threads/9/bounty/accept', { method: 'POST', headers: headers(), body: acceptBody() }, r.env);
    expect((await jsonOf(res)).code).toBe(Code.NO_PERMISSION);
    expect(r.calls.some((c) => /UPDATE bbs_thread_bounty SET status = 1/.test(c.sql))).toBe(false);
  });

  it('版主代采纳成功（fee=0）：抢锁 status=1 + type=18 入账 + 通知', async () => {
    const r = makeEnv(rules());
    const res = await app.request('/api/threads/9/bounty/accept', { method: 'POST', headers: headers(), body: acceptBody() }, r.env);
    const j = await jsonOf(res);
    expect(j.code).toBe(Code.OK);
    const d = j.data as { duplicated: boolean; amount: number; fee: number; authorGold: number; acceptedUid: number };
    expect(d.duplicated).toBe(false);
    expect(d.amount).toBe(10);
    expect(d.fee).toBe(0);
    expect(d.authorGold).toBe(10);
    expect(d.acceptedUid).toBe(3);
    const sqls = r.calls.map((c) => c.sql).join('\n');
    expect(sqls).toMatch(/UPDATE bbs_thread_bounty SET status = 1/);
    expect(sqls).toMatch(/INSERT INTO bbs_user_pay[\s\S]*18,2,/);
    expect(sqls).toMatch(/UPDATE bbs_user SET golds = ROUND\(golds \+ \?/);
    expect(sqls).toMatch(/INSERT INTO bbs_notice[\s\S]*99/);
  });

  it('采纳抽成 fee=10%（amount=100）：答主 type=18 净额 90，平台 type=20 抽成 10', async () => {
    const r = makeEnv(rules({
      '^SELECT v FROM bbs_kv WHERE k = \\?': { first: { v: CFG_FEE10 } },
      '^SELECT \\* FROM bbs_thread_bounty WHERE tid = \\?': { first: { ...BOUNTY_ACTIVE, amount: 100 } },
      '^SELECT uid FROM bbs_user WHERE uid = 1': { first: { uid: 1 } },
    }));
    const res = await app.request('/api/threads/9/bounty/accept', { method: 'POST', headers: headers(), body: acceptBody() }, r.env);
    const j = await jsonOf(res);
    expect(j.code).toBe(Code.OK);
    const d = j.data as { fee: number; authorGold: number };
    expect(d.fee).toBe(10);
    expect(d.authorGold).toBe(90);
    const pay18 = r.calls.find((c) => /18,2,/.test(c.sql));
    const pay20 = r.calls.find((c) => /20,2,/.test(c.sql));
    expect(pay18).toBeTruthy();
    expect(pay20).toBeTruthy();
    expect(pay18!.params).toContain(90);
    expect(pay20!.params).toContain(10);
  });

  it('悬赏已采纳（status=1）重复提交 → duplicated=true 幂等，不重复抢锁/放款', async () => {
    const r = makeEnv(rules({
      '^SELECT \\* FROM bbs_thread_bounty WHERE tid = \\?': { first: { ...BOUNTY_ACTIVE, status: 1, accepted_pid: 100, accepted_uid: 3 } },
    }));
    const res = await app.request('/api/threads/9/bounty/accept', { method: 'POST', headers: headers(), body: acceptBody() }, r.env);
    const j = await jsonOf(res);
    expect(j.code).toBe(Code.OK);
    expect((j.data as { duplicated: boolean }).duplicated).toBe(true);
    expect(r.calls.some((c) => /UPDATE bbs_thread_bounty SET status = 1/.test(c.sql))).toBe(false);
    expect(r.calls.some((c) => /18,2,/.test(c.sql))).toBe(false);
  });

  it('版主代采纳但后台关闭 allowStaffAccept → NO_PERMISSION（staffAcceptDisabled）', async () => {
    const r = makeEnv(rules({
      '^SELECT v FROM bbs_kv WHERE k = \\?': { first: { v: CFG_STAFF_OFF } },
    }));
    const res = await app.request('/api/threads/9/bounty/accept', { method: 'POST', headers: headers(), body: acceptBody() }, r.env);
    expect((await jsonOf(res)).code).toBe(Code.NO_PERMISSION);
    expect(r.calls.some((c) => /UPDATE bbs_thread_bounty SET status = 1/.test(c.sql))).toBe(false);
  });

  it('缺少 pid → VALIDATION_ERROR（pidRequired）', async () => {
    const r = makeEnv(rules());
    const res = await app.request('/api/threads/9/bounty/accept', { method: 'POST', headers: headers(), body: JSON.stringify({}) }, r.env);
    expect((await jsonOf(res)).code).toBe(Code.VALIDATION_ERROR);
  });
});

describe('POST /api/threads/:tid/bounty/cancel（取消悬赏退款）', () => {
  it('楼主取消进行中悬赏：抢锁 status=3 + type=19 全额退款，楼主自取消不发通知', async () => {
    const r = makeEnv(rules({
      'FROM bbs_session WHERE sid': { first: () => ({ uid: 7, last_date: now() }) },
      'FROM bbs_user WHERE uid = \\?': { first: () => ({ ...VIEWER, uid: 7 }) },
    }));
    const res = await app.request('/api/threads/9/bounty/cancel', { method: 'POST', headers: headers(), body: JSON.stringify({}) }, r.env);
    const j = await jsonOf(res);
    expect(j.code).toBe(Code.OK);
    expect((j.data as { duplicated: boolean; amount: number }).duplicated).toBe(false);
    const sqls = r.calls.map((c) => c.sql).join('\n');
    expect(sqls).toMatch(/UPDATE bbs_thread_bounty SET status = \?, settle_date/);
    expect(sqls).toMatch(/INSERT INTO bbs_user_pay[\s\S]*19,2,/);
    expect(r.calls.some((c) => /INSERT INTO bbs_notice/.test(c.sql))).toBe(false);
  });

  it('非楼主且非版主取消 → NO_PERMISSION', async () => {
    const r = makeEnv(rules({
      'FROM bbs_user WHERE uid = \\?': { first: () => ({ ...VIEWER, gid: 101 }) },
      'FROM bbs_group': { rows: [GROUP_USER] },
    }));
    const res = await app.request('/api/threads/9/bounty/cancel', { method: 'POST', headers: headers(), body: JSON.stringify({}) }, r.env);
    expect((await jsonOf(res)).code).toBe(Code.NO_PERMISSION);
    expect(r.calls.some((c) => /19,2,/.test(c.sql))).toBe(false);
  });

  it('悬赏已取消（status=3）重复取消 → duplicated=true，不重复退款', async () => {
    const r = makeEnv(rules({
      'FROM bbs_session WHERE sid': { first: () => ({ uid: 7, last_date: now() }) },
      'FROM bbs_user WHERE uid = \\?': { first: () => ({ ...VIEWER, uid: 7 }) },
      '^SELECT \\* FROM bbs_thread_bounty WHERE tid = \\?': { first: { ...BOUNTY_ACTIVE, status: 3 } },
    }));
    const res = await app.request('/api/threads/9/bounty/cancel', { method: 'POST', headers: headers(), body: JSON.stringify({}) }, r.env);
    const j = await jsonOf(res);
    expect(j.code).toBe(Code.OK);
    expect((j.data as { duplicated: boolean }).duplicated).toBe(true);
    expect(r.calls.some((c) => /19,2,/.test(c.sql))).toBe(false);
  });

  it('版主代取消（operator≠楼主）：type=19 退款 + 退款通知', async () => {
    const r = makeEnv(rules());
    const res = await app.request('/api/threads/9/bounty/cancel', { method: 'POST', headers: headers(), body: JSON.stringify({}) }, r.env);
    const j = await jsonOf(res);
    expect(j.code).toBe(Code.OK);
    expect((j.data as { duplicated: boolean }).duplicated).toBe(false);
    const sqls = r.calls.map((c) => c.sql).join('\n');
    expect(sqls).toMatch(/INSERT INTO bbs_user_pay[\s\S]*19,2,/);
    expect(sqls).toMatch(/INSERT INTO bbs_notice[\s\S]*99/);
  });
});

describe('GET /api/bounty/config（公开配置）', () => {
  it('游客可读取，仅下发 enabled/min/max/expireDays，不含 feeRate', async () => {
    const r = makeEnv(rules());
    const res = await app.request('/api/bounty/config', { method: 'GET' }, r.env);
    expect(res.status).toBe(200);
    const j = await jsonOf(res);
    expect(j.code).toBe(Code.OK);
    const d = j.data as Record<string, unknown>;
    expect(d.enabled).toBe(1);
    expect(d.min).toBe(1);
    expect(d.max).toBe(10000);
    expect(d.expireDays).toBe(7);
    expect('feeRate' in d).toBe(false);
  });
});
