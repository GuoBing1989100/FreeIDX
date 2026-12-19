/**
 * v21 后台悬赏配置：GET/PUT /api/admin/points/bounty-config
 * 覆盖：无 admin_at 守卫 403 / min>max 矛盾配置拒绝且不写库 / 合法配置 REPLACE bbs_kv 持久化（归一化回显）。
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { app } from '../src/index';
import { Code } from '@freeidx/shared';
import { fakeD1Sql, fakeKv, type SqlRule } from './helpers/fake-d1';
import { l0Clear } from '../src/core/cache';
import { issueAdminToken } from '../src/core/auth/admin';

const SECRET = 'admin-secret';
interface Env { JWT_SECRET: string; SITE_URL: string; DB: unknown; CACHE: unknown; FILES: unknown }

function rules(): SqlRule[] {
  return [
    { test: /SELECT gid,token_version FROM bbs_user WHERE uid = \?/, first: () => ({ gid: 1, token_version: 0 }) },
    { test: /REPLACE INTO bbs_kv/, rows: [], changes: 1 },
    { test: /DELETE FROM bbs_cache/, rows: [], changes: 1 },
  ];
}

function makeEnv(rs: SqlRule[]) {
  const { db, calls } = fakeD1Sql(rs);
  return { env: { JWT_SECRET: SECRET, SITE_URL: 'http://localhost', DB: db, CACHE: fakeKv(), FILES: {} } as Env, calls };
}

const jsonOf = async (res: Response) => (await res.json()) as { code: number; message?: string } & Record<string, unknown>;
const adminHeaders = async (): Promise<HeadersInit> => ({
  'content-type': 'application/json',
  cookie: `admin_at=${await issueAdminToken(SECRET, 1, 0)}; csrf=t`,
  'x-csrf-token': 't',
});

beforeEach(() => l0Clear());

describe('后台悬赏配置 /api/admin/points/bounty-config', () => {
  it('GET 无 admin_at → 守卫 403', async () => {
    const { env } = makeEnv(rules());
    const res = await app.request('/api/admin/points/bounty-config', { headers: {} }, env as never);
    expect(res.status).toBe(403);
  });

  it('PUT 带 CSRF 但无 admin_at → 守卫 403（写路径不绕过）', async () => {
    const { env } = makeEnv(rules());
    const res = await app.request(
      '/api/admin/points/bounty-config',
      {
        method: 'PUT',
        headers: { 'content-type': 'application/json', cookie: 'csrf=t', 'x-csrf-token': 't' },
        body: JSON.stringify({}),
      },
      env as never,
    );
    expect(res.status).toBe(403);
  });

  it('min>max 矛盾配置 → VALIDATION_ERROR，且不写 bbs_kv', async () => {
    const { env, calls } = makeEnv(rules());
    const res = await app.request(
      '/api/admin/points/bounty-config',
      {
        method: 'PUT',
        headers: await adminHeaders(),
        body: JSON.stringify({ enabled: 1, min: 999, max: 1, feeRate: 0, expireDays: 7, allowStaffAccept: 1 }),
      },
      env as never,
    );
    const body = await jsonOf(res);
    expect(body.code).toBe(Code.VALIDATION_ERROR);
    expect(calls.some((c) => /REPLACE INTO bbs_kv/.test(c.sql))).toBe(false);
  });

  it('合法配置 → OK 并 REPLACE bbs_kv 持久化（归一化回显）', async () => {
    const { env, calls } = makeEnv(rules());
    const res = await app.request(
      '/api/admin/points/bounty-config',
      {
        method: 'PUT',
        headers: await adminHeaders(),
        body: JSON.stringify({ enabled: 1, min: 2, max: 888, feeRate: 12, expireDays: 9, allowStaffAccept: 0 }),
      },
      env as never,
    );
    const body = await jsonOf(res);
    expect(body.code).toBe(Code.OK);
    const d = body.data as Record<string, unknown>;
    expect(d.min).toBe(2);
    expect(d.max).toBe(888);
    expect(d.feeRate).toBe(12);
    expect(d.expireDays).toBe(9);
    expect(d.allowStaffAccept).toBe(0);
    const rep = calls.find((c) => /REPLACE INTO bbs_kv/.test(c.sql));
    expect(rep).toBeTruthy();
    const written = JSON.parse(String(rep!.params[1])) as Record<string, unknown>;
    expect(written.feeRate).toBe(12);
    expect(written.expireDays).toBe(9);
    expect(written.allowStaffAccept).toBe(0);
  });
});
