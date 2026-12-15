/**
 * 附件级积分售价（bbs_attach.credits 写路径）：
 *  - normalizeAttachCredits：仅保留正整数 aid + 非负整数 credits，重复 aid 以最后一次为准；
 *  - associateAttachments：显式上送 attachCredits 时在关联 UPDATE 写 credits（命中 aid 取价，缺失补 0）；
 *    不传 attachCredits 时 UPDATE 不含 credits 列（保留上传时写入的价格，向后兼容旧调用方/MCP）；
 *  - HTTP 发帖全链路：write 路由解析 attachCredits → core draft → associate 落库。
 * 下载扣费/豁免/已购放行由 attach-paid.test.ts 覆盖，此处不重复。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/index';
import { Code } from '@freeidx/shared';
import { associateAttachments, normalizeAttachCredits, normalizeAttachPrices } from '../src/modules/attach/routes';
import { fakeD1Sql, fakeKv, fakeR2, type SqlRule } from './helpers/fake-d1';
import { l0Clear } from '../src/core/cache';

const now = () => Math.floor(Date.now() / 1000);

const GROUP_ADMIN = {
  gid: 1, name: '管理员', creditsfrom: 0, creditsto: 0,
  allowread: 1, allowthread: 1, allowpost: 1, allowattach: 1, allowdown: 1,
  allowtop: 1, allowupdate: 1, allowdelete: 1, allowmove: 1, allowbanuser: 1, allowdeleteuser: 1, allowviewip: 1,
};
const FORUM1 = { fid: 1, name: '默认版块', rank: 1, threads: 2, todayposts: 0, todaythreads: 0, brief: '', announcement: '', accesson: 0, orderby: 0, icon: 0, moduids: '', seo_title: '', seo_keywords: '' };

beforeEach(() => l0Clear());

describe('normalizeAttachCredits 归一化', () => {
  it('清洗非法 aid/负值/非数字，重复 aid 以最后一次为准', () => {
    const out = normalizeAttachCredits([
      { aid: 7, credits: 50 },
      { aid: 7, credits: 30 },
      { aid: -1, credits: 1 },
      { aid: 'x', credits: 2 },
      { aid: 8, credits: -9 },
      { aid: 9, credits: 'abc' },
      null,
      'bad',
    ]);
    expect(out).toEqual([
      { aid: 7, credits: 30 },
      { aid: 8, credits: 0 },
      { aid: 9, credits: 0 },
    ]);
  });

  it('非数组输入返回空数组', () => {
    expect(normalizeAttachCredits(undefined)).toEqual([]);
    expect(normalizeAttachCredits(null)).toEqual([]);
    expect(normalizeAttachCredits({ aid: 1 })).toEqual([]);
  });
});

describe('normalizeAttachPrices 多币种归一化', () => {
  it('合法 type 保留、非法 type 回落 1、负值/非数字清零、重复 aid 以最后一次为准', () => {
    const out = normalizeAttachPrices([
      { aid: 7, type: 2, price: 50 },
      { aid: 7, type: 3, price: 30 },
      { aid: 8, type: 9, price: 10 },
      { aid: 9, type: 1, price: -5 },
      { aid: -1, type: 1, price: 1 },
      { aid: 10, type: 'x', price: 'abc' },
      null,
    ]);
    expect(out).toEqual([
      { aid: 7, type: 3, price: 30 },
      { aid: 8, type: 1, price: 10 },
      { aid: 9, type: 1, price: 0 },
      { aid: 10, type: 1, price: 0 },
    ]);
  });

  it('非数组输入返回空数组', () => {
    expect(normalizeAttachPrices(undefined)).toEqual([]);
    expect(normalizeAttachPrices(null)).toEqual([]);
  });
});

describe('associateAttachments 写附件售价', () => {
  function assocEnv() {
    const rules: SqlRule[] = [
      { test: /SELECT aid,filename,isimage FROM bbs_attach WHERE uid/, rows: [{ aid: 7, filename: 'tmp/1_a.png', isimage: 1 }] },
      { test: /UPDATE bbs_attach/, rows: [] },
      { test: /UPDATE bbs_post SET images/, rows: [] },
      { test: /UPDATE bbs_thread SET images/, rows: [] },
    ];
    const { db, calls } = fakeD1Sql(rules);
    const r2 = fakeR2();
    r2.store.set('tmp/1_a.png', { data: new TextEncoder().encode('PNG') });
    const env = { DB: db, CACHE: fakeKv(), FILES: r2, SITE_URL: 'http://localhost' };
    return { db, calls, env };
  }

  it('显式上送 attachCredits → UPDATE 含三币种列，params[4]=credits、params[7]=aid', async () => {
    const { db, calls, env } = assocEnv();
    await associateAttachments({
      db: db as never, env: env as never, uid: 1, tid: 500, pid: 100, isfirst: true, aids: [7],
      attachCredits: [{ aid: 7, credits: 88 }],
    });
    const upd = calls.find((c) => /UPDATE bbs_attach SET/.test(c.sql));
    expect(upd).toBeTruthy();
    expect(upd!.sql).toContain('credits = ?');
    expect(upd!.sql).toContain('golds = ?');
    expect(upd!.sql).toContain('rmbs = ?');
    expect(Number(upd!.params[4])).toBe(88); // credits
    expect(Number(upd!.params[5])).toBe(0);  // golds
    expect(Number(upd!.params[6])).toBe(0);  // rmbs
    expect(Number(upd!.params[7])).toBe(7);   // aid
  });

  it('不传 attachCredits/attachPrices → UPDATE 不含售价列（保留上传时价格）', async () => {
    const { db, calls, env } = assocEnv();
    await associateAttachments({
      db: db as never, env: env as never, uid: 1, tid: 500, pid: 100, isfirst: true, aids: [7],
    });
    const upd = calls.find((c) => /UPDATE bbs_attach SET/.test(c.sql));
    expect(upd).toBeTruthy();
    expect(upd!.sql).not.toContain('credits');
    expect(upd!.sql).not.toContain('golds');
    expect(upd!.sql).not.toContain('rmbs');
  });

  it('attachPrices type=2 金币 → 写 golds 列、credits/rmbs 为 0', async () => {
    const { db, calls, env } = assocEnv();
    await associateAttachments({
      db: db as never, env: env as never, uid: 1, tid: 500, pid: 100, isfirst: true, aids: [7],
      attachPrices: [{ aid: 7, type: 2, price: 66 }],
    });
    const upd = calls.find((c) => /UPDATE bbs_attach SET/.test(c.sql));
    expect(upd).toBeTruthy();
    expect(Number(upd!.params[4])).toBe(0);   // credits
    expect(Number(upd!.params[5])).toBe(66);  // golds
    expect(Number(upd!.params[6])).toBe(0);   // rmbs
    expect(Number(upd!.params[7])).toBe(7);
  });

  it('attachPrices type=3 人民币 → 写 rmbs 列', async () => {
    const { db, calls, env } = assocEnv();
    await associateAttachments({
      db: db as never, env: env as never, uid: 1, tid: 500, pid: 100, isfirst: true, aids: [7],
      attachPrices: [{ aid: 7, type: 3, price: 12 }],
    });
    const upd = calls.find((c) => /UPDATE bbs_attach SET/.test(c.sql));
    expect(upd).toBeTruthy();
    expect(Number(upd!.params[4])).toBe(0);
    expect(Number(upd!.params[5])).toBe(0);
    expect(Number(upd!.params[6])).toBe(12); // rmbs
    expect(Number(upd!.params[7])).toBe(7);
  });
});

describe('发帖全链路 attachCredits（write 路由 → core → associate）', () => {
  it('POST /api/threads 带 attachCredits → 关联 UPDATE 写对应积分价', async () => {
    const rules: SqlRule[] = [
      { test: /SELECT aid,filename,isimage FROM bbs_attach WHERE uid/, rows: [{ aid: 7, filename: 'tmp/1_a.png', isimage: 1 }, { aid: 8, filename: 'tmp/1_b.txt', isimage: 0 }] },
      { test: /SELECT aid,uid,tid,pid,filename,orgfilename,filesize,isimage,status,credits FROM bbs_attach WHERE aid/, first: () => ({ aid: 7, uid: 1, tid: 0, pid: 0, filename: 'tmp/1_a.png', orgfilename: 'a.png', filesize: 1, isimage: 1, status: 0, credits: 0 }) },
      { test: /INSERT INTO bbs_post/, first: { pid: 100 }, rows: [{ pid: 100 }] },
      { test: /INSERT INTO bbs_thread/, first: { tid: 500 }, rows: [{ tid: 500 }] },
      { test: /FROM bbs_thread WHERE tid = \?/, first: () => ({ fid: 1, closed: 0, top: 0, subject: '原标题', uid: 1, lastpid: 88 }) },
      { test: /SELECT fid,content_buy,uid,ok FROM bbs_thread WHERE tid/, first: { fid: 1, content_buy: 0, uid: 1, ok: 1 } },
      { test: /SELECT fid FROM bbs_thread WHERE tid/, first: { fid: 1 } },
      { test: /FROM bbs_forum ORDER BY/, rows: [FORUM1] },
      { test: /bbs_forum_access/, rows: [] },
      { test: /FROM bbs_group/, rows: [GROUP_ADMIN] },
      { test: /FROM bbs_session WHERE sid/, first: () => ({ uid: 1, last_date: now() }) },
      { test: /FROM bbs_user WHERE uid = \?/, first: () => ({ uid: 1, gid: 1, username: 'admin', avatar: 7, threads: 2, posts: 5, ok: 1, ban_scope: 0, ban_until: 0, ban_reason: '', token_version: 0 }) },
      { test: /SELECT v FROM bbs_kv WHERE k = \?/, first: { v: JSON.stringify({ runlevel: 5, lang: 'zh-cn' }) } },
      { test: /SELECT v FROM bbs_cache/, first: null },
      { test: /REPLACE INTO bbs_cache/, rows: [] },
      { test: /DELETE FROM bbs_cache/, rows: [] },
      { test: /DELETE FROM bbs_attach/, rows: [] },
      { test: /UPDATE bbs_attach/, rows: [] },
      { test: /SELECT isfirst FROM bbs_post WHERE pid/, first: { isfirst: 1 } },
      { test: /UPDATE bbs_post SET images/, rows: [] },
      { test: /UPDATE bbs_thread SET images/, rows: [] },
      { test: /UPDATE bbs_|DELETE FROM bbs_post|DELETE FROM bbs_thread|INSERT INTO bbs_my/, rows: [] },
    ];
    const { db, calls } = fakeD1Sql(rules);
    const r2 = fakeR2();
    r2.store.set('tmp/1_a.png', { data: new TextEncoder().encode('PNG') });
    r2.store.set('tmp/1_b.txt', { data: new TextEncoder().encode('TXT') });
    const env = { DB: db, CACHE: fakeKv(), FILES: r2, SITE_URL: 'http://localhost' };

    const res = await app.request(
      '/api/threads',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: 'sid=sessA; csrf=tok123', 'x-csrf-token': 'tok123' },
        body: JSON.stringify({
          fid: 1, subject: '带付费附件', message: '<p>x</p>', doctype: 0,
          attachAids: [7, 8], replyHideAids: [7],
          attachCredits: [{ aid: 7, credits: 50 }, { aid: 8, credits: 0 }],
        }),
      },
      env as never,
    );
    expect(((await res.json()) as { code: number }).code).toBe(Code.OK);

    const upds = calls.filter((c) => /UPDATE bbs_attach SET tid = \?, pid = \?, filename = \?, status = 1, reply_hide = \?, credits = \?, golds = \?, rmbs = \? WHERE aid = \?/.test(c.sql));
    expect(upds.length).toBe(2);
    const byAid = new Map<number, number>();
    for (const c of upds) byAid.set(Number(c.params[7]), Number(c.params[4]));
    expect(byAid.get(7)).toBe(50);
    expect(byAid.get(8)).toBe(0);
  });
});
