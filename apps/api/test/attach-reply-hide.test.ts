/**
 * 附件级「回复可见」（bbs_attach.reply_hide）：
 *  - 下载/预览共用 attachVisibilityGate：未回复普通会员 / 游客一律拒绝（堵按 aid 直取）；
 *  - 主题作者、附件上传者、管理员、已在本帖回复者放行；
 *  - 发帖带 replyHideAids 时，associateAttachments 在关联 UPDATE 写 reply_hide（勾选=1，其余=0）。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/index';
import { Code } from '@freeidx/shared';
import { fakeD1Sql, fakeKv, fakeR2, type SqlRule } from './helpers/fake-d1';
import { l0Clear } from '../src/core/cache';

const now = () => Math.floor(Date.now() / 1000);

const GROUP_ADMIN = {
  gid: 1, name: '管理员', creditsfrom: 0, creditsto: 0,
  allowread: 1, allowthread: 1, allowpost: 1, allowattach: 1, allowdown: 1,
  allowtop: 1, allowupdate: 1, allowdelete: 1, allowmove: 1, allowbanuser: 1, allowdeleteuser: 1, allowviewip: 1,
};
const GROUP_LEVEL1 = { ...GROUP_ADMIN, gid: 101, name: '初级会员', allowupdate: 0, allowdelete: 0, allowmove: 0, allowtop: 0, creditsfrom: 0, creditsto: 200 };
const GROUP_GUEST_OPEN = { ...GROUP_ADMIN, gid: 0, name: '游客', allowattach: 0, allowdown: 1 };
const FORUM1 = { fid: 1, name: '默认版块', rank: 1, threads: 2, todayposts: 0, todaythreads: 0, brief: '', announcement: '', accesson: 0, orderby: 0, icon: 0, moduids: '', seo_title: '', seo_keywords: '' };

interface GateOpts {
  viewerUid?: number;
  viewerGid?: number;
  threadUid?: number;
  attachUid?: number;
  replied?: boolean;
  guest?: boolean;
}

/** 下载/预览闸门链路的最小规则集（price=0 免费附件，跳过付费扣分） */
function gateRules(o: GateOpts): SqlRule[] {
  const viewerUid = o.guest ? 0 : (o.viewerUid ?? 2);
  const viewerGid = o.guest ? 0 : (o.viewerGid ?? 101);
  const threadUid = o.threadUid ?? 99;
  const attachUid = o.attachUid ?? 1;
  return [
    {
      test: /SELECT v FROM bbs_kv WHERE k = \?/,
      first: (p: readonly unknown[]) =>
        p[0] === 'tt_credits' ? { v: '{}' } : { v: JSON.stringify({ runlevel: 5, lang: 'zh-cn' }) },
    },
    { test: /FROM bbs_session WHERE sid/, first: () => ({ uid: viewerUid, last_date: now() }) },
    { test: /token_version FROM bbs_user WHERE uid = \?/, first: () => ({ uid: viewerUid, gid: viewerGid, username: `u${viewerUid}`, token_version: 0 }) },
    { test: /SELECT v FROM bbs_cache/, first: null },
    { test: /REPLACE INTO bbs_cache/, rows: [] },
    { test: /FROM bbs_forum ORDER BY/, rows: [FORUM1] },
    { test: /bbs_forum_access/, rows: [] },
    { test: /FROM bbs_group/, rows: [GROUP_ADMIN, GROUP_LEVEL1, GROUP_GUEST_OPEN] },
    {
      test: /SELECT aid,uid,tid,pid,filename,orgfilename,filesize,isimage,status,credits,reply_hide FROM bbs_attach WHERE aid/,
      first: () => ({ aid: 42, uid: attachUid, tid: 9, pid: 7, filename: 'attach/202410/p.bin', orgfilename: 'p.bin', filesize: 5, isimage: 0, status: 1, credits: 0, reply_hide: 1 }),
    },
    { test: /SELECT fid,content_buy,uid,ok FROM bbs_thread WHERE tid/, first: { fid: 1, content_buy: 0, uid: threadUid, ok: 1 } },
    // 回复可见校验：本帖 ok=1 回帖是否存在
    { test: /SELECT 1 AS x FROM bbs_post WHERE tid = \? AND uid = \? AND ok = 1/, first: o.replied ? { x: 1 } : null },
    { test: /SELECT plid FROM bbs_paylist/, first: null },
    { test: /SELECT vip_expire_at FROM bbs_user WHERE uid = \?/, first: { vip_expire_at: 0 } },
    { test: /SELECT 1 AS x FROM bbs_point_log/, first: null },
    { test: /SELECT credits,golds,rmbs FROM bbs_user WHERE uid = \?/, first: { credits: 100, golds: 100, rmbs: 100 } },
    { test: /UPDATE bbs_attach SET downloads/, rows: [] },
  ];
}

function gateEnv(o: GateOpts) {
  const { db, calls } = fakeD1Sql(gateRules(o));
  const r2 = fakeR2();
  r2.store.set('attach/202410/p.bin', { data: new TextEncoder().encode('DATA'), contentType: 'application/octet-stream' });
  return { env: { DB: db, CACHE: fakeKv(), FILES: r2, SITE_URL: 'http://localhost' }, calls };
}

const headers = (): HeadersInit => ({ cookie: 'sid=sessA' });

beforeEach(() => l0Clear());

describe('附件级回复可见：下载/预览闸门', () => {
  it('未回复普通会员下载 reply_hide=1 附件 → NO_PERMISSION，且不计数下载', async () => {
    const r = gateEnv({ viewerUid: 2, viewerGid: 101, threadUid: 99, attachUid: 1, replied: false });
    const res = await app.request('/api/attachments/42/download', { headers: headers() }, r.env as never);
    expect(((await res.json()) as { code: number }).code).toBe(Code.NO_PERMISSION);
    expect(r.calls.some((c) => /UPDATE bbs_attach SET downloads/.test(c.sql))).toBe(false);
  });

  it('未回复普通会员预览 reply_hide=1 附件 → NO_PERMISSION（预览与下载同闸门）', async () => {
    const r = gateEnv({ viewerUid: 2, viewerGid: 101, threadUid: 99, attachUid: 1, replied: false });
    const res = await app.request('/api/attachments/42/preview', { headers: headers() }, r.env as never);
    expect(((await res.json()) as { code: number }).code).toBe(Code.NO_PERMISSION);
  });

  it('已在本帖回复（bbs_post 命中）→ 下载 200', async () => {
    const r = gateEnv({ viewerUid: 2, viewerGid: 101, threadUid: 99, attachUid: 1, replied: true });
    const res = await app.request('/api/attachments/42/download', { headers: headers() }, r.env as never);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toContain('attachment');
  });

  it('主题作者（th.uid=下载者）即使无回复记录也放行 → 200', async () => {
    const r = gateEnv({ viewerUid: 99, viewerGid: 101, threadUid: 99, attachUid: 1, replied: false });
    const res = await app.request('/api/attachments/42/download', { headers: headers() }, r.env as never);
    expect(res.status).toBe(200);
  });

  it('管理员（gid=1）放行 → 200', async () => {
    const r = gateEnv({ viewerUid: 1, viewerGid: 1, threadUid: 99, attachUid: 1, replied: false });
    const res = await app.request('/api/attachments/42/download', { headers: headers() }, r.env as never);
    expect(res.status).toBe(200);
  });

  it('附件上传者本人（非主题作者、非管理员）放行 → 200', async () => {
    const r = gateEnv({ viewerUid: 2, viewerGid: 101, threadUid: 99, attachUid: 2, replied: false });
    const res = await app.request('/api/attachments/42/download', { headers: headers() }, r.env as never);
    expect(res.status).toBe(200);
  });

  it('游客（公开版块 allowdown=1）访问 reply_hide=1 附件 → NO_PERMISSION', async () => {
    const r = gateEnv({ guest: true });
    const res = await app.request('/api/attachments/42/download', { headers: headers() }, r.env as never);
    expect(((await res.json()) as { code: number }).code).toBe(Code.NO_PERMISSION);
  });
});

describe('发帖关联 replyHideAids（associateAttachments 写标记）', () => {
  it('勾选 aid=7 写 reply_hide=1，未勾选 aid=8 写 0', async () => {
    // 对齐 attach.test.ts 发帖关联链路的规则集（createThread 会 loadAuthorRow 查完整 bbs_user 行）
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
        body: JSON.stringify({ fid: 1, subject: '带回复可见附件', message: '<p>x</p>', doctype: 0, attachAids: [7, 8], replyHideAids: [7] }),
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
  });
});
