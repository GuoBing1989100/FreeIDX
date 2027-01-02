/** GET /api/my/notices/unread：铃铛轮询用的轻量未读数（只 1 条 COUNT，不拉列表） */
import { describe, it, expect, beforeEach } from 'vitest';
import { app } from '../src/index';
import { Code } from '@freeidx/shared';
import { fakeD1Sql, fakeKv, type SqlRule } from './helpers/fake-d1';
import { l0Clear } from '../src/core/cache';

const now = () => Math.floor(Date.now() / 1000);
const SETTING = JSON.stringify({ runlevel: 5, lang: 'zh-cn' });
const USER = {
  uid: 7, gid: 6, username: 'u7', avatar: 0, password: 'x', salt: '', token_version: 0,
  email: 'u@b.c', threads: 0, posts: 0,
};
const GROUP = {
  gid: 6, name: '会员', creditsfrom: 0, creditsto: 0,
  allowread: 1, allowthread: 1, allowpost: 1, allowattach: 1, allowdown: 1,
  allowtop: 0, allowupdate: 0, allowdelete: 0, allowmove: 0, allowbanuser: 0, allowdeleteuser: 0, allowviewip: 0,
  see_check: 0,
};

function rules(unread = 4): SqlRule[] {
  return [
    { test: /SELECT v FROM bbs_kv WHERE k = \?/, first: { v: SETTING } },
    { test: /SELECT v FROM bbs_cache/, first: null },
    { test: /REPLACE INTO bbs_cache/, rows: [] },
    { test: /DELETE FROM bbs_cache/, rows: [] },
    { test: /FROM bbs_session WHERE sid/, first: { uid: 7, last_date: now() } },
    { test: /FROM bbs_user WHERE uid = \?/, first: () => USER },
    { test: /FROM bbs_group/, rows: [GROUP] },
    { test: /FROM bbs_forum ORDER BY/, rows: [] },
    { test: /bbs_forum_access/, rows: [] },
    { test: /SELECT COUNT\(\*\) AS c FROM bbs_notice WHERE recvuid = \? AND isread = 0/, first: { c: unread } },
  ];
}

function makeEnv(rs: SqlRule[] = rules()) {
  const { db, calls } = fakeD1Sql(rs);
  return { env: { DB: db, CACHE: fakeKv(), FILES: {}, SITE_URL: 'http://localhost' } as never, calls };
}
const cookie: HeadersInit = { cookie: 'sid=sess7' };

beforeEach(() => l0Clear());

describe('GET /api/my/notices/unread', () => {
  it('登录态：回 { unread } 且只发一条 COUNT（不碰列表查询）', async () => {
    const { env, calls } = makeEnv(rules(12));
    const res = await app.request('/api/my/notices/unread', { headers: cookie }, env);
    const body = (await res.json()) as { code: number; data?: { unread: number } };
    expect(body.code).toBe(Code.OK);
    expect(body.data?.unread).toBe(12);
    expect(calls.some((c) => /FROM bbs_notice WHERE recvuid = \? AND isread = 0/.test(c.sql))).toBe(true);
    /* 未读数轮询必须便宜：不允许顺带 SELECT 通知列表 */
    expect(calls.some((c) => /FROM bbs_notice n\b|SELECT nid FROM bbs_notice/.test(c.sql))).toBe(false);
  });

  it('未登录：回 NOT_LOGIN（前台只在登录态轮询）', async () => {
    const rs = rules();
    rs[4] = { test: /FROM bbs_session WHERE sid/, first: null };
    const { env } = makeEnv(rs);
    const res = await app.request('/api/my/notices/unread', { headers: { cookie: 'sid=' } }, env);
    expect(((await res.json()) as { code: number }).code).toBe(Code.NOT_LOGIN);
  });
});
