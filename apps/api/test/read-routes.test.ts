import { describe, it, expect, beforeEach } from 'vitest';
import { app } from '../src/index';
import { Code, type ThreadContentData } from '@freeidx/shared';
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
  fid: 1, name: '默认版块', rank: 1, threads: 2, todayposts: 0, todaythreads: 0,
  brief: '介绍', announcement: '', accesson: 0, orderby: 0, icon: 0, moduids: '', seo_title: '', seo_keywords: '',
};
const T2 = {
  tid: 2, fid: 1, top: 0, digest: 0, closed: 0, uid: 1, username: 'admin', avatar: 0,
  subject: '你好世界', posts: 1, views: 10, images: 0, files: 0, ok: 1,
  lastpid: 2, lastuid: 2, lastusername: 'user2', create_date: 1700000001, last_date: 1700000002,
};
const T1 = { ...T2, tid: 1, subject: '第一贴', posts: 0, lastpid: 1, lastuid: 1, lastusername: 'admin' };
const DETAIL = { ...T2, firstpid: 1, mods: 0, userip: 2130706433 };

function baseRules(over: Partial<Record<string, unknown[] | null>> = {}): SqlRule[] {
  const forum = (over['forum'] as unknown[]) ?? [FORUM_OPEN];
  const access = (over['access'] as unknown[]) ?? [];
  const threads = (over['threads'] as unknown[]) ?? [T2, T1];
  return [
    { test: /FROM bbs_kv/, first: { v: SETTING } },
    { test: /FROM bbs_group/, rows: [GUEST_GROUP, { ...GUEST_GROUP, gid: 1, allowread: 1, allowviewip: 1 }] },
    { test: /FROM bbs_forum ORDER BY/, rows: forum },
    /* bootstrap 站点数据卡 runtime 计数（全站贴子/用户数） */
    { test: /SELECT COUNT\(\*\) AS c FROM bbs_post$/, first: { c: 2 } },
    { test: /SELECT COUNT\(\*\) AS c FROM bbs_user$/, first: { c: 2 } },
    /* bootstrap 顺带下发的首页公告与在线人数（原先各是一个独立请求） */
    { test: /FROM bbs_announcement/, rows: [{ aid: 3, message: '系统公告 &amp; 提示', create_date: 1700000003 }] },
    { test: /SELECT COUNT\(\*\) AS c FROM bbs_session$/, first: { c: 7 } },
    { test: /bbs_forum_access/, rows: access },
    { test: /bbs_thread_top/, rows: [] },
    { test: /FROM bbs_thread WHERE fid IN/, rows: threads },
    { test: /FROM bbs_thread WHERE uid = \?/, rows: [T2] },
    { test: /FROM bbs_thread WHERE tid = \?/, first: DETAIL },
    /* 上一篇/下一篇（同版块 tid 邻接；UNION ALL 单语句取两条） */
    { test: /FROM bbs_thread WHERE fid = \? AND ok = 1 AND tid [<>] \?/, rows: [] },
    /* 用户页「最后活跃」（0002 后 user/routes 实时查 session 最后心跳） */
    { test: /FROM bbs_session WHERE uid = \?/, first: { last_date: 1700000002 } },
    /* 主题详情点赞计数 + 访问者态（A4/A5：bbs_like 实时 COUNT） */
    { test: /SELECT COUNT\(\*\) AS c FROM bbs_like WHERE tid = \?/, first: { c: 0 } },
    { test: /SELECT 1 AS x FROM bbs_like WHERE uid = \? AND tid = \?/, first: null },
    { test: /SELECT COUNT\(\*\) AS c FROM bbs_favorite WHERE tid = \?/, first: { c: 0 } },
    /*  楼层点赞计数（一次 IN 批量；游客无已赞集合查询） */
    { test: /FROM bbs_post_like WHERE pid IN/, rows: [] },
    /* 用户页粉丝/关注计数 + 是否已关注（0002_social） */
    { test: /SELECT COUNT\(\*\) AS c FROM bbs_follow/, first: { c: 0 } },
    { test: /SELECT 1 AS x FROM bbs_follow/, first: null },
    { test: /UPDATE bbs_thread SET views/, rows: [] },
    { test: /FROM bbs_post WHERE tid = \?/, rows: [
      { pid: 1, tid: 2, uid: 1, isfirst: 1, ok: 1, create_date: 1700000001, userip: 16 << 24, images: 0, files: 0, doctype: 0, quotepid: 0, message: '原始首贴', message_fmt: '<p>首贴内容</p>' },
      { pid: 2, tid: 2, uid: 2, isfirst: 0, ok: 1, create_date: 1700000002, userip: 16 << 24, images: 0, files: 0, doctype: 0, quotepid: 1, message: '原始回复', message_fmt: '<p>回复内容</p>' },
    ] },
    { test: /FROM bbs_post WHERE (ok = 1 AND )?pid IN/, rows: [{ pid: 1, uid: 1, message_fmt: '<p>首贴内容</p>' }] },
    { test: /bbs_attach/, rows: [] },
    { test: /FROM bbs_user WHERE uid IN/, rows: (params) => params.map((uid) => Number(uid) === 2 ? { uid: 2, username: 'user2', avatar: 9 } : { uid: Number(uid), username: 'admin', avatar: 0 }) },
    { test: /FROM bbs_user WHERE uid = \?/, first: { uid: 1, gid: 1, username: 'admin', avatar: 0, threads: 2, posts: 5, credits: 3, create_date: 1, login_date: 2 } },
    // v21 悬赏：详情视图查询托管行（测试默认无悬赏 → bounty=null，不触发配置/权限装配）
    { test: /FROM bbs_thread_bounty/, first: null },
    { test: /bbs_cache/, first: null },
  ];
}

function envFor(rules: SqlRule[]) {
  const { db, calls } = fakeD1Sql(rules);
  return { env: { DB: db, CACHE: fakeKv(), FILES: {}, SITE_URL: 'http://localhost' }, calls };
}

/**
 * 登录态规则（默认 uid 2 / gid 0 普通会员）。
 * 游客内容闸（2027-01）上线后，主题详情 / 版块页 / 搜索 对游客一律 NOT_LOGIN：
 * 这些用例原本以游客身份调用详情，现在必须带上会话行，否则测的是闸门而不是业务逻辑。
 * 规则须排在 baseRules 之前（fakeD1Sql 按顺序命中）。
 */
function memberSession(uid = 2, gid = 0): SqlRule[] {
  const nowSec = Math.floor(Date.now() / 1000);
  return [
    { test: /FROM bbs_session WHERE sid/, first: { uid, last_date: nowSec } },
    {
      test: /token_version FROM bbs_user WHERE uid = \?/,
      first: { uid, gid, username: uid === 2 ? 'user2' : `u${uid}`, avatar: 9, ok: 1, token_version: 0, ban_scope: 0, ban_until: 0, ban_reason: '' },
    },
  ];
}

/** 登录态 Cookie（与 memberSession 配对使用） */
const MEMBER_COOKIE = { headers: { cookie: 'sid=sessA' } };

async function json(res: Response) {
  return (await res.json()) as { code: number; message: string } & Record<string, unknown>;
}

beforeEach(() => l0Clear());

describe('只读接口集成（T1-4 DoD）', () => {
  it('GET /api/threads：游客列表 + camelCase DTO + 查询数远低于 50', async () => {
    const { env, calls } = envFor(baseRules());
    const res = await app.request('/api/threads', {}, env as never);
    const body = await json(res);
    expect(body.code).toBe(Code.OK);
    const data = body.data as { list: Record<string, unknown>[]; totalPage: number; nextCursor: number; cursorCol: string };
    expect(data.list).toHaveLength(2);
    expect(data.list[0]!.subject).toBe('你好世界');
    expect(data.list[0]!.createDate).toBe(1700000001);
    expect(data.list[0]!).not.toHaveProperty('create_date');
    expect(data.nextCursor).toBe(1);
    expect(data.cursorCol).toBe('lastpid'); // 默认版块序按最后回复；前端据此拼 before_lastpid
    expect(calls.length).toBeLessThanOrEqual(15);
    expect(calls.filter((c) => /FROM bbs_user/.test(c.sql))).toHaveLength(1); // 作者 V 头衔/预设头像随行批量补查恰 1 次
  });

  it('GET /api/threads：悬赏帖列表批量下发 bounty 摘要，无悬赏帖不下发（v22）', async () => {
    const rules = baseRules();
    // 列表批量 IN 查询优先命中（详情单查 tid=? 仍落 baseRules 的 first:null，互不干扰）
    rules.unshift({
      test: /FROM bbs_thread_bounty WHERE tid IN/,
      rows: [{ tid: 2, amount: 10, status: 0 }],
    });
    const { env, calls } = envFor(rules);
    const body = await json(await app.request('/api/threads', {}, env as never));
    expect(body.code).toBe(Code.OK);
    const list = (body.data as { list: Record<string, unknown>[] }).list;
    const t2 = list.find((x) => x.tid === 2)!;
    expect(t2.bounty).toEqual({ amount: 10, status: 0 });
    const t1 = list.find((x) => x.tid === 1)!;
    expect(t1).not.toHaveProperty('bounty');
    // 整页仅一次批量悬赏查询（无逐帖 N+1）
    expect(calls.filter((c) => /FROM bbs_thread_bounty/.test(c.sql))).toHaveLength(1);
  });

  it('置顶合并：同级按置顶时间倒序（top_at DESC，存量 0 回落 tid DESC）', async () => {
    const { env, calls } = envFor(baseRules());
    expect((await json(await app.request('/api/threads', {}, env as never))).code).toBe(Code.OK);
    const top = calls.find((c) => /bbs_thread_top/.test(c.sql))!;
    expect(top.sql).toMatch(/ORDER BY tt\.top DESC, tt\.top_at DESC, t\.tid DESC/);
  });

  it('置顶合并：首页只放全站置顶（top=3），本版置顶不占首页', async () => {
    const { env, calls } = envFor(baseRules());
    expect((await json(await app.request('/api/threads', {}, env as never))).code).toBe(Code.OK);
    const top = calls.find((c) => /bbs_thread_top/.test(c.sql))!;
    // 首页若把各级置顶都前置，版块一多顶部全是置顶帖，正常新帖被挤走
    expect(top.sql).toMatch(/tt\.top = 3/);
    expect(top.sql).not.toMatch(/tt\.top >= 1/);
  });

  it('置顶合并：版块页并入全站置顶（top=3，任意版块都出现）', async () => {
    /* 游客已不能进版块页（内容闸），这里用普通会员登录态跑业务逻辑 */
    const { env, calls } = envFor([...memberSession(), ...baseRules()]);
    expect((await json(await app.request('/api/forums/1/threads', MEMBER_COOKIE, env as never))).code).toBe(Code.OK);
    const top = calls.find((c) => /bbs_thread_top/.test(c.sql))!;
    // 只按本版块 fid 过滤会让「全站置顶」退化成「本版置顶」；必须放行任意版块的 top=3
    expect(top.sql).toMatch(/\(tt\.fid = \? OR tt\.top = 3\)/);
    expect(top.params?.[0]).toBe(1);
  });

  it('置顶合并：语言筛选时参数次序与占位符一致（cond → ok → lang）', async () => {
    const { env, calls } = envFor(baseRules());
    expect((await json(await app.request('/api/threads?lang=zh', {}, env as never))).code).toBe(Code.OK);
    const top = calls.find((c) => /bbs_thread_top/.test(c.sql))!;
    // SQL 里 okCond（t.uid = ?）在 langCond（t.lang = ?）之前，绑定次序必须一致，
    // 否则游客 uid=0 会与语言串错位，置顶块静默查空（只有徽章、不前置）。
    expect(top.sql).toMatch(/t\.uid = \?[\s\S]*t\.lang = \?/);
    expect(top.params).toEqual([0, 'zh']);
    // 未标注语言（NULL/空串）的帖子必须参与语言页签：否则纯数字标题等无法识别的帖子
    // 在任何语言筛选下都不可见 =「发了帖前台看不到」。
    expect(top.sql).toMatch(/t\.lang IS NULL/);
  });

  it('digest=1 时不并置顶表', async () => {
    const { env, calls } = envFor(baseRules());
    const res = await app.request('/api/threads?digest=1', {}, env as never);
    expect((await json(res)).code).toBe(Code.OK);
    expect(calls.some((c) => /bbs_thread_top/.test(c.sql))).toBe(false);
  });

  describe('列表排序：置顶固定最前；精华与普通统一按回复时间（精华可被超过）', () => {
    it('默认列表（digest=0）按最后回复 lastpid 排序，精华不做分组前置', async () => {
      const { env, calls } = envFor(baseRules());
      await app.request('/api/threads?page=1', {}, env as never);
      const q = calls.find((c) => /FROM bbs_thread WHERE fid IN/.test(c.sql))!;
      expect(q.sql).toMatch(/ORDER BY lastpid DESC/);
      expect(q.sql).not.toContain('(digest > 0) DESC');
    });

    it('显式 orderby=tid 按发帖时间排序，同样不叠加精华分组', async () => {
      const { env, calls } = envFor(baseRules());
      await app.request('/api/threads?orderby=tid', {}, env as never);
      const q = calls.find((c) => /FROM bbs_thread WHERE fid IN/.test(c.sql))!;
      expect(q.sql).toMatch(/ORDER BY tid DESC/);
      expect(q.sql).not.toContain('(digest > 0) DESC');
    });

    it('digest=1 精华视图仅过滤精华并按回复时间排序', async () => {
      const { env, calls } = envFor(baseRules());
      await app.request('/api/threads?digest=1', {}, env as never);
      const q = calls.find((c) => /FROM bbs_thread WHERE fid IN/.test(c.sql))!;
      expect(q.sql).toContain('digest > 0');
      expect(q.sql).toMatch(/ORDER BY lastpid DESC/);
      expect(q.sql).not.toContain('(digest > 0) DESC');
    });

    it('版块页默认列表同样按 lastpid、精华不分组', async () => {
      const { env, calls } = envFor([...memberSession(), ...baseRules()]);
      await app.request('/api/forums/1/threads', MEMBER_COOKIE, env as never);
      const q = calls.find((c) => /FROM bbs_thread WHERE fid IN/.test(c.sql))!;
      expect(q.sql).toMatch(/ORDER BY lastpid DESC/);
      expect(q.sql).not.toContain('(digest > 0) DESC');
    });

    it('before 游标深翻保持单键 keyset（lastpid < ? + ORDER BY lastpid DESC）', async () => {
      const { env, calls } = envFor(baseRules());
      await app.request('/api/threads?before_lastpid=5', {}, env as never);
      const q = calls.find((c) => /FROM bbs_thread WHERE fid IN/.test(c.sql))!;
      expect(q.sql).toContain('lastpid < ?');
      expect(q.sql).toMatch(/ORDER BY lastpid DESC/);
    });

    it('置顶帖合并到列表最前，不被回复时间排序挤下（置顶不可超过）', async () => {
      const rules = baseRules();
      const topRule = rules.find((r) => r.test.source === 'bbs_thread_top')!;
      topRule.rows = [{ ...T2, tid: 99, top: 3, subject: '全站置顶', lastpid: 1, last_date: 1 }];
      const { env } = envFor(rules);
      const body = await json(await app.request('/api/threads?page=1', {}, env as never));
      const list = (body.data as { list: { tid: number; top: number }[] }).list;
      expect(list[0]!.tid).toBe(99);
      expect(list[0]!.top).toBe(3);
    });
  });

  it('编号分页：page=1 走首页窗口（无 OFFSET），page>1 走浅层 OFFSET 移动窗口', async () => {
    const p1 = envFor(baseRules());
    expect((await json(await app.request('/api/threads?page=1', {}, p1.env as never))).code).toBe(Code.OK);
    const q1 = p1.calls.find((c) => /FROM bbs_thread WHERE fid IN/.test(c.sql))!;
    expect(q1.sql).not.toContain('OFFSET'); // 首页仍是 LIMIT size，与游标窗口一致

    const p2 = envFor(baseRules());
    expect((await json(await app.request('/api/threads?page=2', {}, p2.env as never))).code).toBe(Code.OK);
    const q2 = p2.calls.find((c) => /FROM bbs_thread WHERE fid IN/.test(c.sql))!;
    expect(q2.sql).toMatch(/LIMIT \? OFFSET \?/); // 编号页码真正移动窗口，修复"点第2页仍是第1页"
    expect(q2.params).toContain(30); // THREAD_LIST size=30 → 第 2 页 OFFSET 30
    expect(p2.calls.some((c) => /bbs_thread_top/.test(c.sql))).toBe(false); // 置顶仅首页并入
  });

  it('列表 SQL 下推审核可见性；游标取本页最后一条可见主题', async () => {
    // 最后一行 ok=0（待审）：游客不可见，游标必须回退到上一条可见行（T2.lastpid=2），
    // 否则下一页以 1 为 before 会把 T2 之后的内容整段跳过/重复。
    const rs = baseRules({ threads: [T2, { ...T1, ok: 0 }] });
    const { env, calls } = envFor(rs);
    const body = await json(await app.request('/api/threads?page=1', {}, env as never));
    expect(body.code).toBe(Code.OK);
    const d = body.data as { list: { tid: number }[]; nextCursor: number };
    expect(d.list.map((x) => x.tid)).toEqual([2]);
    expect(d.nextCursor).toBe(2);
    const q = calls.find((c) => /FROM bbs_thread WHERE fid IN/.test(c.sql));
    expect(q?.sql).toContain('ok = 1');
    expect(q?.sql).toContain('ok <> -2');
  });

  it('GET /api/threads/2：作者映射 + 引用块 + 游客权限位 + userip 不外泄', async () => {
    const rules = baseRules();
    rules.push({
      test: /FROM bbs_thread_reward/,
      rows: [{ reward_id: 1, tid: 2, uid: 1, gold: 50, note: '优质资源', create_date: 1700000000, username: 'admin', avatar: 1, avatar_auto: 0 }],
    });
    const { env, calls } = envFor([...memberSession(), ...rules]);
    const waited: Promise<unknown>[] = [];
    const res = await app.request('/api/threads/2', MEMBER_COOKIE, env as never, {
      waitUntil: (p: Promise<unknown>) => waited.push(p),
    } as never);
    const body = await json(res);
    expect(body.code).toBe(Code.OK);
    const d = body.data as {
      thread: { tid: number };
      posts: { list: Record<string, unknown>[]; totalPage: number };
      perms: Record<string, boolean>;
      rewards: Array<{ gold: number; username: string; note: string }>;
    };
    expect(d.thread.tid).toBe(2);
    const [first, reply] = d.posts.list as [{ username: string; avatar: number; userip?: number; quoted?: { pid: number; username: string } }, ...unknown[]];
    expect(first.username).toBe('admin');
    expect(first.userip).toBeUndefined(); // 游客无 allowviewip
    const r = reply as { username: string; avatar: number; quoted?: { pid: number; username: string } };
    expect(r.username).toBe('user2');
    expect(r.avatar).toBe(9);
    expect(r.quoted).toEqual({ pid: 1, username: 'admin', messageSnippet: '首贴内容' });
    // 公共缓存副本：版务/回复权限位固定 false，真实值由 /me 合并（#155 拆分）
    expect(d.perms).toEqual({ allowpost: false, allowupdate: false, allowdelete: false, allowmod: false, seeCheck: false });
    /* 0043 管理员金币奖励公开记录：发放人/金额/备注随详情下发，全员可见 */
    expect(d.rewards).toHaveLength(1);
    expect(d.rewards[0]).toMatchObject({ gold: 50, username: 'admin', note: '优质资源' });
    // 原文 message 仅下发给可编辑者（对读者剥离 message）：游客 allowupdate=false → 帖子不带 message
    expect(first).not.toHaveProperty('message');
    expect(r).not.toHaveProperty('message');
    // 详情页 SELECT 仍投影 message（供编辑初值），只是按权限门控输出
    expect(calls.some((c) => /SELECT[\s\S]*\bmessage,\s*message_fmt\b[\s\S]*FROM/.test(c.sql))).toBe(true);
    // 25 = 原 15 + 上一篇/下一篇（UNION ALL 单语句）+ 楼层点赞计数
    //      + 2（forumlist 从 L1 KV 移到 L2：冷读 1 次 SELECT bbs_cache + 回填 1 次 REPLACE）
    //      + 1（0043 金币奖励公开记录 SELECT bbs_thread_reward）
    //      + 3（v20 打赏配置 tip_config 冷读：L2 SELECT bbs_cache + bbs_kv 回源 + L2 回填 REPLACE；L0 命中时为 0）
    //      + 1（v21 悬赏托管行 SELECT bbs_thread_bounty：tid 主键点查；无悬赏 row=null 即返回，不触发配置/答主名查询）
    //      + 4（本用例改用登录态：session 行 / 用户 token_version / 收藏态 / 已赞集合）
    // 换来的收益：forumlist 失效不再消耗 KV 写额度（免费层 1,000/天 → 每次发帖 1 次即打满）
    expect(calls.length).toBeLessThanOrEqual(29);
    await Promise.all(waited); // waitUntil 旁路落库
    expect(calls.some((c) => /UPDATE bbs_thread SET views/.test(c.sql))).toBe(true);
  });

  it('GET /api/threads/2：读路径按批发出（主题+计数 / 楼层 / 聚合），不再是 8 轮串行', async () => {
    const { db } = fakeD1Sql([...memberSession(), ...baseRules()]);
    let batches = 0;
    const wrapped = {
      ...db,
      batch: async (stmts: never) => {
        batches += 1;
        return db.batch(stmts as never);
      },
    };
    const env = { DB: wrapped, CACHE: fakeKv(), FILES: {}, SITE_URL: 'http://localhost' };
    const res = await app.request('/api/threads/2', MEMBER_COOKIE, env as never, {
      waitUntil: () => {},
    } as never);
    expect((await json(res)).code).toBe(Code.OK);
    // 批 ①（主题 + 点赞/收藏）与批 ③（点赞/附件/引用/上下篇/本页作者）固定各 1 次；
    // 批 ④ 只在「引用作者不在本页 / 付费帖查购买记录」时才发（本用例不会触发）。
    expect(batches).toBeGreaterThanOrEqual(2);
    expect(batches).toBeLessThanOrEqual(3);
  });

  it('GET /api/threads/2?page=2 付费帖：公共副本游客口径 purchased=false，不补查首帖/不查购买记录', async () => {
    /* #155 第1期：公共缓存副本只走最严游客口径，付费段判定与购买记录归 /me、/content；
       详情不再补查首帖正文，也不查当前用户购买记录，避免个人态进共享缓存。 */
    const { env, calls } = envFor([
      ...memberSession(),
      { test: /FROM bbs_thread WHERE tid = \?/, first: { ...DETAIL, content_buy: 100, content_buy_type: 1 } },
      {
        test: /FROM bbs_post WHERE tid = \?/,
        rows: [
          {
            pid: 9, tid: 2, uid: 2, isfirst: 0, ok: 1, create_date: 1700000009, userip: 16 << 24,
            images: 0, files: 0, doctype: 0, quotepid: 0, message: '回复', message_fmt: '<p>回复</p>',
          },
        ],
      },
      ...baseRules(),
    ]);
    const res = await app.request('/api/threads/2?page=2', MEMBER_COOKIE, env as never, { waitUntil: () => {} } as never);
    const body = await json(res);
    expect(body.code).toBe(Code.OK);
    expect((body.data as { purchased: boolean }).purchased).toBe(false);
    // 公共副本不补查首帖正文判付费段
    expect(calls.some((c) => /message_fmt FROM bbs_post WHERE tid = \? AND isfirst = 1/.test(c.sql))).toBe(false);
    // 游客不查购买记录（viewer.uid=0），批 ④ 不产生
    expect(calls.some((c) => /FROM bbs_paylist WHERE tid = \? AND uid = \? AND type = 1/.test(c.sql))).toBe(false);
  });

  it('GET /api/threads/2 第 1 页：附件只挂在非首帖楼层（thread.files=1，首帖 0 附件）→ 仍需购买', async () => {
    /* 口径统一后 attachCount 取「首帖附件数」与「bbs_thread.files+images」的较大值。
       只数首帖会认为本页免费（purchased=true，不画支付入口），而附件闸门按 content_buy 照样拒绝——
       这正是与 2026-11 死锁同源的第二种形态，用第 1 页（首帖在 posts 里）把它锁住。 */
    const { env } = envFor([
      ...memberSession(),
      { test: /FROM bbs_thread WHERE tid = \?/, first: { ...DETAIL, content_buy: 100, content_buy_type: 1, files: 1, images: 0 } },
      ...baseRules(),
    ]);
    const res = await app.request('/api/threads/2', MEMBER_COOKIE, env as never, { waitUntil: () => {} } as never);
    const body = await json(res);
    expect(body.code).toBe(Code.OK);
    // 首帖正文没有 [ttPay]、本页也查不到首帖附件，但主题级计数说明有附件 → 必须购买
    expect((body.data as { purchased: boolean }).purchased).toBe(false);
  });

  it('GET /api/threads/2?page=2 收费帖正文无 [ttPay]、首帖带附件：purchased=false（附件购买入口不能消失）', async () => {
    /* 只卖附件、正文写代码的帖子：content_buy>0 且附件下载端点同样按它拦截，
       若 purchased 仍报 true，页面既无支付按钮、附件又被拒 —— 买家永久卡死。 */
    const { env, calls } = envFor([
      ...memberSession(),
      { test: /message_fmt FROM bbs_post/, rows: [{ message_fmt: '<p>"hnws"=>"STHaiNan"</p>' }] },
      {
        test: /FROM bbs_thread WHERE tid = \?/,
        first: { ...DETAIL, content_buy: 100, content_buy_type: 1, files: 1, images: 0 },
      },
      {
        test: /FROM bbs_post WHERE tid = \?/,
        rows: [
          {
            pid: 9, tid: 2, uid: 2, isfirst: 0, ok: 1, create_date: 1700000009, userip: 16 << 24,
            images: 0, files: 0, doctype: 0, quotepid: 0, message: '回复', message_fmt: '<p>回复</p>',
          },
        ],
      },
      ...baseRules(),
    ]);
    const res = await app.request('/api/threads/2?page=2', MEMBER_COOKIE, env as never, { waitUntil: () => {} } as never);
    const body = await json(res);
    expect(body.code).toBe(Code.OK);
    expect((body.data as { purchased: boolean }).purchased).toBe(false);
    expect(calls.some((c) => /FROM bbs_paylist WHERE tid = \? AND uid = \? AND type = 1/.test(c.sql))).toBe(false);
  });

  it('GET /api/threads/2 付费帖：公共副本对管理员也按游客脱敏 purchased=false（组级豁免见 /me）', async () => {
    /* 回归：purchased 曾只看 paylist 或作者，管理员查看他人付费帖被误拦。
       管理员 uid=3（主题作者 uid=1）、paylist 查空，修复后凭 gid=1 直接放行。 */
    const nowSec = Math.floor(Date.now() / 1000);
    const rules: SqlRule[] = [
      { test: /FROM bbs_session WHERE sid/, first: { uid: 3, last_date: nowSec } },
      {
        test: /token_version FROM bbs_user WHERE uid = \?/,
        first: { uid: 3, gid: 1, password: '', salt: '', token_version: 0, avatar: 0, username: 'root', email: '', ok: 1, ban_scope: 0, ban_until: 0, ban_reason: '' },
      },
      { test: /SELECT 1 AS x FROM bbs_post WHERE tid = \? AND uid = \? AND ok = 1 LIMIT 1/, first: null },
      { test: /FROM bbs_paylist WHERE tid = \? AND uid = \? AND type = 1/, first: null },
      /* 登录态额外的访问者位：收藏态 / 已赞集合（游客不查，baseRules 未覆盖）→ 模拟未收藏、未赞 */
      { test: /FROM bbs_favorite WHERE uid = \? AND tid = \?/, first: null },
      { test: /SELECT pid FROM bbs_post_like WHERE uid = \?/, rows: [] },
      { test: /FROM bbs_thread WHERE tid = \?/, first: { ...DETAIL, content_buy: 100, content_buy_type: 1 } },
      {
        test: /FROM bbs_post WHERE tid = \? AND \(ok = 1 OR/,
        rows: [
          { pid: 1, tid: 2, uid: 1, isfirst: 1, ok: 1, create_date: 1700000001, userip: 16 << 24, images: 0, files: 0, doctype: 0, quotepid: 0, message: '原始首贴', message_fmt: '<p>[ttPay]付费内容[/ttPay]</p>' },
          { pid: 2, tid: 2, uid: 2, isfirst: 0, ok: 1, create_date: 1700000002, userip: 16 << 24, images: 0, files: 0, doctype: 0, quotepid: 1, message: '原始回复', message_fmt: '<p>回复内容</p>' },
        ],
      },
      ...baseRules(),
    ];
    const { env } = envFor(rules);
    const res = await app.request('/api/threads/2', { headers: { cookie: 'sid=sessA' } }, env as never, { waitUntil: () => {} } as never);
    const body = await json(res);
    expect(body.code).toBe(Code.OK);
    const detail = body.data as { purchased: boolean; posts: { list: Array<{ messageFmt: string }> } };
    expect(detail.purchased).toBe(false);
    // R1：公共副本即便访问者是管理员，付费段正文也不得泄露
    expect(detail.posts.list[0]!.messageFmt).not.toContain('付费内容');
  });

  it('GET /api/threads/2/hot-posts：管理员 includeFirst=1 可读到完整付费段（gid=1 豁免）', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const rules: SqlRule[] = [
      { test: /FROM bbs_session WHERE sid/, first: { uid: 3, last_date: nowSec } },
      {
        test: /token_version FROM bbs_user WHERE uid = \?/,
        first: { uid: 3, gid: 1, password: '', salt: '', token_version: 0, avatar: 0, username: 'root', email: '', ok: 1, ban_scope: 0, ban_until: 0, ban_reason: '' },
      },
      { test: /SELECT fid,ok,uid,content_buy FROM bbs_thread WHERE tid = \?/, first: { fid: 1, ok: 1, uid: 1, content_buy: 10 } },
      {
        test: /FROM bbs_post p JOIN bbs_post_like/,
        rows: [{ pid: 1, uid: 1, isfirst: 1, doctype: 0, quotepid: 0, images: 0, files: 0, message_fmt: '<p>[ttPay]SECRET-PAID-BODY[/ttPay]</p>', create_date: 1, ok: 1, likes: 1 }],
      },
      { test: /SELECT 1 AS x FROM bbs_paylist/, first: null },
      /* 登录态访问者位：已赞 / 收藏（baseRules 仅覆盖游客）→ 模拟未赞、未收藏 */
      { test: /SELECT pid FROM bbs_post_like WHERE uid = \?/, rows: [] },
      { test: /FROM bbs_favorite WHERE uid = \? AND tid = \?/, first: null },
      ...baseRules(),
    ];
    const { env } = envFor(rules);
    const res = await app.request(
      '/api/threads/2/hot-posts?includeFirst=1&threshold=1',
      { headers: { cookie: 'sid=sessA' } },
      env as never,
    );
    const body = await json(res);
    expect(body.code).toBe(Code.OK);
    const list = (body.data as { list: { messageFmt: string }[] }).list;
    expect(list).toHaveLength(1);
    expect(list[0]!.messageFmt).toContain('SECRET-PAID-BODY');
  });

  it('GET /api/threads/2/hot-posts：未购买的会员 includeFirst=1 也不得读到付费段正文', async () => {
    const rules: SqlRule[] = [
      ...memberSession(),
      /* 登录态访问者位：收藏 / 已赞集合（游客不查，baseRules 未覆盖） */
      { test: /FROM bbs_favorite WHERE uid = \? AND tid = \?/, first: null },
      { test: /SELECT pid FROM bbs_post_like WHERE uid = \?/, rows: [] },
      { test: /SELECT fid,ok,uid,content_buy FROM bbs_thread WHERE tid = \?/, first: { fid: 1, ok: 1, uid: 1, content_buy: 10 } },
      {
        test: /FROM bbs_post p JOIN bbs_post_like/,
        rows: [{ pid: 1, uid: 1, isfirst: 1, doctype: 0, quotepid: 0, images: 0, files: 0, message_fmt: '<p>[ttPay]SECRET-PAID-BODY[/ttPay]</p>', create_date: 1, ok: 1, likes: 1 }],
      },
      { test: /SELECT 1 AS x FROM bbs_paylist/, first: null },
      ...baseRules(),
    ];
    const { env } = envFor(rules);
    const res = await app.request('/api/threads/2/hot-posts?includeFirst=1&threshold=1', MEMBER_COOKIE, env as never);
    const body = await json(res);
    expect(body.code).toBe(Code.OK);
    const list = (body.data as { list: { messageFmt: string }[] }).list;
    expect(list).toHaveLength(1);
    expect(list[0]!.messageFmt).not.toContain('SECRET-PAID-BODY');
    expect(list[0]!.messageFmt).toContain('[ttPay][/ttPay]');
  });

  it('GET /api/threads/9：不存在 → NOT_FOUND 信封', async () => {
    const rules = baseRules();
    const rule = rules.find((x) => /bbs_thread WHERE tid/.test(x.test.source));
    if (rule) rule.first = null;
    const { env } = envFor([...memberSession(), ...rules]);
    const res = await app.request('/api/threads/9', MEMBER_COOKIE, env as never);
    expect((await json(res)).code).toBe(Code.NOT_FOUND);
  });

  it('accesson 私密版块：游客首页过滤 + 版块页语义（游客 NOT_LOGIN / 会员 NO_PERMISSION）', async () => {
    const rules = baseRules({
      forum: [{ ...FORUM_OPEN, accesson: 1 }],
      access: [{ fid: 1, gid: 1, allowread: 1, allowthread: 1, allowpost: 1, allowattach: 1, allowdown: 1 }],
    });
    const { env } = envFor(rules);
    const list = await json(await app.request('/api/threads', {}, env as never));
    expect((list.data as { list: unknown[] }).list).toHaveLength(0);
    /* 游客一律先被内容闸拦（连版块都进不去），比「无权限」更早生效 */
    const guest = await json(await app.request('/api/forums/1/threads', {}, env as never));
    expect(guest.code).toBe(Code.NOT_LOGIN);
    /* 登录但不在私密版块白名单：仍是组权限拒绝 */
    const { env: env2 } = envFor([...memberSession(), ...rules]);
    const member = await json(await app.request('/api/forums/1/threads', MEMBER_COOKIE, env2 as never));
    expect(member.code).toBe(Code.NO_PERMISSION);
  });

  it('GET /api/bootstrap：版块树 + 游客 me=null', async () => {
    const { env } = envFor(baseRules());
    const body = await json(await app.request('/api/bootstrap', {}, env as never));
    expect(body.code).toBe(Code.OK);
    const d = body.data as { forumlist: { fid: number; name: string }[]; me: unknown; setting: { sitename: string; mailOn?: boolean } };
    expect(d.forumlist[0]!.name).toBe('默认版块');
    expect(d.me).toBeNull();
    expect(d.setting.sitename).toBe('FreeIDX');
    // 未配置 SMTP 池 ⇒ mailOn=false：前端据此隐藏验证码框（后端此时按「验证关闭」降级）
    expect(d.setting.mailOn).toBe(false);
  });

  it('GET /api/bootstrap：不再下发版块简介多语言（briefI18n 迁到 /api/forums/briefs）', async () => {
    const rules = baseRules({
      forum: [{ ...FORUM_OPEN, brief_i18n: '{"zh-cn":"中文简介","zh-tw":"繁體簡介"}' }],
    });
    const { env } = envFor(rules);
    const body = await json(await app.request('/api/bootstrap', {}, env as never));
    expect(body.code).toBe(Code.OK);
    const d = body.data as { forumlist: Record<string, unknown>[] };
    // 单值 brief 仍下发（前端兜底），多语言映射整份移除（占整包 gzip 66%）
    expect(d.forumlist[0]!.brief).toBe('介绍');
    expect('briefI18n' in d.forumlist[0]!).toBe(false);
  });

  it('GET /api/forums/briefs：只返回可见且配了多语言简介的版块', async () => {
    const rules = baseRules({
      forum: [
        { ...FORUM_OPEN, brief_i18n: '{"zh-cn":"中文简介","zh-tw":"繁體簡介"}' },
        { ...FORUM_OPEN, fid: 2, name: '无多语言', brief_i18n: '' },
        { ...FORUM_OPEN, fid: 3, name: '私密版块', accesson: 1, brief_i18n: '{"zh-cn":"私密简介"}' },
      ],
    });
    const { env } = envFor(rules);
    const body = await json(await app.request('/api/forums/briefs', {}, env as never));
    expect(body.code).toBe(Code.OK);
    const d = body.data as { list: { fid: number; briefI18n: Record<string, string> }[] };
    expect(d.list).toEqual([{ fid: 1, briefI18n: { 'zh-cn': '中文简介', 'zh-tw': '繁體簡介' } }]);
  });

  it('GET /api/bootstrap：顺带下发首页公告与在线人数（省掉两个独立请求）', async () => {
    const { env } = envFor(baseRules());
    const body = await json(await app.request('/api/bootstrap', {}, env as never));
    const d = body.data as {
      announcements: { aid: number; message: string; createDate: number }[];
      online: number;
    };
    /* 公告入库时被转义的实体必须在只读出口还原，否则首页条会显示 &amp; 字面量
       （与 GET /api/announcements 共用 core/fmt.ts 的 unescapeHtmlEntities） */
    expect(d.announcements[0]).toEqual({ aid: 3, message: '系统公告 & 提示', createDate: 1700000003 });
    expect(d.online).toBe(7);
  });

  it('GET /api/bootstrap：版块按后台 rank 升序下发，rank 相同按 fid 升序', async () => {
    const rules = baseRules({
      forum: [
        { ...FORUM_OPEN, fid: 7, name: '社区问答', rank: 7 },
        { ...FORUM_OPEN, fid: 1, name: '智能工具', rank: 1 },
        { ...FORUM_OPEN, fid: 4, name: '游戏软件', rank: 4 },
        { ...FORUM_OPEN, fid: 2, name: '开发套餐', rank: 1 },
      ],
    });
    const { env, calls } = envFor(rules);
    const body = await json(await app.request('/api/bootstrap', {}, env as never));
    expect(body.code).toBe(Code.OK);
    const d = body.data as { forumlist: { fid: number; name: string }[] };
    expect(d.forumlist.map((f) => f.name)).toEqual(['智能工具', '开发套餐', '游戏软件', '社区问答']);
    expect(calls.some((c) => /FROM bbs_forum ORDER BY rank ASC, fid ASC/.test(c.sql))).toBe(true);
  });

  /* ===== 0039「看得到、进不去」：show_locked ===== */
  it('GET /api/bootstrap：show_locked=1 的无权限版块只下发入口，元数据清空并标 locked=1', async () => {
    const rules = baseRules({
      forum: [
        { ...FORUM_OPEN, fid: 1 },
        {
          ...FORUM_OPEN, fid: 7, name: 'VIP资源获取', rank: 7, accesson: 1,
          brief: '付费资源', threads: 99, todayposts: 5, announcement: '仅会员', show_locked: 1,
        },
      ],
    });
    const { env } = envFor(rules);
    const body = await json(await app.request('/api/bootstrap', {}, env as never));
    expect(body.code).toBe(Code.OK);
    const d = body.data as {
      forumlist: { fid: number; locked: number; brief: string; threads: number; announcement: string }[];
    };
    const vip = d.forumlist.find((f) => f.fid === 7);
    // 入口在：让游客/普通用户看得见这个版块的存在
    expect(vip).toBeTruthy();
    expect(vip!.locked).toBe(1);
    // 但元数据不泄露：简介 / 主题数 / 公告一律空
    expect(vip!.brief).toBe('');
    expect(vip!.threads).toBe(0);
    expect(vip!.announcement).toBe('');
    // 有权限的版块照旧 locked=0
    expect(d.forumlist.find((f) => f.fid === 1)!.locked).toBe(0);
  });

  it('GET /api/bootstrap：show_locked=0（默认）的无权限版块仍然完全不出现', async () => {
    const rules = baseRules({
      forum: [
        { ...FORUM_OPEN, fid: 1 },
        { ...FORUM_OPEN, fid: 7, name: 'VIP资源获取', rank: 7, accesson: 1 },
      ],
    });
    const { env } = envFor(rules);
    const body = await json(await app.request('/api/bootstrap', {}, env as never));
    expect(body.code).toBe(Code.OK);
    const d = body.data as { forumlist: { fid: number }[] };
    expect(d.forumlist.map((f) => f.fid)).toEqual([1]);
  });

  it('GET /api/bootstrap：show_locked=1 但本来就有权限 → 当正常版块下发（locked=0，元数据完整）', async () => {
    const rules = baseRules({
      forum: [{ ...FORUM_OPEN, fid: 3, name: '开放版块', show_locked: 1, brief: '有权限', threads: 8 }],
      access: [],
    });
    const { env } = envFor(rules);
    const body = await json(await app.request('/api/bootstrap', {}, env as never));
    const d = body.data as { forumlist: { fid: number; locked: number; brief: string }[] };
    expect(d.forumlist[0]!.locked).toBe(0);
    expect(d.forumlist[0]!.brief).toBe('有权限');
  });

  it('GET /api/bootstrap：版块绑定语言下发，且 locale 形式归一化为内容语言（0024）', async () => {
    const rules = baseRules({ forum: [{ ...FORUM_OPEN, lang: 'zh-cn' }] });
    const { env } = envFor(rules);
    const body = await json(await app.request('/api/bootstrap', {}, env as never));
    expect(body.code).toBe(Code.OK);
    const d = body.data as { forumlist: { fid: number; lang?: string }[] };
    expect(d.forumlist[0]!.lang).toBe('zh');
  });

  it('GET /api/bootstrap：子版块留空继承父版块，哨兵 none 解除继承，顶级哨兵归一回空串（0024）', async () => {
    const rules = baseRules({
      forum: [
        { ...FORUM_OPEN, lang: 'zh' },
        { ...FORUM_OPEN, fid: 2, name: '继承父版块', parent_fid: 1, lang: '' },
        { ...FORUM_OPEN, fid: 3, name: '解除继承', parent_fid: 1, lang: 'none' },
        { ...FORUM_OPEN, fid: 4, name: '顶级显式不限制', lang: 'none' },
      ],
    });
    const { env } = envFor(rules);
    const body = await json(await app.request('/api/bootstrap', {}, env as never));
    expect(body.code).toBe(Code.OK);
    const d = body.data as { forumlist: { fid: number; lang?: string }[] };
    const langOf = (fid: number) => d.forumlist.find((f) => f.fid === fid)?.lang;
    expect(langOf(1)).toBe('zh');
    expect(langOf(2)).toBe('zh'); // 留空 → 继承
    expect(langOf(3)).toBe(''); // 哨兵 → 解除继承
    expect(langOf(4)).toBe(''); // 顶级哨兵归一为空串（不外泄 'none'）
  });

  it('GET /api/users/1 + /threads：公开列零敏感字段、我的主题走权限过滤', async () => {
    const { env } = envFor(baseRules());
    const body = await json(await app.request('/api/users/1', {}, env as never));
    expect(body.code).toBe(Code.OK);
    const d = body.data as Record<string, unknown>;
    expect(d.username).toBe('admin');
    expect(d.email).toBeUndefined();
    expect(d.password).toBeUndefined();
    const mine = await json(await app.request('/api/users/1/threads', {}, env as never));
    expect(mine.code).toBe(Code.OK);
    expect((mine.data as { list: unknown[] }).list.length).toBeGreaterThanOrEqual(0);
  });

  describe('GET /api/threads/:tid/me（#155 身份态拆分）', () => {
    it('游客：偏好位默认 false、免费帖 purchased=true、个人集合为空，不查个人行', async () => {
      const rules = baseRules();
      const { env, calls } = envFor(rules);
      const body = await json(await app.request('/api/threads/2/me', {}, env as never));
      expect(body.code).toBe(Code.OK);
      const me = body.data as Record<string, unknown>;
      expect(me.liked).toBe(false);
      expect(me.favorited).toBe(false);
      expect(me.purchased).toBe(true); // 免费帖无需购买
      expect(me.hiddenVisible).toBe(false);
      expect(me.replied).toBe(false);
      expect(me.isAuthor).toBe(false);
      expect(me.likedPids).toEqual([]);
      expect(me.canEditPids).toEqual([]);
      expect(me.canDeletePids).toEqual([]);
      // 游客不产生任何个人态查询
      expect(calls.some((c) => /bbs_like WHERE uid/.test(c.sql))).toBe(false);
      expect(calls.some((c) => /bbs_favorite WHERE uid/.test(c.sql))).toBe(false);
      expect(calls.some((c) => /bbs_paylist WHERE uid/.test(c.sql))).toBe(false);
    });

    it('登录普通用户未购付费帖：purchased/hiddenVisible=false，付费墙与回复可见均未解锁', async () => {
      const nowSec = Math.floor(Date.now() / 1000);
      const rules: SqlRule[] = [
        { test: /FROM bbs_session WHERE sid/, first: { uid: 2, last_date: nowSec } },
        {
          test: /token_version FROM bbs_user WHERE uid = \?/,
          first: { uid: 2, gid: 0, password: '', salt: '', token_version: 0, avatar: 0, username: 'user2', email: '', ok: 1, ban_scope: 0, ban_until: 0, ban_reason: '' },
        },
        { test: /SELECT 1 AS x FROM bbs_like WHERE uid = \? AND tid = \?/, first: null },
        { test: /SELECT 1 AS x FROM bbs_favorite WHERE uid = \? AND tid = \?/, first: null },
        { test: /SELECT 1 AS x FROM bbs_post WHERE tid = \? AND uid = \? AND ok = 1 LIMIT 1/, first: null },
        { test: /FROM bbs_paylist WHERE tid = \? AND uid = \? AND type = 1/, first: null },
        { test: /SELECT pid FROM bbs_post_like WHERE uid = \?/, rows: [] },
        { test: /FROM bbs_thread WHERE tid = \?/, first: { ...DETAIL, content_buy: 100, content_buy_type: 1 } },
        {
          test: /FROM bbs_post WHERE tid = \?/,
          rows: [
            { pid: 1, tid: 2, uid: 1, isfirst: 1, ok: 1, create_date: 1700000001, userip: 16 << 24, images: 0, files: 0, doctype: 0, quotepid: 0, message: '原始首贴', message_fmt: '<p>[ttPay]付费内容[/ttPay]</p>' },
            { pid: 2, tid: 2, uid: 2, isfirst: 0, ok: 1, create_date: 1700000002, userip: 16 << 24, images: 0, files: 0, doctype: 0, quotepid: 1, message: '原始回复', message_fmt: '<p>回复内容</p>' },
          ],
        },
        ...baseRules(),
      ];
      const { env } = envFor(rules);
      const body = await json(await app.request('/api/threads/2/me', { headers: { cookie: 'sid=sessA' } }, env as never));
      expect(body.code).toBe(Code.OK);
      const me = body.data as Record<string, unknown>;
      expect(me.purchased).toBe(false);
      expect(me.hiddenVisible).toBe(false);
      expect(me.replied).toBe(false);
      expect(me.isAuthor).toBe(false);
      expect(me.liked).toBe(false);
      expect(me.favorited).toBe(false);
    });

    it('管理员(gid=1)查看他人付费帖：凭组级豁免 purchased=true', async () => {
      const nowSec = Math.floor(Date.now() / 1000);
      const rules: SqlRule[] = [
        { test: /FROM bbs_session WHERE sid/, first: { uid: 3, last_date: nowSec } },
        {
          test: /token_version FROM bbs_user WHERE uid = \?/,
          first: { uid: 3, gid: 1, password: '', salt: '', token_version: 0, avatar: 0, username: 'root', email: '', ok: 1, ban_scope: 0, ban_until: 0, ban_reason: '' },
        },
        { test: /SELECT 1 AS x FROM bbs_like WHERE uid = \? AND tid = \?/, first: null },
        { test: /SELECT 1 AS x FROM bbs_favorite WHERE uid = \? AND tid = \?/, first: null },
        { test: /SELECT 1 AS x FROM bbs_post WHERE tid = \? AND uid = \? AND ok = 1 LIMIT 1/, first: null },
        { test: /FROM bbs_paylist WHERE tid = \? AND uid = \? AND type = 1/, first: null },
        { test: /SELECT pid FROM bbs_post_like WHERE uid = \?/, rows: [] },
        { test: /FROM bbs_thread WHERE tid = \?/, first: { ...DETAIL, content_buy: 100, content_buy_type: 1 } },
        {
          test: /FROM bbs_post WHERE tid = \?/,
          rows: [
            { pid: 1, tid: 2, uid: 1, isfirst: 1, ok: 1, create_date: 1700000001, userip: 16 << 24, images: 0, files: 0, doctype: 0, quotepid: 0, message: '原始首贴', message_fmt: '<p>[ttPay]付费内容[/ttPay]</p>' },
            { pid: 2, tid: 2, uid: 2, isfirst: 0, ok: 1, create_date: 1700000002, userip: 16 << 24, images: 0, files: 0, doctype: 0, quotepid: 1, message: '原始回复', message_fmt: '<p>回复内容</p>' },
          ],
        },
        ...baseRules(),
      ];
      const { env } = envFor(rules);
      const body = await json(await app.request('/api/threads/2/me', { headers: { cookie: 'sid=sessA' } }, env as never));
      expect(body.code).toBe(Code.OK);
      expect((body.data as { purchased: boolean }).purchased).toBe(true);
    });
  });

  describe('GET /api/threads/:tid/content（#155 正文二次拉取）', () => {
    it('会员访问免费帖：返回本页完整正文，未脱敏', async () => {
      const { env } = envFor([...memberSession(), ...baseRules()]);
      const body = await json(await app.request('/api/threads/2/content', MEMBER_COOKIE, env as never));
      expect(body.code).toBe(Code.OK);
      const data = body.data as ThreadContentData;
      expect(data.list).toHaveLength(2);
      expect(data.list[0]!.messageFmt).toBe('<p>首贴内容</p>');
      expect(data.list[1]!.messageFmt).toBe('<p>回复内容</p>');
      // 游客不可编辑：不下发原文 message（编辑回显仅对可编辑者）
      expect(data.list[0]!.message).toBeUndefined();
    });

    it('游客访问付费帖：未登录直接拒绝，不下发正文', async () => {
      const rules: SqlRule[] = [
        { test: /FROM bbs_thread WHERE tid = \?/, first: { ...DETAIL, content_buy: 100, content_buy_type: 1 } },
        {
          test: /FROM bbs_post WHERE tid = \?/,
          rows: [
            { pid: 1, tid: 2, uid: 1, isfirst: 1, ok: 1, create_date: 1700000001, userip: 16 << 24, images: 0, files: 0, doctype: 0, quotepid: 0, message: '原始首贴', message_fmt: '<p>[ttPay]付费内容[/ttPay]</p>' },
          ],
        },
        ...baseRules(),
      ];
      const { env } = envFor(rules);
      const body = await json(await app.request('/api/threads/2/content', {}, env as never));
      expect(body.code).toBe(Code.NOT_LOGIN);
      expect(body.data).toBeUndefined();
    });

    it('登录普通用户未购付费帖：403 拒绝，正文不泄露', async () => {
      const nowSec = Math.floor(Date.now() / 1000);
      const rules: SqlRule[] = [
        { test: /FROM bbs_session WHERE sid/, first: { uid: 2, last_date: nowSec } },
        {
          test: /token_version FROM bbs_user WHERE uid = \?/,
          first: { uid: 2, gid: 0, password: '', salt: '', token_version: 0, avatar: 0, username: 'user2', email: '', ok: 1, ban_scope: 0, ban_until: 0, ban_reason: '' },
        },
        { test: /FROM bbs_paylist WHERE tid = \? AND uid = \? AND type = 1/, first: null },
        { test: /FROM bbs_thread WHERE tid = \?/, first: { ...DETAIL, content_buy: 100, content_buy_type: 1 } },
        {
          test: /FROM bbs_post WHERE tid = \?/,
          rows: [
            { pid: 1, tid: 2, uid: 1, isfirst: 1, ok: 1, create_date: 1700000001, userip: 16 << 24, images: 0, files: 0, doctype: 0, quotepid: 0, message: '原始首贴', message_fmt: '<p>[ttPay]付费内容[/ttPay]</p>' },
          ],
        },
        ...baseRules(),
      ];
      const { env } = envFor(rules);
      const body = await json(await app.request('/api/threads/2/content', { headers: { cookie: 'sid=sessA' } }, env as never));
      expect(body.code).toBe(Code.NO_PERMISSION);
      expect(body.data).toBeUndefined();
    });

    it('管理员(gid=1)访问付费帖：凭豁免返回完整付费段', async () => {
      const nowSec = Math.floor(Date.now() / 1000);
      const rules: SqlRule[] = [
        { test: /FROM bbs_session WHERE sid/, first: { uid: 3, last_date: nowSec } },
        {
          test: /token_version FROM bbs_user WHERE uid = \?/,
          first: { uid: 3, gid: 1, password: '', salt: '', token_version: 0, avatar: 0, username: 'root', email: '', ok: 1, ban_scope: 0, ban_until: 0, ban_reason: '' },
        },
        { test: /FROM bbs_thread WHERE tid = \?/, first: { ...DETAIL, content_buy: 100, content_buy_type: 1 } },
        {
          test: /FROM bbs_post WHERE tid = \?/,
          rows: [
            { pid: 1, tid: 2, uid: 1, isfirst: 1, ok: 1, create_date: 1700000001, userip: 16 << 24, images: 0, files: 0, doctype: 0, quotepid: 0, message: '原始首贴', message_fmt: '<p>[ttPay]付费内容[/ttPay]</p>' },
          ],
        },
        ...baseRules(),
      ];
      const { env } = envFor(rules);
      const body = await json(await app.request('/api/threads/2/content', { headers: { cookie: 'sid=sessA' } }, env as never));
      expect(body.code).toBe(Code.OK);
      const data = body.data as ThreadContentData;
      expect(data.list[0]!.messageFmt).toBe('<p>[ttPay]付费内容[/ttPay]</p>');
      // 管理员豁免且可编辑：回传原文 message 供编辑回显
      expect(data.list[0]!.message).toBe('原始首贴');
    });

    it('作者访问：回复可见附件随正文二次回传（含 replyHide 件）', async () => {
      const nowSec = Math.floor(Date.now() / 1000);
      const rules: SqlRule[] = [
        { test: /FROM bbs_session WHERE sid/, first: { uid: 1, last_date: nowSec } },
        {
          test: /token_version FROM bbs_user WHERE uid = \?/,
          first: { uid: 1, gid: 1, password: '', salt: '', token_version: 0, avatar: 0, username: 'admin', email: '', ok: 1, ban_scope: 0, ban_until: 0, ban_reason: '' },
        },
        {
          test: /bbs_attach/,
          rows: [
            { aid: 9, pid: 1, uid: 1, orgfilename: 'secret.zip', filesize: 123, isimage: 0, width: 0, height: 0, downloads: 0, create_date: 1700000001, reply_hide: 1 },
          ],
        },
        ...baseRules(),
      ];
      const { env } = envFor(rules);
      const body = await json(await app.request('/api/threads/2/content', { headers: { cookie: 'sid=sessA' } }, env as never));
      expect(body.code).toBe(Code.OK);
      const data = body.data as ThreadContentData;
      expect(data.list[0]!.attaches).toHaveLength(1);
      expect(data.list[0]!.attaches![0]!.orgfilename).toBe('secret.zip');
      expect(data.list[0]!.attaches![0]!.replyHide).toBe(true);
    });
  });
});
