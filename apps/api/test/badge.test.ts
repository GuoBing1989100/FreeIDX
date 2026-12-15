/**
 * 徽章系统（0042）：
 *  - core：topBadgeOf 取最高档、注册默认徽章、经验达标自动授予、幂等、异常降级、批量作者、派发/收回、进度差值。
 *  - 后台 HTTP：徽章 CRUD + 用户派发/收回 + 校验与 404。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { app } from '../src/index';
import { Code } from '@freeidx/shared';
import { fakeD1Sql, fakeKv, type SqlRule } from './helpers/fake-d1';
import { l0Clear } from '../src/core/cache';
import { issueAdminToken } from '../src/core/auth/admin';
import {
  topBadgeOf,
  topMedalOf,
  ensureUserBadges,
  ensureUsersTopBadges,
  grantBadge,
  revokeBadge,
  getBadgeProgress,
  getMedalProgress,
  type BadgeView,
} from '../src/core/badge';
import type { D1b } from '../src/core/db';

const SECRET = 'admin-secret';

/** 蛇形 D1 行（模拟 bbs_badge 出厂三档经验链） */
function defRows() {
  return [
    { badge_id: 1, name: '新手', icon: '🌱', color: '#22c55e', level: 1, need_exp: 0, description: '注册即得', kind: 'exp', is_default: 1, sort: 1, enabled: 1, create_date: 0 },
    { badge_id: 2, name: '活跃', icon: '🥉', color: '#d97706', level: 2, need_exp: 100, description: '', kind: 'exp', is_default: 0, sort: 2, enabled: 1, create_date: 0 },
    { badge_id: 3, name: '资深', icon: '🥈', color: '#94a3b8', level: 3, need_exp: 500, description: '', kind: 'exp', is_default: 0, sort: 3, enabled: 1, create_date: 0 },
  ];
}

function viewRow(badgeId: number, level: number, source = 'exp') {
  return { badge_id: badgeId, name: `徽章${badgeId}`, icon: '🏅', color: '#f59e0b', level, description: '', source, obtain_date: 1 };
}

/** 蛇形 D1 行：金币军职勋章链（小兵注册默认 + 屯长/司马金币阈值） */
function goldDefRows() {
  return [
    { badge_id: 6, name: '小兵', icon: '🪖', color: '#94a3b8', level: 1, need_exp: 0, need_gold: 0, description: '', kind: 'gold', is_default: 1, sort: 60, enabled: 1, create_date: 0 },
    { badge_id: 7, name: '屯长', icon: '🔰', color: '#a16207', level: 2, need_exp: 0, need_gold: 100, description: '', kind: 'gold', is_default: 0, sort: 61, enabled: 1, create_date: 0 },
    { badge_id: 9, name: '司马', icon: '🗡️', color: '#64748b', level: 4, need_exp: 0, need_gold: 1500, description: '', kind: 'gold', is_default: 0, sort: 63, enabled: 1, create_date: 0 },
  ];
}

/** core 集成测试规则（读时懒补偿链路） */
function coreRules(opts: { owned?: unknown[]; finalViews?: unknown[]; defs?: unknown[] } = {}): SqlRule[] {
  return [
    { test: /FROM bbs_badge WHERE enabled = 1/, rows: () => opts.defs ?? defRows() },
    { test: /FROM bbs_user_badge WHERE uid = \?/, rows: () => opts.owned ?? [] },
    { test: /SELECT uid, badge_id, level, source, obtain_date FROM bbs_user_badge WHERE uid IN/, rows: () => opts.owned ?? [] },
    { test: /JOIN bbs_badge/, rows: () => opts.finalViews ?? [] },
    { test: /INSERT OR IGNORE INTO bbs_user_badge/, rows: [], changes: 1 },
    { test: /SELECT uid, credits FROM bbs_user WHERE uid IN/, rows: [] },
    { test: /SELECT badge_id FROM bbs_badge WHERE badge_id = \?/, first: { badge_id: 9 } },
    { test: /DELETE FROM bbs_user_badge/, rows: [] },
  ];
}

function makeCoreEnv(rules: SqlRule[]) {
  const { db, calls } = fakeD1Sql(rules);
  // 测试替身仅实现 core 用到的 prepare/batch，运行时兼容；类型上断言为包装层 D1b
  return { db: db as unknown as D1b, calls };
}

function bv(badgeId: number, level: number): BadgeView {
  return { badgeId, name: `b${badgeId}`, icon: '', color: '#000000', level, kind: 'exp', description: '', source: 'exp', obtainDate: 0 };
}

describe('徽章 core 纯逻辑', () => {
  it('topBadgeOf：空列表为 null；取 level 最高；并列取 badgeId 小', () => {
    expect(topBadgeOf([])).toBeNull();
    expect(topBadgeOf([bv(1, 1), bv(3, 3), bv(2, 2)])?.badgeId).toBe(3);
    expect(topBadgeOf([bv(3, 2), bv(2, 2)])?.badgeId).toBe(2);
  });

  it('getBadgeProgress：当前档 + 下一档差值；满级 next=null', async () => {
    const { db } = makeCoreEnv(coreRules());
    const top2 = bv(2, 2);
    const p = await getBadgeProgress(db, 1, 150, [top2]);
    expect(p.currentExp).toBe(150);
    expect(p.currentLevel).toBe(2);
    expect(p.top?.badgeId).toBe(2);
    expect(p.next?.badgeId).toBe(3);
    expect(p.needExp).toBe(350);

    const max = await getBadgeProgress(db, 1, 10000, [bv(3, 3)]);
    expect(max.next).toBeNull();
    expect(max.needExp).toBe(0);
    expect(max.currentLevel).toBe(3);
  });

  it('topMedalOf：只取 kind=gold 且 level 最高；无金币勋章为 null', () => {
    const mixed = [
      { ...bv(2, 2), kind: 'exp' },
      { ...bv(7, 2), kind: 'gold' },
      { ...bv(9, 4), kind: 'gold' },
    ];
    expect(topMedalOf(mixed)?.badgeId).toBe(9);
    expect(topMedalOf([bv(1, 1)])).toBeNull();
  });

  it('getMedalProgress：当前最高军职 + 下一枚阈值差值；满级 null；消费后 next 按余额回退', async () => {
    const { db } = makeCoreEnv(coreRules({ defs: goldDefRows() }));
    const owned67 = [{ ...bv(6, 1), kind: 'gold' }, { ...bv(7, 2), kind: 'gold' }];
    const p = await getMedalProgress(db, 1, 200, owned67);
    expect(p.currentGold).toBe(200);
    expect(p.top?.badgeId).toBe(7);
    expect(p.next?.badgeId).toBe(9);
    expect(p.needGold).toBe(1300);

    // 满级：余额达到最高阈值 1500（goldDefRows 最高为司马 9），next=null
    const all = [...owned67, { ...bv(9, 4), kind: 'gold' }];
    const max = await getMedalProgress(db, 1, 1500, all);
    expect(max.top?.badgeId).toBe(9);
    expect(max.next).toBeNull();
    expect(max.needGold).toBe(0);

    // 实时降级：余额跌到 50，next 回退到阈值高于 50 的最低军职屯长(100)，差值 50
    const down = await getMedalProgress(db, 1, 50, all);
    expect(down.next?.badgeId).toBe(7);
    expect(down.needGold).toBe(50);
  });
});

describe('徽章读时懒补偿（ensureUserBadges）', () => {
  it('注册默认徽章：credits=0 也授予 source=register', async () => {
    const { db, calls } = makeCoreEnv(coreRules({ finalViews: [viewRow(1, 1, 'register')] }));
    const out = await ensureUserBadges(db, 1, 0, 0);
    const ins = calls.filter((c) => /INSERT OR IGNORE INTO bbs_user_badge/.test(c.sql));
    expect(ins).toHaveLength(1);
    expect(ins[0]!.params).toEqual([1, 1, 1, 'register', expect.any(Number)]);
    expect(out.map((b) => b.badgeId)).toEqual([1]);
  });

  it('经验达标：credits=500 自动授予 Lv2/Lv3（source=exp），已拥有的默认档不重复', async () => {
    const { db, calls } = makeCoreEnv(
      coreRules({ owned: [{ badge_id: 1 }], finalViews: [viewRow(1, 1), viewRow(2, 2), viewRow(3, 3)] }),
    );
    await ensureUserBadges(db, 1, 500, 0);
    const ins = calls.filter((c) => /INSERT OR IGNORE INTO bbs_user_badge/.test(c.sql));
    const pairs = ins.map((c) => [c.params[1], c.params[3]]);
    expect(pairs).toEqual(expect.arrayContaining([[2, 'exp'], [3, 'exp']]));
    expect(ins).toHaveLength(2);
  });

  it('幂等：三档均已拥有时不再 INSERT', async () => {
    const { db, calls } = makeCoreEnv(
      coreRules({ owned: [{ badge_id: 1 }, { badge_id: 2 }, { badge_id: 3 }], finalViews: [viewRow(1, 1), viewRow(2, 2), viewRow(3, 3)] }),
    );
    await ensureUserBadges(db, 1, 500, 0);
    expect(calls.some((c) => /INSERT/.test(c.sql))).toBe(false);
  });

  it('异常降级：徽章表缺失/查询失败时返回空数组且不抛错', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { db } = makeCoreEnv([]);
    await expect(ensureUserBadges(db, 1, 100, 0)).resolves.toEqual([]);
    spy.mockRestore();
  });

  it('金币勋章：golds=1500 小兵走 register、屯长/司马走 gold 自动授予', async () => {
    const { db, calls } = makeCoreEnv(
      coreRules({
        defs: goldDefRows(),
        owned: [],
        finalViews: [viewRow(6, 1, 'register'), viewRow(7, 2, 'gold'), viewRow(9, 4, 'gold')],
      }),
    );
    await ensureUserBadges(db, 1, 0, 1500);
    const ins = calls.filter((c) => /INSERT OR IGNORE INTO bbs_user_badge/.test(c.sql));
    const pairs = ins.map((c) => [c.params[1], c.params[3]]);
    expect(pairs).toEqual(expect.arrayContaining([[6, 'register'], [7, 'gold'], [9, 'gold']]));
    expect(ins).toHaveLength(3);
  });

  it('金币勋章实时降级：余额跌破阈值时回收 source=gold 的高阶军职，达标低阶保留', async () => {
    const { db, calls } = makeCoreEnv(
      coreRules({
        defs: goldDefRows(),
        owned: [
          { badge_id: 6, source: 'register' },
          { badge_id: 7, source: 'gold' },
          { badge_id: 9, source: 'gold' },
        ],
        finalViews: [viewRow(6, 1, 'register'), viewRow(7, 2, 'gold')],
      }),
    );
    await ensureUserBadges(db, 1, 0, 100);
    const dels = calls.filter((c) => /DELETE FROM bbs_user_badge/.test(c.sql));
    expect(dels).toHaveLength(1);
    expect(dels[0]!.params).toEqual([1, 9]);
    // 屯长阈值 100 仍达标保留；均已拥有，无新增 INSERT
    expect(calls.some((c) => /INSERT OR IGNORE INTO bbs_user_badge/.test(c.sql))).toBe(false);
  });

  it('金币勋章降级保护：管理员手动配发(source=admin)的军职在余额不足时不被回收', async () => {
    const { db, calls } = makeCoreEnv(
      coreRules({
        defs: goldDefRows(),
        owned: [{ badge_id: 9, source: 'admin' }],
        finalViews: [viewRow(9, 4, 'admin'), viewRow(6, 1, 'register')],
      }),
    );
    await ensureUserBadges(db, 1, 0, 0);
    const dels = calls.filter((c) => /DELETE FROM bbs_user_badge/.test(c.sql));
    expect(dels).toHaveLength(0);
    // 小兵注册默认仍会补授
    const ins = calls.filter((c) => /INSERT OR IGNORE INTO bbs_user_badge/.test(c.sql));
    expect(ins.some((c) => c.params[1] === 6 && c.params[3] === 'register')).toBe(true);
  });
});

describe('批量作者徽章（ensureUsersTopBadges）', () => {
  it('复用传入 credits：不补查 bbs_user；返回每用户最高档', async () => {
    const { db, calls } = makeCoreEnv(coreRules());
    const map = await ensureUsersTopBadges(db, [
      { uid: 1, credits: 500 },
      { uid: 2, credits: 0 },
    ]);
    expect(map.get(1)?.badgeId).toBe(3);
    expect(map.get(2)?.badgeId).toBe(1);
    expect(calls.some((c) => /SELECT uid, credits FROM bbs_user/.test(c.sql))).toBe(false);
  });

  it('空入参直接返回空 Map', async () => {
    const { db } = makeCoreEnv(coreRules());
    const map = await ensureUsersTopBadges(db, []);
    expect(map.size).toBe(0);
  });

  it('批量作者徽章只返回经验 top，不返回金币军职（避免列表/楼层显示过期军职）', async () => {
    const { db } = makeCoreEnv(
      coreRules({
        defs: [...defRows(), ...goldDefRows()],
        owned: [
          { uid: 1, badge_id: 3, level: 3, source: 'exp', obtain_date: 1 },
          { uid: 1, badge_id: 9, level: 4, source: 'gold', obtain_date: 1 },
        ],
      }),
    );
    const map = await ensureUsersTopBadges(db, [{ uid: 1, credits: 500 }]);
    expect(map.get(1)?.badgeId).toBe(3);
  });
});

describe('管理员派发/收回（grantBadge/revokeBadge）', () => {
  it('grant：定义存在且 INSERT changes>0 返回 true，参数含 source=admin', async () => {
    const { db, calls } = makeCoreEnv(coreRules());
    const ok = await grantBadge(db, 1, 9, 'admin');
    expect(ok).toBe(true);
    const ins = calls.find((c) => /INSERT OR IGNORE INTO bbs_user_badge/.test(c.sql));
    expect(ins!.params).toEqual([1, 9, 0, 'admin', expect.any(Number)]);
  });

  it('grant：徽章定义不存在返回 false 且不写关联', async () => {
    const rules = coreRules().map((r) => (r.test.source.includes('SELECT badge_id FROM bbs_badge') ? { ...r, first: null } : r));
    const { db, calls } = makeCoreEnv(rules);
    const ok = await grantBadge(db, 1, 999, 'admin');
    expect(ok).toBe(false);
    expect(calls.some((c) => /INSERT OR IGNORE INTO bbs_user_badge/.test(c.sql))).toBe(false);
  });

  it('revoke：按 uid+badge_id 删除', async () => {
    const { db, calls } = makeCoreEnv(coreRules());
    await revokeBadge(db, 1, 9);
    const del = calls.find((c) => /DELETE FROM bbs_user_badge/.test(c.sql));
    expect(del!.params).toEqual([1, 9]);
  });
});

/* ---------------- 后台 HTTP 端点 ---------------- */

function adminRules(extra: SqlRule[] = []): SqlRule[] {
  return [
    { test: /SELECT gid,token_version FROM bbs_user/, first: { gid: 1, token_version: 0 } },
    { test: /SELECT v FROM bbs_kv/, first: { v: JSON.stringify({ runlevel: 5 }) } },
    { test: /SELECT v FROM bbs_cache/, first: null },
    { test: /REPLACE INTO bbs_cache/, rows: [] },
    { test: /DELETE FROM bbs_cache/, rows: [] },
    ...extra,
  ];
}

function makeAdminEnv(extra: SqlRule[] = []) {
  const { db, calls } = fakeD1Sql(adminRules(extra));
  return { env: { JWT_SECRET: SECRET, SITE_URL: 'http://localhost', DB: db, CACHE: fakeKv(), FILES: {} } as never, calls };
}
const cookie = async () => `admin_at=${await issueAdminToken(SECRET, 1, 0)}`;
const writeHeaders = async () => ({ cookie: `${await cookie()}; csrf=t`, 'content-type': 'application/json', 'x-csrf-token': 't' });
async function jsonOf(res: Response) {
  return (await res.json()) as { code: number; data?: Record<string, unknown> };
}

beforeEach(() => l0Clear());

describe('后台徽章管理 HTTP', () => {
  it('GET /api/admin/badges：返回全部定义 + userCount', async () => {
    const { env } = makeAdminEnv([
      { test: /FROM bbs_badge\s+ORDER BY/, rows: () => defRows() },
      { test: /FROM bbs_user_badge GROUP BY badge_id/, rows: [{ badge_id: 1, c: 2 }, { badge_id: 2, c: 1 }] },
    ]);
    const body = await jsonOf(await app.request('/api/admin/badges', { headers: { cookie: await cookie() } }, env));
    expect(body.code).toBe(Code.OK);
    const list = (body.data as { list: Array<{ badgeId: number; userCount: number }> }).list;
    expect(list.map((b) => b.badgeId)).toEqual([1, 2, 3]);
    expect(list[0]!.userCount).toBe(2);
    expect(list[2]!.userCount).toBe(0);
  });

  it('POST /api/admin/badges：新建自制徽章，颜色归一化为小写', async () => {
    const { env, calls } = makeAdminEnv([{ test: /INSERT INTO bbs_badge/, rows: [] }]);
    const res = await app.request(
      '/api/admin/badges',
      {
        method: 'POST',
        headers: await writeHeaders(),
        body: JSON.stringify({ name: '测试徽章', icon: '🏅', color: '#ABCDEF', level: 5, needExp: 1000, description: 'd', kind: 'manual', isDefault: 0, sort: 9, enabled: 1 }),
      },
      env,
    );
    const body = await jsonOf(res);
    expect(body.code).toBe(Code.OK);
    const ins = calls.find((c) => /INSERT INTO bbs_badge/.test(c.sql));
    expect(ins!.params[0]).toBe('测试徽章');
    expect(ins!.params[2]).toBe('#abcdef');
    expect(ins!.params[3]).toBe(5);
    expect(ins!.params[6]).toBe('manual');
  });

  it('POST /api/admin/badges：新建金币勋章，kind=gold 与 needGold 落库', async () => {
    const { env, calls } = makeAdminEnv([{ test: /INSERT INTO bbs_badge/, rows: [] }]);
    const res = await app.request(
      '/api/admin/badges',
      {
        method: 'POST',
        headers: await writeHeaders(),
        body: JSON.stringify({ name: '骠骑将军', icon: '🐎', color: '#dc2626', level: 7, needGold: 60000, kind: 'gold', isDefault: 0, sort: 66, enabled: 1 }),
      },
      env,
    );
    expect((await jsonOf(res)).code).toBe(Code.OK);
    const ins = calls.find((c) => /INSERT INTO bbs_badge/.test(c.sql));
    expect(ins!.params[6]).toBe('gold');
    expect(ins!.params[11]).toBe(60000);
  });

  it('POST /api/admin/badges：名称为空 → 校验失败', async () => {
    const { env } = makeAdminEnv([]);
    const res = await app.request('/api/admin/badges', { method: 'POST', headers: await writeHeaders(), body: JSON.stringify({ name: '   ' }) }, env);
    expect((await jsonOf(res)).code).toBe(Code.VALIDATION_ERROR);
  });

  it('PUT /api/admin/badges/:id：仅更新传入字段', async () => {
    const { env, calls } = makeAdminEnv([
      { test: /SELECT badge_id FROM bbs_badge WHERE badge_id = \?/, first: { badge_id: 3 } },
      { test: /UPDATE bbs_badge SET/, rows: [] },
    ]);
    const res = await app.request('/api/admin/badges/3', { method: 'PUT', headers: await writeHeaders(), body: JSON.stringify({ enabled: 0 }) }, env);
    expect((await jsonOf(res)).code).toBe(Code.OK);
    const upd = calls.find((c) => /UPDATE bbs_badge SET/.test(c.sql));
    expect(upd!.sql).toContain('enabled = ?');
    expect(upd!.sql).not.toContain('name = ?');
    expect(upd!.params).toContain(3);
  });

  it('DELETE /api/admin/badges/:id：级联删关联 + 定义', async () => {
    const { env, calls } = makeAdminEnv([
      { test: /DELETE FROM bbs_user_badge WHERE badge_id = \?/, rows: [] },
      { test: /DELETE FROM bbs_badge WHERE badge_id = \?/, rows: [] },
    ]);
    const res = await app.request('/api/admin/badges/3', { method: 'DELETE', headers: await writeHeaders() }, env);
    expect((await jsonOf(res)).code).toBe(Code.OK);
    expect(calls.some((c) => /DELETE FROM bbs_user_badge/.test(c.sql))).toBe(true);
    expect(calls.some((c) => /DELETE FROM bbs_badge/.test(c.sql))).toBe(true);
  });

  it('GET /api/admin/users/1/badges：返回 user/defs/owned', async () => {
    const { env } = makeAdminEnv([
      { test: /SELECT uid, username, gid, credits, golds FROM bbs_user/, first: { uid: 1, username: 'admin', gid: 1, credits: 150, golds: 100 } },
      { test: /FROM bbs_badge\s+ORDER BY/, rows: () => defRows() },
      { test: /JOIN bbs_badge/, rows: () => [viewRow(2, 2)] },
    ]);
    const body = await jsonOf(await app.request('/api/admin/users/1/badges', { headers: { cookie: await cookie() } }, env));
    expect(body.code).toBe(Code.OK);
    const data = body.data as { user: { uid: number }; defs: unknown[]; owned: unknown[] };
    expect(data.user.uid).toBe(1);
    expect(data.defs).toHaveLength(3);
    expect(data.owned).toHaveLength(1);
  });

  it('POST /api/admin/users/1/badges grant：派发成功 granted=true', async () => {
    const { env } = makeAdminEnv([
      { test: /SELECT uid FROM bbs_user WHERE uid = \?/, first: { uid: 1 } },
      { test: /SELECT badge_id FROM bbs_badge WHERE badge_id = \?/, first: { badge_id: 2 } },
      { test: /INSERT OR IGNORE INTO bbs_user_badge/, changes: 1 },
    ]);
    const res = await app.request(
      '/api/admin/users/1/badges',
      { method: 'POST', headers: await writeHeaders(), body: JSON.stringify({ badgeId: 2, action: 'grant' }) },
      env,
    );
    const body = await jsonOf(res);
    expect(body.code).toBe(Code.OK);
    expect((body.data as { granted: boolean }).granted).toBe(true);
  });

  it('POST /api/admin/users/1/badges revoke：收回走 DELETE', async () => {
    const { env, calls } = makeAdminEnv([
      { test: /SELECT uid FROM bbs_user WHERE uid = \?/, first: { uid: 1 } },
      { test: /DELETE FROM bbs_user_badge/, rows: [] },
    ]);
    const res = await app.request(
      '/api/admin/users/1/badges',
      { method: 'POST', headers: await writeHeaders(), body: JSON.stringify({ badgeId: 2, action: 'revoke' }) },
      env,
    );
    expect((await jsonOf(res)).code).toBe(Code.OK);
    expect(calls.some((c) => /DELETE FROM bbs_user_badge/.test(c.sql))).toBe(true);
  });

  it('POST 派发：用户不存在 → NOT_FOUND', async () => {
    const { env } = makeAdminEnv([{ test: /SELECT uid FROM bbs_user WHERE uid = \?/, first: null }]);
    const res = await app.request(
      '/api/admin/users/999/badges',
      { method: 'POST', headers: await writeHeaders(), body: JSON.stringify({ badgeId: 2, action: 'grant' }) },
      env,
    );
    expect((await jsonOf(res)).code).toBe(Code.NOT_FOUND);
  });

  it('POST 派发：badgeId 非法 → 校验失败', async () => {
    const { env } = makeAdminEnv([]);
    const res = await app.request(
      '/api/admin/users/1/badges',
      { method: 'POST', headers: await writeHeaders(), body: JSON.stringify({ badgeId: 0, action: 'grant' }) },
      env,
    );
    expect((await jsonOf(res)).code).toBe(Code.VALIDATION_ERROR);
  });
});
