/**
 * 后台消息管理单测（/api/admin/notices）：
 *  - 单发：recvuid 有效 → 写一条 type=3 系统消息，公告关联源消息 nid；
 *  - 全员广播：recvuid 缺省/0 → 遍历所有注册用户批量写（noticeSendMany），公告 nid=0；
 *  - 校验：非正整数 recvuid → VALIDATION_ERROR；目标用户不存在 → VALIDATION_ERROR。
 * 离线：fakeD1Sql 脚本化 SQL；无出网。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/index';
import { Code } from '@freeidx/shared';
import { l0Clear } from '../src/core/cache';
import { fakeD1Sql, fakeKv, type SqlRule } from './helpers/fake-d1';
import { issueAdminToken } from '../src/core/auth/admin';

const ADMIN_SECRET = 'admin-jwt-secret';
const SETTING = JSON.stringify({ runlevel: 5, sitename: 'S', lang: 'zh-cn' });

function env(rules: SqlRule[]): Record<string, unknown> {
  const base: SqlRule[] = [
    {
      test: /SELECT v FROM bbs_kv WHERE k = \?/,
      first: (p: readonly unknown[]) => (p[0] === 'extensions' ? { v: '{}' } : p[0] === 'setting' ? { v: SETTING } : { v: '{}' }),
    },
    { test: /SELECT v FROM bbs_cache/, first: null },
    { test: /REPLACE INTO bbs_cache/, rows: [] },
    { test: /DELETE FROM bbs_cache/, rows: [] },
    { test: /SELECT gid,token_version FROM bbs_user/, first: { gid: 1, token_version: 0 } },
    ...rules,
  ];
  const { db } = fakeD1Sql(base);
  return { DB: db, CACHE: fakeKv(), FILES: {}, SITE_URL: 'http://localhost', JWT_SECRET: ADMIN_SECRET };
}

async function adminCookie(): Promise<Record<string, string>> {
  const at = await issueAdminToken(ADMIN_SECRET, 1, 0);
  return { 'content-type': 'application/json', cookie: `admin_at=${at}; csrf=t`, 'x-csrf-token': 't' };
}
async function json(res: Response): Promise<{ code: number; data: Record<string, unknown> }> {
  return (await res.json()) as { code: number; data: Record<string, unknown> };
}

const NOTICE_INSERT = /INSERT INTO bbs_notice/;
const ANNOUNCE_INSERT = /INSERT INTO bbs_announcement/;
const USER_BY_UID = /SELECT uid FROM bbs_user WHERE uid = \?/;
const ALL_USERS = /SELECT uid FROM bbs_user$/;

beforeEach(() => l0Clear());

describe('POST /api/admin/notices 单发', () => {
  it('有效 UID → 写一条系统消息，公告关联源 nid', async () => {
    const rules: SqlRule[] = [
      { test: USER_BY_UID, first: { uid: 7 } },
      { test: NOTICE_INSERT, first: { nid: 101 } },
      { test: ANNOUNCE_INSERT, first: { aid: 201 } },
    ];
    const res = await app.request(
      '/api/admin/notices',
      { method: 'POST', headers: await adminCookie(), body: JSON.stringify({ recvuid: 7, message: '你好', announcement: true }) },
      env(rules) as never,
    );
    const body = await json(res);
    expect(body.code).toBe(Code.OK);
    expect(body.data.broadcast).toBe(false);
    expect(body.data.count).toBe(1);
    expect(body.data.nid).toBe(101);
    expect(body.data.aid).toBe(201);
  });

  it('目标用户不存在 → VALIDATION_ERROR', async () => {
    const rules: SqlRule[] = [{ test: USER_BY_UID, first: null }];
    const res = await app.request(
      '/api/admin/notices',
      { method: 'POST', headers: await adminCookie(), body: JSON.stringify({ recvuid: 999, message: 'x' }) },
      env(rules) as never,
    );
    const body = await json(res);
    expect(res.status).toBe(200);
    expect(body.code).toBe(Code.VALIDATION_ERROR);
  });

  it('非正整数 recvuid → VALIDATION_ERROR', async () => {
    const res = await app.request(
      '/api/admin/notices',
      { method: 'POST', headers: await adminCookie(), body: JSON.stringify({ recvuid: -1, message: 'x' }) },
      env([]) as never,
    );
    const body = await json(res);
    expect(body.code).toBe(Code.VALIDATION_ERROR);
  });
});

describe('POST /api/admin/notices 全员广播', () => {
  it('recvuid 缺省 → 批量推给所有注册用户，公告 nid=0', async () => {
    const rules: SqlRule[] = [
      { test: ALL_USERS, rows: [{ uid: 2 }, { uid: 3 }] },
      { test: NOTICE_INSERT, first: { nid: 1 } },
      { test: ANNOUNCE_INSERT, first: { aid: 202 } },
    ];
    const res = await app.request(
      '/api/admin/notices',
      { method: 'POST', headers: await adminCookie(), body: JSON.stringify({ message: '全员通知', announcement: true }) },
      env(rules) as never,
    );
    const body = await json(res);
    expect(body.code).toBe(Code.OK);
    expect(body.data.broadcast).toBe(true);
    expect(body.data.count).toBe(2);
    expect(body.data.nid).toBe(0);
    expect(body.data.aid).toBe(202);
  });

  it('recvuid=0 同样按全员广播处理', async () => {
    const rules: SqlRule[] = [
      { test: ALL_USERS, rows: [{ uid: 5 }] },
      { test: NOTICE_INSERT, first: { nid: 1 } },
    ];
    const res = await app.request(
      '/api/admin/notices',
      { method: 'POST', headers: await adminCookie(), body: JSON.stringify({ recvuid: 0, message: '全员' }) },
      env(rules) as never,
    );
    const body = await json(res);
    expect(body.code).toBe(Code.OK);
    expect(body.data.broadcast).toBe(true);
    expect(body.data.count).toBe(1);
  });
});
