/**
 * 游客内容闸（2027-01 站长要求）：
 *  - 游客能在列表里看到主题**标题**（含首页与发现页），但拿不到摘要/图片组（那是正文的一部分）；
 *  - 主题详情 / 正文 / 楼层内联回复 / 热门回复 / 搜索 / 版块页 对游客一律 NOT_LOGIN（-1），
 *    前端据此弹登录框，而不是 404 页；
 *  - 登录用户不受影响（回归位）。
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { app } from '../src/index';
import { Code, type ThreadListItem } from '@freeidx/shared';
import { fakeD1Sql, fakeKv, type SqlRule } from './helpers/fake-d1';
import { l0Clear } from '../src/core/cache';

const SETTING = JSON.stringify({
  runlevel: 5, sitename: 'FreeIDX', brief: 'b', url: 'http://localhost', kw: '', desc: '',
  user_create_on: 1, user_create_email_on: 0, user_resetpw_on: 1,
  forum_orderby: 0, update_views_on: 1, upload_max_size: 1048576, lang: 'zh-cn',
});

const GUEST_GROUP = {
  gid: 0, name: '游客组', creditsfrom: 0, creditsto: 0,
  allowread: 1, allowthread: 0, allowpost: 1, allowattach: 0, allowdown: 1,
  allowtop: 0, allowupdate: 0, allowdelete: 0, allowmove: 0, allowbanuser: 0, allowdeleteuser: 0, allowviewip: 0,
};
const FORUM_OPEN = {
  fid: 1, name: '默认版块', rank: 1, threads: 1, todayposts: 0, todaythreads: 0,
  brief: '介绍', announcement: '', accesson: 0, orderby: 0, icon: 0, moduids: '', seo_title: '', seo_keywords: '',
};
/** 带摘要与图片组的主题行：游客下发时必须被剥掉 */
const T2 = {
  tid: 2, fid: 1, top: 0, digest: 0, closed: 0, uid: 1, username: 'admin', avatar: 0,
  subject: '你好世界', posts: 1, views: 10, images: 0, files: 0, ok: 1,
  lastpid: 2, lastuid: 2, lastusername: 'user2', create_date: 1700000001, last_date: 1700000002,
  summary: '首帖正文的前三百字……', image_urls: '/files/a.png,/files/b.png',
};

function rules(over: SqlRule[] = []): SqlRule[] {
  return [
    ...over,
    { test: /FROM bbs_kv/, first: { v: SETTING } },
    { test: /FROM bbs_group/, rows: [GUEST_GROUP, { ...GUEST_GROUP, gid: 1, allowthread: 1 }] },
    { test: /FROM bbs_forum ORDER BY/, rows: [FORUM_OPEN] },
    { test: /bbs_forum_access/, rows: [] },
    { test: /bbs_thread_top/, rows: [] },
    { test: /FROM bbs_thread WHERE fid IN/, rows: [T2] },
    { test: /bbs_badge WHERE enabled/, rows: [] },
    { test: /FROM bbs_user WHERE uid IN/, rows: [] },
    { test: /bbs_thread_bounty/, rows: [] },
    { test: /bbs_cache/, first: null },
  ];
}

/** 登录会员（uid 2 / gid 0）会话 */
function member(over: SqlRule[] = []): SqlRule[] {
  const nowSec = Math.floor(Date.now() / 1000);
  return [
    { test: /FROM bbs_session WHERE sid/, first: { uid: 2, last_date: nowSec } },
    {
      test: /token_version FROM bbs_user WHERE uid = \?/,
      first: { uid: 2, gid: 0, username: 'user2', avatar: 0, ok: 1, token_version: 0, ban_scope: 0, ban_until: 0, ban_reason: '' },
    },
    ...rules(over),
  ];
}

function envFor(rs: SqlRule[]) {
  const { db, calls } = fakeD1Sql(rs);
  return { env: { DB: db, CACHE: fakeKv(), FILES: {}, SITE_URL: 'http://localhost' }, calls };
}

const COOKIE = { headers: { cookie: 'sid=sessA' } };

async function json(res: Response) {
  return (await res.json()) as { code: number; message: string } & Record<string, unknown>;
}

beforeEach(() => l0Clear());

describe('游客内容闸（游客只看得到标题）', () => {
  it('首页列表：游客仍能拿到标题，但摘要与图片组被剥掉', async () => {
    const { env } = envFor(rules());
    const body = await json(await app.request('/api/threads', {}, env as never));
    expect(body.code).toBe(Code.OK);
    const list = (body.data as { list: ThreadListItem[] }).list;
    expect(list).toHaveLength(1);
    expect(list[0]!.subject).toBe('你好世界');
    expect(list[0]!.summary).toBeUndefined();
    expect(list[0]!.imageUrls).toBeUndefined();
  });

  it('登录用户列表：摘要与图片组照旧下发（剥字段只针对游客）', async () => {
    const { env } = envFor(member());
    const body = await json(await app.request('/api/threads', COOKIE, env as never));
    expect(body.code).toBe(Code.OK);
    const list = (body.data as { list: ThreadListItem[] }).list;
    expect(list[0]!.summary).toBe('首帖正文的前三百字……');
    expect(list[0]!.imageUrls).toBe('/files/a.png,/files/b.png');
  });

  it('游客进版块页 → NOT_LOGIN（不是 403）', async () => {
    const { env, calls } = envFor(rules());
    const body = await json(await app.request('/api/forums/1/threads', {}, env as never));
    expect(body.code).toBe(Code.NOT_LOGIN);
    // 闸门在最前面：连列表 SQL 都没发出去
    expect(calls.some((c) => /FROM bbs_thread WHERE fid IN/.test(c.sql))).toBe(false);
  });

  it('登录用户进版块页 → 正常返回', async () => {
    const { env } = envFor(member());
    expect((await json(await app.request('/api/forums/1/threads', COOKIE, env as never))).code).toBe(Code.OK);
  });

  it('游客访问主题详情 / 正文 / 楼层回复 / 热门回复 / 搜索 → 全部 NOT_LOGIN', async () => {
    const { env, calls } = envFor([{ test: /light/i, first: null }, ...rules()]);
    for (const path of [
      '/api/threads/2',
      '/api/threads/2/content',
      '/api/posts/1/replies',
      '/api/threads/2/hot-posts',
      '/api/search?q=%E4%BD%A0%E5%A5%BD',
    ]) {
      const body = await json(await app.request(path, {}, env as never));
      expect(body.code, path).toBe(Code.NOT_LOGIN);
    }
    // 一条正文查询都不该发生（闸门先于一切取数）
    expect(calls.some((c) => /FROM bbs_post WHERE tid = \?/.test(c.sql))).toBe(false);
  });

  it('首屏 bootstrap 仍对游客开放（版块名/导航要继续可见）', async () => {
    const { env } = envFor([
      { test: /FROM bbs_announcement/, rows: [] },
      { test: /SELECT COUNT\(\*\) AS c FROM bbs_post$/, first: { c: 1 } },
      { test: /SELECT COUNT\(\*\) AS c FROM bbs_user$/, first: { c: 1 } },
      { test: /SELECT COUNT\(\*\) AS c FROM bbs_session$/, first: { c: 0 } },
      ...rules(),
    ]);
    const body = await json(await app.request('/api/bootstrap', {}, env as never));
    expect(body.code).toBe(Code.OK);
  });
});

/**
 * 搜索不得成为 VIP 专属帖的正文旁路：
 * 搜索命中正文摘要（range=all）曾不区分 vip_only —— 非 VIP 登录用户能把 VIP 帖正文当摘要读走，
 * 还能用「这个词命中了吗」反推正文内容。口径统一为：无权者只按标题命中，且永不下发摘要。
 */
describe('搜索对 VIP 专属帖的口径', () => {
  const VIP_THREAD = { ...T2, tid: 176, subject: '奥点云 100 台', vip_only: 1, snippet_raw: '秘密正文片段XYZ 直链在这里' };
  const searchRules = (): SqlRule[] => [
    { test: /AS snippet_raw/, rows: [VIP_THREAD] },
    { test: /SELECT COUNT\(\*\) AS c FROM bbs_thread/, first: { c: 1 } },
    ...member(),
  ];

  it('正文命中但标题不含 → 结果不下发（否则等于内容预言机）', async () => {
    const { env } = envFor(searchRules());
    const body = await json(
      await app.request('/api/search?q=%E7%A7%98%E5%AF%86&range=all', COOKIE, env as never),
    );
    expect(body.code).toBe(Code.OK);
    expect((body.data as { list: ThreadListItem[] }).list).toHaveLength(0);
  });

  it('标题命中 → 保留标题，但不带正文摘要', async () => {
    const { env } = envFor(searchRules());
    const body = await json(
      await app.request('/api/search?q=%E5%A5%A5%E7%82%B9%E4%BA%91&range=all', COOKIE, env as never),
    );
    expect(body.code).toBe(Code.OK);
    const list = (body.data as { list: ThreadListItem[] }).list;
    expect(list).toHaveLength(1);
    expect(list[0]!.subject).toBe('奥点云 100 台');
    expect(list[0]!.snippet).toBeUndefined();
  });
});
