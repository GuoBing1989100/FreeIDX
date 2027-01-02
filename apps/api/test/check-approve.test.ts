/** 回帖过审（POST /api/check act=1 opt=1）：尾列补写含 lastusername 标量子查询（§20.2 结构性修复） */
import { describe, it, expect, beforeEach } from 'vitest';
import { app } from '../src/index';
import { Code } from '@freeidx/shared';
import { fakeD1Sql, fakeKv, type SqlRule } from './helpers/fake-d1';
import { l0Clear } from '../src/core/cache';

const now = () => Math.floor(Date.now() / 1000);
const SETTING = JSON.stringify({ runlevel: 5, lang: 'zh-cn' });
const MODERATOR = { uid: 3, gid: 3, username: 'mod', avatar: 0, password: 'x', salt: '', token_version: 0, email: 'm@b.c', threads: 0, posts: 0 };
const GROUP_SEECHECK = {
  gid: 3, name: '版主', creditsfrom: 0, creditsto: 0,
  allowread: 1, allowthread: 1, allowpost: 1, allowattach: 1, allowdown: 1,
  allowtop: 1, allowupdate: 1, allowdelete: 1, allowmove: 1, allowbanuser: 0, allowdeleteuser: 0, allowviewip: 1,
  see_check: 1,
};

function rules(): SqlRule[] {
  return [
    { test: /SELECT v FROM bbs_kv WHERE k = \?/, first: { v: SETTING } },
    { test: /SELECT v FROM bbs_cache/, first: null },
    { test: /REPLACE INTO bbs_cache/, rows: [] },
    { test: /DELETE FROM bbs_cache/, rows: [] },
    { test: /FROM bbs_session WHERE sid/, first: (p: readonly unknown[]) => ({ uid: Number(p[0]) === 0 ? 0 : 3, last_date: now() }) },
    { test: /FROM bbs_user WHERE uid = \?/, first: () => MODERATOR },
    { test: /FROM bbs_group/, rows: [GROUP_SEECHECK] },
    { test: /FROM bbs_forum ORDER BY/, rows: [] },
    { test: /bbs_forum_access/, rows: [] },
    { test: /SELECT tid,uid,ok,create_date FROM bbs_post WHERE pid = \? AND isfirst = 0/, first: { tid: 9, uid: 7, ok: 0, create_date: 1700000000 } },
    { test: /UPDATE bbs_post|UPDATE bbs_thread/, rows: [] },
    /* 过审补发通知：读回帖+主题，写 bbs_notice */
    { test: /FROM bbs_post p JOIN bbs_thread th/, first: { tid: 9, uid: 7, message: '<p>回帖</p>', quotepid: 0, threadUid: 5, subject: '主题' } },
    { test: /INSERT INTO bbs_notice/, first: { nid: 1 } },
  ];
}

function makeEnv(rs = rules()) {
  const { db, calls } = fakeD1Sql(rs);
  return { env: { DB: db, CACHE: fakeKv(), FILES: {}, SITE_URL: 'http://localhost' } as never, calls };
}
const headers = (): HeadersInit => ({ 'content-type': 'application/json', cookie: 'sid=sessM; csrf=tok123', 'x-csrf-token': 'tok123' });

beforeEach(() => l0Clear());

describe('POST /api/check（回帖过审补列）', () => {
  it('act=1 opt=1：尾列补写含 lastusername 标量子查询（取回帖者当前用户名）', async () => {
    const { env, calls } = makeEnv();
    const res = await app.request('/api/check', { method: 'POST', headers: headers(), body: JSON.stringify({ act: 1, id: 100, opt: 1 }) }, env);
    expect(((await res.json()) as { code: number }).code).toBe(Code.OK);
    const tail = calls.find((c) =>
      /UPDATE bbs_thread SET lastpid = \?, lastuid = \?, last_date = \?, lastusername = \(SELECT username FROM bbs_user WHERE uid = \?\) WHERE tid = \? AND lastpid < \?/.test(c.sql),
    );
    expect(tail).toBeTruthy();
    expect(tail?.params).toEqual([100, 7, 1700000000, 7, 9, 100]);
    /* 同一分支补发「主题作者收到评论」通知：写时因待审跳过了，不补则作者永远收不到 */
    const notice = calls.find((c) => /INSERT INTO bbs_notice/.test(c.sql));
    expect(notice?.params?.[0]).toBe(7);
    expect(notice?.params?.[1]).toBe(5);
  });

  it('act=1 opt=-2：see_check 但无目标版块 allowdelete → 拒绝回帖真删（不执行任何删除）', async () => {
    const rs = rules();
    rs.push(
      { test: /SELECT t\.fid FROM bbs_post p INNER JOIN bbs_thread t/, first: { fid: 1 } },
      { test: /DELETE FROM bbs_post|DELETE FROM bbs_attach|DELETE FROM bbs_mypost/, rows: [] },
    );
    const { env, calls } = makeEnv(rs);
    const res = await app.request('/api/check', { method: 'POST', headers: headers(), body: JSON.stringify({ act: 1, id: 100, opt: -2 }) }, env);
    expect(((await res.json()) as { code: number }).code).toBe(Code.NO_PERMISSION);
    expect(calls.some((c) => /DELETE FROM bbs_post|DELETE FROM bbs_attach|DELETE FROM bbs_mypost/.test(c.sql))).toBe(false);
  });

  it('act=0 opt=-2：see_check 但无目标版块 allowdelete → 拒绝真删（不执行任何删除）', async () => {
    const rs = rules();
    rs.push(
      { test: /SELECT tid,fid,uid FROM bbs_thread WHERE tid/, first: { tid: 9, fid: 1, uid: 7 } },
      { test: /DELETE FROM bbs_thread|DELETE FROM bbs_post/, rows: [] },
    );
    const { env, calls } = makeEnv(rs);
    const res = await app.request('/api/check', { method: 'POST', headers: headers(), body: JSON.stringify({ act: 0, id: 9, opt: -2 }) }, env);
    expect(((await res.json()) as { code: number }).code).toBe(Code.NO_PERMISSION);
    expect(calls.some((c) => /DELETE FROM bbs_thread|DELETE FROM bbs_post/.test(c.sql))).toBe(false);
  });
});
describe('POST /api/check（主题计数随审核态回退/补回）', () => {
  const threadRule = (ok: number): SqlRule => ({
    test: /SELECT ok, create_date, fid, uid FROM bbs_thread WHERE tid = \?/,
    first: { ok, create_date: Math.floor(Date.now() / 1000), fid: 1, uid: 7 },
  });

  it('act=0 opt=-1：已发布主题被打回 → forum/user threads 各 -1（不含 todaythreads 之外的漂移）', async () => {
    const rs = [...rules(), threadRule(1), { test: /UPDATE bbs_forum/, rows: [] }, { test: /UPDATE bbs_user SET threads/, rows: [] }];
    const { env, calls } = makeEnv(rs);
    const res = await app.request('/api/check', { method: 'POST', headers: headers(), body: JSON.stringify({ act: 0, id: 9, opt: -1 }) }, env);
    expect(((await res.json()) as { code: number }).code).toBe(Code.OK);
    const forum = calls.find((c) => /UPDATE bbs_forum SET threads = threads - 1/.test(c.sql));
    expect(forum?.params).toEqual([1]);
    const user = calls.find((c) => /UPDATE bbs_user SET threads = threads \+ \?/.test(c.sql));
    expect(user?.params).toEqual([-1, 7]);
  });

  it('act=0 opt=1：被打回的主题重新通过 → counts 补回 +1', async () => {
    const rs = [...rules(), threadRule(-1), { test: /UPDATE bbs_forum/, rows: [] }, { test: /UPDATE bbs_user SET threads/, rows: [] }];
    const { env, calls } = makeEnv(rs);
    const res = await app.request('/api/check', { method: 'POST', headers: headers(), body: JSON.stringify({ act: 0, id: 9, opt: 1 }) }, env);
    expect(((await res.json()) as { code: number }).code).toBe(Code.OK);
    const forum = calls.find((c) => /UPDATE bbs_forum SET threads = threads \+ 1/.test(c.sql));
    expect(forum?.params).toEqual([1]);
  });

  it('act=0 opt=1：待审主题通过 → 计数不变（发帖时已计入）', async () => {
    const rs = [...rules(), threadRule(0), { test: /UPDATE bbs_forum/, rows: [] }];
    const { env, calls } = makeEnv(rs);
    const res = await app.request('/api/check', { method: 'POST', headers: headers(), body: JSON.stringify({ act: 0, id: 9, opt: 1 }) }, env);
    expect(((await res.json()) as { code: number }).code).toBe(Code.OK);
    expect(calls.some((c) => /UPDATE bbs_forum SET threads =/.test(c.sql))).toBe(false);
  });
});
