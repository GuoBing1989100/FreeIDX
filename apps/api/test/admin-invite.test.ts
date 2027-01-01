/**
 * 后台邀请码管理（v25，0054 /api/admin/invite）测试：批量生成 / 列表 / 作废 + 守卫。
 * 关注点：码形 `FI-` + 8 位无歧义字符、一码一用（作废只删未使用）、未生成时列表也能读（stats 未知不炸）。
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { app } from '../src/index';
import { Code } from '@freeidx/shared';
import { fakeD1Sql, fakeKv, type SqlRule } from './helpers/fake-d1';
import { l0Clear } from '../src/core/cache';
import { issueAdminToken } from '../src/core/auth/admin';
import { randomCode, normInviteCode } from '../src/modules/invite/core';

const SECRET = 'admin-secret';

const base: SqlRule[] = [
  { test: /SELECT v FROM bbs_kv WHERE k = \?/, first: { v: JSON.stringify({ runlevel: 5 }) } },
  { test: /SELECT v FROM bbs_cache/, first: null },
  { test: /REPLACE INTO bbs_cache/, rows: [] },
  { test: /SELECT gid,token_version FROM bbs_user WHERE uid = \?/, first: () => ({ gid: 1, token_version: 0 }) },
];

function makeEnv(rs: SqlRule[] = []) {
  const { db, calls } = fakeD1Sql([...rs, ...base]);
  return { env: { JWT_SECRET: SECRET, SITE_URL: 'http://localhost', DB: db, CACHE: fakeKv(), FILES: {} }, calls };
}
const token = (): Promise<string> => issueAdminToken(SECRET, 1, 0);
const cookies = async (extra = ''): Promise<Record<string, string>> => ({
  cookie: `admin_at=${await token()}; csrf=t${extra}`,
  'content-type': 'application/json',
  'x-csrf-token': 't',
});

beforeEach(() => l0Clear());

describe('邀请码码形', () => {
  it('FI- + 8 位、去掉 0/O/1/I 等易混字符、规范化大写去空格', () => {
    for (let i = 0; i < 50; i++) {
      const c = randomCode();
      expect(c).toMatch(/^FI-[A-HJ-NP-Z2-9]{8}$/);
    }
    expect(normInviteCode(' fi-abc2 3456 ')).toBe('FI-ABC23456');
  });
});

describe('GET /api/admin/invite', () => {
  it('无 admin_at → 403', async () => {
    const { env } = makeEnv([{ test: /bbs_invite_code/, rows: [] }]);
    const res = await app.request('/api/admin/invite', {}, env as never);
    expect(res.status).toBe(403);
  });

  it('列表返回 list + stats（未使用/已使用）', async () => {
    const { env } = makeEnv([
      { test: /FROM bbs_invite_code WHERE used_by > 0/, rows: [{ id: 3, code: 'FI-USED2345', note: 'b', created_by: 1, create_date: 10, used_by: 7, used_date: 20 }] },
      { test: /FROM bbs_invite_code ORDER BY/, rows: [{ id: 2, code: 'FI-FREE2345', note: 'a', created_by: 1, create_date: 10, used_by: 0, used_date: 0 }] },
      { test: /SUM\(CASE WHEN used_by = 0/, first: { unused: 4, used: 1 } },
    ]);
    const res = await app.request('/api/admin/invite?used=1&page=1&size=50', { headers: await cookies() }, env as never);
    const body = (await res.json()) as { code: number; data: { list: { code: string }[]; stats: { unused: number; used: number } } };
    expect(body.code).toBe(Code.OK);
    expect(body.data.list[0]?.code).toBe('FI-USED2345');
    expect(body.data.stats).toEqual({ unused: 4, used: 1 });
  });
});

describe('POST /api/admin/invite', () => {
  it('count 越界（0 / 101）→ -10', async () => {
    const { env } = makeEnv([{ test: /bbs_invite_code/, rows: [] }]);
    for (const count of [0, 101]) {
      const res = await app.request(
        '/api/admin/invite',
        { method: 'POST', headers: await cookies(), body: JSON.stringify({ count }) },
        env as never,
      );
      const body = (await res.json()) as { code: number };
      expect(body.code).toBe(Code.VALIDATION_ERROR);
    }
  });

  it('生成 2 个码：逐个 INSERT（带备注与创建人），返回明文', async () => {
    const { env, calls } = makeEnv([
      { test: /SELECT id FROM bbs_invite_code WHERE code = \?/, first: null },
      { test: /INSERT INTO bbs_invite_code/, rows: [], changes: 1 },
    ]);
    const res = await app.request(
      '/api/admin/invite',
      { method: 'POST', headers: await cookies(), body: JSON.stringify({ count: 2, note: '2027元旦' }) },
      env as never,
    );
    const body = (await res.json()) as { code: number; data: { count: number; codes: string[] } };
    expect(body.code).toBe(Code.OK);
    expect(body.data.codes).toHaveLength(2);
    const inserts = calls.filter((c) => /INSERT INTO bbs_invite_code/.test(c.sql));
    expect(inserts).toHaveLength(2);
    expect(inserts[0]?.params[1]).toBe('2027元旦');
    expect(inserts[0]?.params[2]).toBe(1); // created_by = 管理员 uid
  });
});

describe('POST /api/admin/invite/void', () => {
  it('只作废未使用码（SQL 带 used_by = 0 守卫），回告实际条数', async () => {
    const { env, calls } = makeEnv([{ test: /DELETE FROM bbs_invite_code WHERE used_by = 0/, rows: [], changes: 1 }]);
    const res = await app.request(
      '/api/admin/invite/void',
      { method: 'POST', headers: await cookies(), body: JSON.stringify({ ids: [1, 2] }) },
      env as never,
    );
    const body = (await res.json()) as { code: number; data: { voided: number } };
    expect(body.code).toBe(Code.OK);
    expect(body.data.voided).toBe(1);
    expect(calls.some((c) => /DELETE FROM bbs_invite_code WHERE used_by = 0 AND id IN \(\?,\?\)/.test(c.sql))).toBe(true);
  });

  it('空 ids → -10', async () => {
    const { env } = makeEnv([{ test: /DELETE FROM bbs_invite_code/, rows: [], changes: 0 }]);
    const res = await app.request(
      '/api/admin/invite/void',
      { method: 'POST', headers: await cookies(), body: JSON.stringify({ ids: [] }) },
      env as never,
    );
    expect(((await res.json()) as { code: number }).code).toBe(Code.VALIDATION_ERROR);
  });
});
