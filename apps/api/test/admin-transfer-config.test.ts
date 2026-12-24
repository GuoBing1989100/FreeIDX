/**
 * v25 后台用户间转账开关：GET/PUT /api/admin/points/transfer-config
 * 覆盖：无 admin_at 守卫 403 / 合法配置 REPLACE bbs_kv 持久化 / 归一化回显（非 1 归一为 0）。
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
    { test: /^SELECT v FROM bbs_kv WHERE k = \?/, first: null },
    { test: /SELECT v FROM bbs_cache/, first: null },
    { test: /REPLACE INTO bbs_cache/, rows: [] },
    { test: /DELETE FROM bbs_cache/, rows: [] },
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

describe('后台转账开关 /api/admin/points/transfer-config', () => {
  it('GET 无 admin_at → 守卫 403', async () => {
    const { env } = makeEnv(rules());
    const res = await app.request('/api/admin/points/transfer-config', { headers: {} }, env as never);
    expect(res.status).toBe(403);
  });

  it('PUT 带 CSRF 但无 admin_at → 守卫 403（写路径不绕过）', async () => {
    const { env } = makeEnv(rules());
    const res = await app.request(
      '/api/admin/points/transfer-config',
      { method: 'PUT', headers: { 'content-type': 'application/json', cookie: 'csrf=t', 'x-csrf-token': 't' }, body: JSON.stringify({}) },
      env as never,
    );
    expect(res.status).toBe(403);
  });

  it('GET 无落库记录 → 默认开启（enabled=1）', async () => {
    const { env } = makeEnv(rules());
    const res = await app.request('/api/admin/points/transfer-config', { headers: await adminHeaders() }, env as never);
    const body = await jsonOf(res);
    expect(body.code).toBe(Code.OK);
    expect((body.data as Record<string, unknown>).enabled).toBe(1);
  });

  it('PUT 关闭 → OK 并 REPLACE bbs_kv 持久化（非 1 归一为 0）', async () => {
    const { env, calls } = makeEnv(rules());
    const res = await app.request(
      '/api/admin/points/transfer-config',
      { method: 'PUT', headers: await adminHeaders(), body: JSON.stringify({ enabled: 0 }) },
      env as never,
    );
    const body = await jsonOf(res);
    expect(body.code).toBe(Code.OK);
    expect((body.data as Record<string, unknown>).enabled).toBe(0);
    const rep = calls.find((c) => /REPLACE INTO bbs_kv/.test(c.sql));
    expect(rep).toBeTruthy();
    const written = JSON.parse(String(rep!.params[1])) as Record<string, unknown>;
    expect(written.enabled).toBe(0);
  });

  it('PUT 非法值 → 归一为关闭（enabled 非 1 即 0）', async () => {
    const { env, calls } = makeEnv(rules());
    const res = await app.request(
      '/api/admin/points/transfer-config',
      { method: 'PUT', headers: await adminHeaders(), body: JSON.stringify({ enabled: 99 }) },
      env as never,
    );
    const body = await jsonOf(res);
    expect(body.code).toBe(Code.OK);
    expect((body.data as Record<string, unknown>).enabled).toBe(0);
    expect(calls.some((c) => /REPLACE INTO bbs_kv/.test(c.sql))).toBe(true);
  });
});
