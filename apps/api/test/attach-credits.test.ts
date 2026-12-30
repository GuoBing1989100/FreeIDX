/**
 * 附件关联写路径（v7 起附件不再支持单件定价，credits/golds/rmbs 列保留但恒写 0）：
 *  - associateAttachments 仅写 tid/pid/filename/status=1/reply_hide 五个关联列，
 *    不再写 credits/golds/rmbs；
 *  - 发帖 HTTP 全链路：write 路由解析 attachAids + replyHideAids → core draft → associate 落库，
 *    请求体不再接受 attachCredits/attachPrices。
 * 下载闸门/扣分/豁免由 attach-paid.test.ts、attach-reply-hide.test.ts 覆盖，此处不重复。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/index';
import { Code } from '@freeidx/shared';
import { associateAttachments } from '../src/modules/attach/routes';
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

describe('associateAttachments 关联写列（v7 无单件价格）', () => {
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

  it('UPDATE 仅写 tid/pid/filename/status/reply_hide，不含 credits/golds/rmbs，reply_hide 透传', async () => {
    const { db, calls, env } = assocEnv();
    await associateAttachments({
      db: db as never, env: env as never, uid: 1, tid: 500, pid: 100, isfirst: true, aids: [7], replyHideAids: [7],
    });
    const upd = calls.find((c) => /UPDATE bbs_attach SET/.test(c.sql));
    expect(upd).toBeTruthy();
    expect(upd!.sql).toMatch(
      /SET tid = \?, pid = \?, filename = \?, status = 1, reply_hide = \? WHERE aid = \?/,
    );
    expect(upd!.sql).not.toContain('credits');
    expect(upd!.sql).not.toContain('golds');
    expect(upd!.sql).not.toContain('rmbs');
    // params: [tid, pid, newKey, replyHide, aid]
    expect(upd!.params).toEqual([500, 100, expect.any(String), 1, 7]);
  });

  it('未勾选回复可见时 reply_hide=0', async () => {
    const { db, calls, env } = assocEnv();
    await associateAttachments({
      db: db as never, env: env as never, uid: 1, tid: 500, pid: 100, isfirst: true, aids: [7],
    });
    const upd = calls.find((c) => /UPDATE bbs_attach SET/.test(c.sql));
    expect(upd).toBeTruthy();
    expect(Number(upd!.params[3])).toBe(0);
    expect(Number(upd!.params[4])).toBe(7);
  });
});

describe('发帖全链路（v7 无 attachPrices 字段）', () => {
  it('POST /api/threads 带 attachAids/replyHideAids → 关联 UPDATE 仅 5 列且 reply_hide 正确', async () => {
    const rules: SqlRule[] = [
      { test: /SELECT aid,filename,isimage FROM bbs_attach WHERE uid/, rows: [{ aid: 7, filename: 'tmp/1_a.png', isimage: 1 }, { aid: 8, filename: 'tmp/1_b.txt', isimage: 0 }] },
      { test: /SELECT aid,uid,tid,pid,filename,orgfilename,filesize,isimage,status,credits FROM bbs_attach WHERE aid/, first: () => ({ aid: 7, uid: 1, tid: 0, pid: 0, filename: 'tmp/1_a.png', orgfilename: 'a.png', filesize: 1, isimage: 1, status: 0, credits: 0 }) },
      { test: /INSERT INTO bbs_post/, first: { pid: 100 }, rows: [{ pid: 100 }] },
      { test: /INSERT INTO bbs_thread/, first: { tid: 500 }, rows: [{ tid: 500 }] },
      { test: /FROM bbs_thread WHERE tid = \?/, first: () => ({ fid: 1, closed: 0, top: 0, subject: '原标题', uid: 1, lastpid: 88 }) },
      { test: /SELECT fid,content_buy,uid,ok.*FROM bbs_thread WHERE tid/, first: { fid: 1, content_buy: 0, uid: 1, ok: 1 } },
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
          fid: 1, subject: '带回复可见附件', message: '<p>x</p>', doctype: 0,
          attachAids: [7, 8], replyHideAids: [7],
        }),
      },
      env as never,
    );
    expect(((await res.json()) as { code: number }).code).toBe(Code.OK);

    const upds = calls.filter((c) => /UPDATE bbs_attach SET tid = \?, pid = \?, filename = \?, status = 1, reply_hide = \? WHERE aid = \?/.test(c.sql));
    expect(upds.length).toBe(2);
    const byAid = new Map<number, number>();
    for (const c of upds) byAid.set(Number(c.params[4]), Number(c.params[3]));
    expect(byAid.get(7)).toBe(1);
    expect(byAid.get(8)).toBe(0);
    // 关联 UPDATE 不得再出现任何单件售价列
    expect(calls.some((c) => /UPDATE bbs_attach SET[\s\S]*?(credits|golds|rmbs)\s*=/.test(c.sql))).toBe(false);
  });
});
