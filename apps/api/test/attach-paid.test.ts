/**
 * v7 附件下载闸门（附件不再单独定价，统一随整帖购买）：
 *  - 整帖购买：content_buy>0 时，作者/上传者/管理员(gid1)/超版(gid2) 豁免；其余登录用户须有
 *    bbs_paylist type=1 记录，游客要求登录；未购拒绝且 downloads 不计数。
 *  - 站点下载扣分 down_exp/down_gold/down_rmb：仅对「非豁免且未购整帖」的下载者生效；
 *    作者/管理员/超版/已购整帖（skipDownloadFee）一律跳过，避免购买后按次重复扣费。
 *  - 预览与下载共用同一闸门。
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

interface Opts {
  buyerUid?: number;
  buyerGid?: number;
  uploaderUid?: number;
  /** 主题付费位（content_buy=0 免费帖） */
  thread?: { content_buy: number; uid: number };
  /** 已购 paylist 命中（type=1） */
  purchased?: boolean;
  /** tt_credits 下载扣分规则（kv；缺省全 0=关闭） */
  creditsRules?: Record<string, number>;
  /** 下载者三币余额（down_* 规则读取） */
  balance?: { credits: number; golds: number; rmbs: number };
  /** 游客视角（uid=0/gid=0） */
  guest?: boolean;
}

function rules(o: Opts): SqlRule[] {
  const buyerUid = o.guest ? 0 : (o.buyerUid ?? 2);
  const buyerGid = o.guest ? 0 : (o.buyerGid ?? 101);
  const th = o.thread ?? { content_buy: 0, uid: 99 };
  const bal = o.balance ?? { credits: 100, golds: 100, rmbs: 100 };
  return [
    {
      test: /SELECT v FROM bbs_kv WHERE k = \?/,
      first: (p: readonly unknown[]) =>
        p[0] === 'tt_credits'
          ? { v: JSON.stringify(o.creditsRules ?? {}) }
          : p[0] === 'setting'
            ? { v: JSON.stringify({ runlevel: 5, lang: 'zh-cn' }) }
            : { v: '{}' },
    },
    { test: /FROM bbs_session WHERE sid/, first: () => ({ uid: buyerUid, last_date: now() }) },
    { test: /token_version FROM bbs_user WHERE uid = \?/, first: () => ({ uid: buyerUid, gid: buyerGid, username: `u${buyerUid}`, token_version: 0 }) },
    { test: /SELECT v FROM bbs_cache/, first: null },
    { test: /REPLACE INTO bbs_cache/, rows: [] },
    { test: /FROM bbs_forum ORDER BY/, rows: [FORUM1] },
    { test: /bbs_forum_access/, rows: [] },
    { test: /FROM bbs_group/, rows: [GROUP_ADMIN, GROUP_LEVEL1, GROUP_GUEST_OPEN] },
    {
      test: /SELECT aid,uid,tid,pid,filename,orgfilename,filesize,isimage,status,credits.*FROM bbs_attach WHERE aid/,
      first: () => ({ aid: 42, uid: o.uploaderUid ?? 1, tid: 9, pid: 7, filename: 'attach/202410/p.bin', orgfilename: 'p.bin', filesize: 5, isimage: 0, status: 1, credits: 0, golds: 0, rmbs: 0, reply_hide: 0 }),
    },
    { test: /SELECT fid,content_buy,uid,ok.*FROM bbs_thread WHERE tid/, first: { fid: 1, ok: 1, ...th } },
    { test: /SELECT plid FROM bbs_paylist WHERE tid = \? AND uid = \? AND type = 1/, first: o.purchased ? { plid: 1 } : null },
    // 下载扣分（down_*）：余额读取 + 扣减/入账 UPDATE + 流水 + 组重算
    { test: /SELECT credits,golds,rmbs FROM bbs_user WHERE uid = \?/, first: () => ({ ...bal }) },
    { test: /SELECT gid,credits FROM bbs_user WHERE uid = \?/, first: () => ({ gid: buyerGid, credits: bal.credits }) },
    { test: /UPDATE bbs_user SET gid = \?/, rows: [] },
    { test: /UPDATE bbs_user SET (credits|golds|rmbs) = /, changes: 1, rows: [] },
    { test: /INSERT INTO bbs_point_log/, rows: [] },
    { test: /UPDATE bbs_attach SET downloads/, rows: [] },
  ];
}

function envOf(o: Opts) {
  const { db, calls } = fakeD1Sql(rules(o));
  const r2 = fakeR2();
  r2.store.set('attach/202410/p.bin', { data: new TextEncoder().encode('DATA'), contentType: 'application/octet-stream' });
  return { env: { DB: db, CACHE: fakeKv(), FILES: r2, SITE_URL: 'http://localhost' }, calls };
}

const buyerHeaders = (): HeadersInit => ({ cookie: 'sid=sessA' });

beforeEach(() => l0Clear());

describe('GET /api/attachments/:aid/download（整帖购买闸门）', () => {
  it('付费主题未购且非作者/管理员 → 拒下载（buyRequired），downloads 不计数', async () => {
    const r = envOf({ thread: { content_buy: 50, uid: 99 }, buyerUid: 2, buyerGid: 101, uploaderUid: 1 });
    const res = await app.request('/api/attachments/42/download', { headers: buyerHeaders() }, r.env as never);
    const body = (await res.json()) as { code: number; message: string };
    expect(body.code).toBe(Code.NO_PERMISSION);
    expect(body.message).toContain('先购买该主题');
    expect(r.calls.some((c) => /UPDATE bbs_attach SET downloads/.test(c.sql))).toBe(false);
  });

  it('付费主题已购（paylist 命中）→ 放行并 downloads+1', async () => {
    const r = envOf({ thread: { content_buy: 50, uid: 99 }, buyerUid: 2, purchased: true });
    const res = await app.request('/api/attachments/42/download', { headers: buyerHeaders() }, r.env as never);
    expect(res.status).toBe(200);
    expect(r.calls.some((c) => /UPDATE bbs_attach SET downloads/.test(c.sql))).toBe(true);
  });

  it('付费主题作者本人 → 免验放行（不查 paylist）', async () => {
    const r = envOf({ thread: { content_buy: 50, uid: 2 }, buyerUid: 2, buyerGid: 101 });
    const res = await app.request('/api/attachments/42/download', { headers: buyerHeaders() }, r.env as never);
    expect(res.status).toBe(200);
    expect(r.calls.some((c) => /SELECT plid FROM bbs_paylist/.test(c.sql))).toBe(false);
  });

  it('管理员（gid=1）下载他人付费帖附件 → 豁免放行，无流水/购买查询', async () => {
    const r = envOf({ thread: { content_buy: 50, uid: 99 }, buyerUid: 1, buyerGid: 1, uploaderUid: 9 });
    const res = await app.request('/api/attachments/42/download', { headers: buyerHeaders() }, r.env as never);
    expect(res.status).toBe(200);
    expect(r.calls.some((c) => /SELECT plid FROM bbs_paylist/.test(c.sql))).toBe(false);
    expect(r.calls.some((c) => /INSERT INTO bbs_point_log/.test(c.sql))).toBe(false);
  });

  it('超级版主（gid=2）下载他人付费帖附件 → 豁免放行', async () => {
    const r = envOf({ thread: { content_buy: 50, uid: 99 }, buyerUid: 2, buyerGid: 2, uploaderUid: 9 });
    const res = await app.request('/api/attachments/42/download', { headers: buyerHeaders() }, r.env as never);
    expect(res.status).toBe(200);
    expect(r.calls.some((c) => /SELECT plid FROM bbs_paylist/.test(c.sql))).toBe(false);
  });

  it('游客访问付费主题附件 → 要求登录（NOT_LOGIN）', async () => {
    const r = envOf({ guest: true, thread: { content_buy: 50, uid: 99 } });
    const res = await app.request('/api/attachments/42/download', { headers: buyerHeaders() }, r.env as never);
    const body = (await res.json()) as { code: number };
    expect(body.code).toBe(Code.NOT_LOGIN);
    expect(r.calls.some((c) => /UPDATE bbs_attach SET downloads/.test(c.sql))).toBe(false);
  });

  it('免费帖普通用户无下载扣分规则 → 直通 200、无流水', async () => {
    const r = envOf({ thread: { content_buy: 0, uid: 99 }, buyerUid: 2, buyerGid: 101 });
    const res = await app.request('/api/attachments/42/download', { headers: buyerHeaders() }, r.env as never);
    expect(res.status).toBe(200);
    expect(r.calls.some((c) => /INSERT INTO bbs_point_log/.test(c.sql))).toBe(false);
    expect(r.calls.some((c) => /UPDATE bbs_attach SET downloads/.test(c.sql))).toBe(true);
  });
});

describe('GET /api/attachments/:aid/download（down_* 站点下载扣分豁免）', () => {
  it('普通用户免费帖 down_exp=10（正=奖励）→ 同批 credits +10 并写经验流水', async () => {
    const r = envOf({ creditsRules: { down_exp: 10 }, balance: { credits: 100, golds: 0, rmbs: 0 } });
    const res = await app.request('/api/attachments/42/download', { headers: buyerHeaders() }, r.env as never);
    expect(res.status).toBe(200);
    const del = r.calls.find((c) => /UPDATE bbs_user SET credits = .*credits \+ \?/.test(c.sql));
    expect(del?.params).toEqual([10, 2]);
    expect(r.calls.some((c) => /INSERT INTO bbs_point_log/.test(c.sql))).toBe(true);
  });

  it('down_exp=-5 且余额不足 → 积分不足拒下载，downloads 不计数', async () => {
    const r = envOf({ creditsRules: { down_exp: -5 }, balance: { credits: 3, golds: 0, rmbs: 0 } });
    const res = await app.request('/api/attachments/42/download', { headers: buyerHeaders() }, r.env as never);
    const body = (await res.json()) as { code: number };
    expect(body.code).toBe(Code.FORM_INSUFFICIENT_CREDITS);
    expect(r.calls.some((c) => /UPDATE bbs_attach SET downloads/.test(c.sql))).toBe(false);
  });

  it('down_gold=2（正）→ golds +2，金币无 point_log 账本', async () => {
    const r = envOf({ creditsRules: { down_gold: 2 }, balance: { credits: 100, golds: 50, rmbs: 0 } });
    const res = await app.request('/api/attachments/42/download', { headers: buyerHeaders() }, r.env as never);
    expect(res.status).toBe(200);
    const del = r.calls.find((c) => /UPDATE bbs_user SET golds = .*golds \+ \?/.test(c.sql));
    expect(del?.params).toEqual([2, 2]);
    expect(r.calls.some((c) => /INSERT INTO bbs_point_log/.test(c.sql))).toBe(false);
  });

  it('已购整帖后再下载（down_gold=2）→ skipDownloadFee，不再按次扣金币', async () => {
    const r = envOf({ thread: { content_buy: 50, uid: 99 }, buyerUid: 2, purchased: true, creditsRules: { down_gold: 2 }, balance: { credits: 100, golds: 50, rmbs: 0 } });
    const res = await app.request('/api/attachments/42/download', { headers: buyerHeaders() }, r.env as never);
    expect(res.status).toBe(200);
    expect(r.calls.some((c) => /golds = golds \+ \?/.test(c.sql))).toBe(false);
    expect(r.calls.some((c) => /UPDATE bbs_attach SET downloads/.test(c.sql))).toBe(true);
  });

  it('付费帖作者本人下载（down_exp=10）→ 豁免下载扣分，无 credits 变动', async () => {
    const r = envOf({ thread: { content_buy: 50, uid: 2 }, buyerUid: 2, creditsRules: { down_exp: 10 }, balance: { credits: 100, golds: 0, rmbs: 0 } });
    const res = await app.request('/api/attachments/42/download', { headers: buyerHeaders() }, r.env as never);
    expect(res.status).toBe(200);
    expect(r.calls.some((c) => /UPDATE bbs_user SET credits = /.test(c.sql))).toBe(false);
  });

  it('管理员（gid=1）在免费帖且 down_gold=-1 规则下下载自己/他人附件 → 豁免，不扣金币、无流水', async () => {
    // 复现生产图一：站点下载扣分规则 down_gold=-1 旧代码对 admin 也每次扣（只扣不入账）；
    // v7 起 gid=1 命中 skipDownloadFee，down_* 段整体跳过。
    const r = envOf({ buyerUid: 1, buyerGid: 1, thread: { content_buy: 0, uid: 99 }, creditsRules: { down_gold: -1 }, balance: { credits: 0, golds: 0, rmbs: 0 } });
    const res = await app.request('/api/attachments/42/download', { headers: buyerHeaders() }, r.env as never);
    expect(res.status).toBe(200);
    expect(r.calls.some((c) => /golds = golds - \?/.test(c.sql))).toBe(false);
    expect(r.calls.some((c) => /INSERT INTO bbs_point_log/.test(c.sql))).toBe(false);
    expect(r.calls.some((c) => /UPDATE bbs_attach SET downloads/.test(c.sql))).toBe(true);
  });
});

describe('GET /api/attachments/:aid/preview（预览与下载同闸门）', () => {
  it('免费附件 → 直接放行预览（200）', async () => {
    const r = envOf({ thread: { content_buy: 0, uid: 99 }, buyerUid: 2 });
    const res = await app.request('/api/attachments/42/preview', { headers: buyerHeaders() }, r.env as never);
    expect(res.status).toBe(200);
  });

  it('未购整帖的附件预览 → NO_PERMISSION（不匿名内联直出）', async () => {
    const r = envOf({ thread: { content_buy: 50, uid: 99 }, buyerUid: 2, buyerGid: 101 });
    const res = await app.request('/api/attachments/42/preview', { headers: buyerHeaders() }, r.env as never);
    const body = (await res.json()) as { code: number };
    expect(body.code).toBe(Code.NO_PERMISSION);
  });
});
