/** VIP 每日礼包：状态/领取三态（未登录 / 非 VIP / VIP 首次发放 / 重复领取幂等） */
import { describe, it, expect, beforeEach } from 'vitest';
import { app } from '../src/index';
import { Code, GroupId } from '@freeidx/shared';
import { fakeD1Sql, fakeKv, type SqlRule } from './helpers/fake-d1';
import { l0Clear } from '../src/core/cache';

const now = () => Math.floor(Date.now() / 1000);

type UserRow = { uid: number; gid: number; username: string; ok: number; token_version: number; ban_scope: number; ban_until: number; ban_reason: string };

const VIP: UserRow = { uid: 205, gid: GroupId.VIP, username: 'bobo', ok: 1, token_version: 0, ban_scope: 0, ban_until: 0, ban_reason: '' };
const MEMBER: UserRow = { uid: 102, gid: 101, username: 'foo', ok: 1, token_version: 0, ban_scope: 0, ban_until: 0, ban_reason: '' };

function rules(user: UserRow, claimed: boolean): SqlRule[] {
  return [
    { test: /FROM bbs_session WHERE sid/, first: () => ({ uid: user.uid, last_date: now() }) },
    { test: /FROM bbs_user WHERE uid = \?/, first: () => user },
    { test: /FROM bbs_group/, rows: [{ gid: user.gid, allowread: 1 }] },
    { test: /FROM bbs_kv WHERE k = \?/, first: { v: JSON.stringify({ runlevel: 5, lang: 'zh-cn' }) } },
    { test: /FROM bbs_cache/, first: null },
    { test: /FROM bbs_point_log WHERE uid = \? AND biz_key/, first: claimed ? { uid: user.uid } : null },
    { test: /REPLACE INTO bbs_cache/, rows: [] },
    { test: /DELETE FROM bbs_cache/, rows: [] },
    { test: /UPDATE bbs_user SET (credits|golds|rmbs)/, rows: [], changes: 1 },
    { test: /INSERT INTO bbs_point_log/, rows: [], changes: 1 },
  ];
}

function env(user: UserRow, claimed: boolean, guest = false) {
  const sessionRule: SqlRule = guest
    ? { test: /FROM bbs_session WHERE sid/, first: () => ({ uid: 0, last_date: now() }) }
    : { test: /FROM bbs_session WHERE sid/, first: () => ({ uid: user.uid, last_date: now() }) };
  const { db, calls } = fakeD1Sql([sessionRule, ...rules(user, claimed).slice(1)]);
  return { env: { DB: db, CACHE: fakeKv(), SITE_URL: 'http://localhost' }, calls };
}

const headers = (): HeadersInit => ({ 'content-type': 'application/json', cookie: 'sid=sessA; csrf=tok123', 'x-csrf-token': 'tok123' });

beforeEach(() => l0Clear());

describe('GET /api/me/vip-gift', () => {
  it('未登录 → NOT_LOGIN', async () => {
    const e = env(VIP, false, true);
    const res = await app.request('/api/me/vip-gift', { headers: headers() }, e.env as never);
    expect(((await res.json()) as { code: number }).code).toBe(Code.NOT_LOGIN);
  });

  it('非 VIP 下发 isVip=false', async () => {
    const e = env(MEMBER, false);
    const res = await app.request('/api/me/vip-gift', { headers: headers() }, e.env as never);
    const body = (await res.json()) as { code: number; data: { isVip: boolean; claimed: boolean; rewards: { exp: number; gold: number; rmb: number } } };
    expect(body.code).toBe(0);
    expect(body.data.isVip).toBe(false);
    expect(body.data.rewards).toEqual({ exp: 2, gold: 2, rmb: 0.01 });
  });

  it('VIP 今日已领 → claimed=true', async () => {
    const e = env(VIP, true);
    const res = await app.request('/api/me/vip-gift', { headers: headers() }, e.env as never);
    const body = (await res.json()) as { code: number; data: { isVip: boolean; claimed: boolean } };
    expect(body.code).toBe(0);
    expect(body.data.isVip).toBe(true);
    expect(body.data.claimed).toBe(true);
  });
});

describe('POST /api/me/vip-gift/claim', () => {
  it('非 VIP → NO_PERMISSION', async () => {
    const e = env(MEMBER, false);
    const res = await app.request('/api/me/vip-gift/claim', { method: 'POST', headers: headers(), body: '{}' }, e.env as never);
    expect(((await res.json()) as { code: number }).code).toBe(Code.NO_PERMISSION);
  });

  it('VIP 首次领取：经验+2、金币+2、狗币+0.01，三币同批入账', async () => {
    const e = env(VIP, false);
    const res = await app.request('/api/me/vip-gift/claim', { method: 'POST', headers: headers(), body: '{}' }, e.env as never);
    const body = (await res.json()) as { code: number; data: { rewards: { exp: number; gold: number; rmb: number } } };
    expect(body.code).toBe(0);
    expect(body.data.rewards).toEqual({ exp: 2, gold: 2, rmb: 0.01 });
    const updates = e.calls.filter((c) => /UPDATE bbs_user SET/.test(c.sql));
    const inserts = e.calls.filter((c) => /INSERT INTO bbs_point_log/.test(c.sql));
    expect(updates.length).toBe(3);
    expect(inserts.length).toBe(1);
  });

  it('重复领取 → NO_PERMISSION（幂等不重复发放）', async () => {
    const e = env(VIP, true);
    const res = await app.request('/api/me/vip-gift/claim', { method: 'POST', headers: headers(), body: '{}' }, e.env as never);
    expect(((await res.json()) as { code: number }).code).toBe(Code.NO_PERMISSION);
  });
});
