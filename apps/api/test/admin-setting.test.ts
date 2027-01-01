import { describe, it, expect, beforeEach } from 'vitest';
import { app } from '../src/index';
import { Code } from '@freeidx/shared';
import { fakeD1Sql, fakeKv, fakeR2, type SqlRule } from './helpers/fake-d1';
import { l0Clear } from '../src/core/cache';
import { issueAdminToken } from '../src/core/auth/admin';

const SECRET = 'admin-secret';
const STORED = JSON.stringify({ sitename: 'FreeIDX', runlevel: 5, user_create_on: 0, upload_max_size: 1048576, lang: 'zh-cn', custom_ext_keep: 'yes' });

function rules(): SqlRule[] {
  return [
    { test: /SELECT v FROM bbs_kv WHERE k = \?/, first: { v: STORED } },
    { test: /REPLACE INTO bbs_kv/, rows: [] },
    { test: /SELECT v FROM bbs_cache/, first: null },
    { test: /REPLACE INTO bbs_cache/, rows: [] },
    { test: /DELETE FROM bbs_cache/, rows: [] },
    { test: /SELECT gid,token_version FROM bbs_user WHERE uid = \?/, first: () => ({ gid: 1, token_version: 0 }) },
  ];
}
interface Env { JWT_SECRET: string; SITE_URL: string; DB: unknown; CACHE: unknown; FILES: unknown }
function makeEnv(rs: SqlRule[]): { env: Env; calls: { sql: string; params: readonly unknown[] }[] } {
  const { db, calls } = fakeD1Sql(rs);
  return { env: { JWT_SECRET: SECRET, SITE_URL: 'http://localhost', DB: db, CACHE: fakeKv(), FILES: {} }, calls };
}
async function token(): Promise<string> {
  return issueAdminToken(SECRET, 1, 0);
}
async function jsonOf(res: Response) {
  return (await res.json()) as { code: number; message: string } & Record<string, unknown>;
}

beforeEach(() => l0Clear());

describe('站点设置后台（T3-4 DoD）', () => {
  it('无 admin_at → 守卫 403', async () => {
    const { env } = makeEnv(rules());
    const res = await app.request('/api/admin/setting', { headers: {} }, env as never);
    expect(res.status).toBe(403);
  });

  it('GET：返回存储态（snake 键原样回显）', async () => {
    const { env } = makeEnv(rules());
    const res = await app.request('/api/admin/setting', { headers: { cookie: `admin_at=${await token()}` } }, env as never);
    const body = await jsonOf(res);
    expect(body.code).toBe(Code.OK);
    expect((body.data as Record<string, unknown>).sitename).toBe('FreeIDX');
    expect((body.data as Record<string, unknown>).custom_ext_keep).toBe('yes');
  });

  it('PUT：白名单合并写回 kv + 失效 setting 缓存', async () => {
    const { env, calls } = makeEnv(rules());
    const res = await app.request(
      '/api/admin/setting',
      { method: 'PUT', headers: { cookie: `admin_at=${await token()}; csrf=t`, 'content-type': 'application/json', 'x-csrf-token': 't' }, body: JSON.stringify({ sitename: '新站名', runlevel: 3, user_create_on: true }) },
      env as never,
    );
    const body = await jsonOf(res);
    expect(body.code).toBe(Code.OK);
    const rep = calls.find((c) => /REPLACE INTO bbs_kv/.test(c.sql));
    expect(rep).toBeTruthy();
    const written = JSON.parse(String(rep?.params[1])) as Record<string, unknown>;
    expect(written.sitename).toBe('新站名');
    expect(written.runlevel).toBe(3);
    expect(written.user_create_on).toBe(1); // bool → 0/1
    expect(written.custom_ext_keep).toBe('yes'); // 非白名单键保留
  });

  it('PUT 邮件模板：四键进白名单落 kv；正文超 20000 字直接拒', async () => {
    const { env, calls } = makeEnv(rules());
    const ok = await app.request(
      '/api/admin/setting',
      {
        method: 'PUT',
        headers: { cookie: `admin_at=${await token()}; csrf=t`, 'content-type': 'application/json', 'x-csrf-token': 't' },
        body: JSON.stringify({
          mail_tpl_create_subject: '【{{site}}】入站验证',
          mail_tpl_create_body: '<p>{{code_block}}</p>',
          mail_tpl_reset_body: '',
        }),
      },
      env as never,
    );
    expect((await jsonOf(ok)).code).toBe(Code.OK);
    const written = JSON.parse(String(calls.find((c) => /REPLACE INTO bbs_kv/.test(c.sql))?.params[1])) as Record<string, unknown>;
    expect(written.mail_tpl_create_subject).toBe('【{{site}}】入站验证');
    expect(written.mail_tpl_create_body).toBe('<p>{{code_block}}</p>');
    expect(written.mail_tpl_reset_body).toBe(''); // 留空存空串 = 用内置默认

    const tooLong = await app.request(
      '/api/admin/setting',
      {
        method: 'PUT',
        headers: { cookie: `admin_at=${await token()}; csrf=t`, 'content-type': 'application/json', 'x-csrf-token': 't' },
        body: JSON.stringify({ mail_tpl_create_body: 'x'.repeat(20_001) }),
      },
      env as never,
    );
    expect((await jsonOf(tooLong)).code).toBe(Code.VALIDATION_ERROR);
  });

  it('PUT nav：归一化为 JSON 字符串，labels/icon/iconUrl 原样保留（否则后台保存后多语言名与图标消失）', async () => {
    const { env, calls } = makeEnv(rules());
    const res = await app.request(
      '/api/admin/setting',
      {
        method: 'PUT',
        headers: { cookie: `admin_at=${await token()}; csrf=t`, 'content-type': 'application/json', 'x-csrf-token': 't' },
        body: JSON.stringify({
          nav: JSON.stringify([
            { label: '测试', labels: { 'zh-cn': '测试', 'zh-tw': '測試', 'xx-xx': 'nope' }, icon: 'home', iconUrl: '/files/site/nav/a1b2c3.png', url: '/forum/1', sort: 0, on: 1 },
            { label: '停用项', url: '/new', sort: 1, on: 0, iconUrl: 'https://cdn.example.com/x.png' }, // 外链图标 → 丢弃
            { label: '', url: '/drop' }, // 缺名称 → 丢弃
            { label: '缺链接', url: '' }, // 缺链接 → 丢弃
          ]),
        }),
      },
      env as never,
    );
    expect((await jsonOf(res)).code).toBe(Code.OK);
    const written = JSON.parse(String(calls.find((c) => /REPLACE INTO bbs_kv/.test(c.sql))?.params[1])) as Record<string, unknown>;
    const nav = JSON.parse(String(written.nav)) as Record<string, unknown>[];
    expect(nav).toHaveLength(2);
    expect(nav[0]).toMatchObject({ label: '测试', icon: 'home', iconUrl: '/files/site/nav/a1b2c3.png', url: '/forum/1', sort: 0, on: 1 });
    expect(nav[0]!.labels).toEqual({ 'zh-cn': '测试', 'zh-tw': '測試' }); // 不支持语言被剔除
    expect(nav[1]).toMatchObject({ label: '停用项', url: '/new', on: 0 }); // 停用项保留，不加默认 icon/labels
    expect(nav[1]!.icon).toBeUndefined();
    expect(nav[1]!.labels).toBeUndefined();
    expect(nav[1]!.iconUrl).toBeUndefined(); // 只收本站上传目录的直链
  });

  it('PUT nav-icon：上传的图片只落 R2 site/nav/ 并回直链，不写 setting', async () => {
    const { db, calls } = fakeD1Sql(rules());
    const r2 = fakeR2();
    const env = { JWT_SECRET: SECRET, SITE_URL: 'http://localhost', DB: db, CACHE: fakeKv(), FILES: r2 };
    const res = await app.request(
      '/api/admin/setting/nav-icon',
      {
        method: 'PUT',
        headers: { cookie: `admin_at=${await token()}; csrf=t`, 'content-type': 'application/json', 'x-csrf-token': 't' },
        body: JSON.stringify({ data: 'data:image/png;base64,iVBORw0KGgo=' }),
      },
      env as never,
    );
    const body = await jsonOf(res);
    expect(body.code).toBe(Code.OK);
    const url = String((body.data as Record<string, unknown>).icon_url);
    expect(url).toMatch(/^\/files\/site\/nav\/[a-f0-9]+\.png$/);
    expect(r2.store.has(url.replace('/files/', ''))).toBe(true);
    // 图标直链由「导航栏设置」随 nav 保存，上传接口本身不碰 setting
    expect(calls.some((c) => /REPLACE INTO bbs_kv/.test(c.sql))).toBe(false);
  });

  it('PUT nav-icon：非图片 data URL → VALIDATION_ERROR', async () => {
    const { db } = fakeD1Sql(rules());
    const env = { JWT_SECRET: SECRET, SITE_URL: 'http://localhost', DB: db, CACHE: fakeKv(), FILES: fakeR2() };
    const res = await app.request(
      '/api/admin/setting/nav-icon',
      {
        method: 'PUT',
        headers: { cookie: `admin_at=${await token()}; csrf=t`, 'content-type': 'application/json', 'x-csrf-token': 't' },
        body: JSON.stringify({ data: 'https://example.com/icon.png' }),
      },
      env as never,
    );
    expect((await jsonOf(res)).code).toBe(Code.VALIDATION_ERROR);
  });

  it('PUT：runlevel 越界 → VALIDATION_ERROR', async () => {
    const { env, calls } = makeEnv(rules());
    const res = await app.request(
      '/api/admin/setting',
      { method: 'PUT', headers: { cookie: `admin_at=${await token()}; csrf=t`, 'content-type': 'application/json', 'x-csrf-token': 't' }, body: JSON.stringify({ runlevel: 7 }) },
      env as never,
    );
    expect((await jsonOf(res)).code).toBe(Code.VALIDATION_ERROR);
    expect(calls.some((c) => /REPLACE INTO bbs_kv/.test(c.sql))).toBe(false);
  });

  it('PUT：upload_max_size 负数 → VALIDATION_ERROR', async () => {
    const { env } = makeEnv(rules());
    const res = await app.request(
      '/api/admin/setting',
      { method: 'PUT', headers: { cookie: `admin_at=${await token()}; csrf=t`, 'content-type': 'application/json', 'x-csrf-token': 't' }, body: JSON.stringify({ upload_max_size: -5 }) },
      env as never,
    );
    expect((await jsonOf(res)).code).toBe(Code.VALIDATION_ERROR);
  });

  /* favicon 多尺寸（性能项）：上传端已在浏览器里裁正方形并压成 32/180/192 三档 PNG，
     服务端只落固定 key；标签页图标不再引用原图（线上曾出现 830KB favicon，占首访流量 60%）。 */
  it('PUT favicon（多尺寸）：落三档 PNG，favicon_url 指向 32 档且带同一版本号', async () => {
    const { db, calls } = fakeD1Sql(rules());
    const r2 = fakeR2();
    const env = { JWT_SECRET: SECRET, SITE_URL: 'http://localhost', DB: db, CACHE: fakeKv(), FILES: r2 };
    const png = (tag: string) => `data:image/png;base64,${Buffer.from(tag).toString('base64')}`;
    const res = await app.request(
      '/api/admin/setting/favicon',
      {
        method: 'PUT',
        headers: { cookie: `admin_at=${await token()}; csrf=t`, 'content-type': 'application/json', 'x-csrf-token': 't' },
        body: JSON.stringify({ data: png('32'), variants: { '180': png('180'), '192': png('192') } }),
      },
      env as never,
    );
    expect((await jsonOf(res)).code).toBe(Code.OK);
    expect([...r2.store.keys()].sort()).toEqual([
      'site/favicon-180.png',
      'site/favicon-192.png',
      'site/favicon-32.png',
    ]);
    const written = JSON.parse(String(calls.find((c) => /REPLACE INTO bbs_kv/.test(c.sql))?.params[1])) as Record<string, unknown>;
    expect(written.favicon_url).toMatch(/^\/files\/site\/favicon-32\.png\?v=\d+$/);
  });

  it('PUT favicon（老载荷，单文件）：保持 site/favicon.{ext}，行为与改动前一致', async () => {
    const { db } = fakeD1Sql(rules());
    const r2 = fakeR2();
    const env = { JWT_SECRET: SECRET, SITE_URL: 'http://localhost', DB: db, CACHE: fakeKv(), FILES: r2 };
    const res = await app.request(
      '/api/admin/setting/favicon',
      {
        method: 'PUT',
        headers: { cookie: `admin_at=${await token()}; csrf=t`, 'content-type': 'application/json', 'x-csrf-token': 't' },
        body: JSON.stringify({ data: 'data:image/png;base64,iVBORw0KGgo=' }),
      },
      env as never,
    );
    expect((await jsonOf(res)).code).toBe(Code.OK);
    expect([...r2.store.keys()]).toEqual(['site/favicon.png']);
  });

  it('PUT 积分经验小数：credit_reply=0.2 归一化为一位小数落库', async () => {
    const { env, calls } = makeEnv(rules());
    const res = await app.request(
      '/api/admin/setting',
      { method: 'PUT', headers: { cookie: `admin_at=${await token()}; csrf=t`, 'content-type': 'application/json', 'x-csrf-token': 't' }, body: JSON.stringify({ credit_reply: 0.2 }) },
      env as never,
    );
    expect((await jsonOf(res)).code).toBe(Code.OK);
    const written = JSON.parse(String(calls.find((c) => /REPLACE INTO bbs_kv/.test(c.sql))?.params[1])) as Record<string, unknown>;
    expect(written.credit_reply).toBe(0.2);
  });

  it('PUT 回帖防刷三键：每日上限/同帖开关/最小字数按 INT/BOOL 归一化', async () => {
    const { env, calls } = makeEnv(rules());
    const res = await app.request(
      '/api/admin/setting',
      { method: 'PUT', headers: { cookie: `admin_at=${await token()}; csrf=t`, 'content-type': 'application/json', 'x-csrf-token': 't' }, body: JSON.stringify({ reply_daily_limit: 3, reply_first_per_thread: 1, reply_min_chars: 5 }) },
      env as never,
    );
    expect((await jsonOf(res)).code).toBe(Code.OK);
    const written = JSON.parse(String(calls.find((c) => /REPLACE INTO bbs_kv/.test(c.sql))?.params[1])) as Record<string, unknown>;
    expect(written.reply_daily_limit).toBe(3);
    expect(written.reply_first_per_thread).toBe(1);
    expect(written.reply_min_chars).toBe(5);
  });

  it('PUT 回帖防刷：每日上限负数 → VALIDATION_ERROR 且不写库', async () => {
    const { env, calls } = makeEnv(rules());
    const res = await app.request(
      '/api/admin/setting',
      { method: 'PUT', headers: { cookie: `admin_at=${await token()}; csrf=t`, 'content-type': 'application/json', 'x-csrf-token': 't' }, body: JSON.stringify({ reply_daily_limit: -1 }) },
      env as never,
    );
    expect((await jsonOf(res)).code).toBe(Code.VALIDATION_ERROR);
    expect(calls.some((c) => /REPLACE INTO bbs_kv/.test(c.sql))).toBe(false);
  });
});

/**
 * 一次性邮箱黑名单：批量导入与看板。
 * 站长会整份公开黑名单粘进来，所以要容忍各种形态（*.域名 / 网址 / 逗号空格混排），
 * 但超上限必须明确报错 —— 静默截断会让人以为全生效，出事时找不到原因。
 */
describe('一次性邮箱黑名单：批量导入与看板', () => {
  const statRules: SqlRule[] = [
    { test: /SELECT ymd, SUM\(hits\)/, rows: [{ ymd: '2027-01-02', hits: 7 }, { ymd: '2027-01-01', hits: 3 }] },
    {
      test: /SELECT domain, reason, SUM\(hits\)/,
      rows: [
        { domain: 'temp-mail.xyz', reason: 'keyword', hits: 5 },
        { domain: 'yopmail.com', reason: 'list', hits: 2 },
      ],
    },
  ];
  const put = async (body: unknown, rs: SqlRule[] = rules()) => {
    const { env, calls } = makeEnv(rs);
    const res = await app.request(
      '/api/admin/setting',
      { method: 'PUT', headers: { cookie: `admin_at=${await token()}; csrf=t`, 'content-type': 'application/json', 'x-csrf-token': 't' }, body: JSON.stringify(body) },
      env as never,
    );
    return { body: await jsonOf(res), calls };
  };

  it('批量导入：换行/逗号/空格混合 + *.域名 + 网址形态一律归一成「一行一个」', async () => {
    const { body, calls } = await put({ email_block_domains: 'a.example, *.B.example\nhttps://c.example/x?y=1  d.example' });
    expect(body.code).toBe(Code.OK);
    const written = JSON.parse(String(calls.find((c) => /REPLACE INTO bbs_kv/.test(c.sql))?.params[1])) as Record<string, unknown>;
    expect(String(written.email_block_domains).split('\n')).toEqual(['a.example', 'b.example', 'c.example', 'd.example']);
  });

  it('超过 5000 条 → 明确报错且不写库（不静默截断）', async () => {
    const big = Array.from({ length: 5001 }, (_, i) => `d${i}.example`).join('\n');
    const { body, calls } = await put({ email_block_domains: big });
    expect(body.code).toBe(Code.VALIDATION_ERROR);
    expect(body.message).toContain('5000');
    expect(calls.some((c) => /REPLACE INTO bbs_kv/.test(c.sql))).toBe(false);
  });

  it('GET 看板：今日/近 7 天/热点域名 + 内置与自定义条数', async () => {
    const { env } = makeEnv([...statRules, ...rules()]);
    const res = await app.request(
      '/api/admin/setting/email-block',
      { headers: { cookie: `admin_at=${await token()}` } },
      env as never,
    );
    const body = (await jsonOf(res)) as unknown as { code: number; data: Record<string, unknown> };
    expect(body.code).toBe(Code.OK);
    const d = body.data as {
      days: { ymd: string; hits: number }[];
      top: { domain: string; reason: string; hits: number }[];
      builtin: number;
      custom: number;
      cap: number;
      today: number;
    };
    expect(d.days).toHaveLength(2);
    expect(d.top[0]).toMatchObject({ domain: 'temp-mail.xyz', reason: 'keyword' });
    expect(d.builtin).toBeGreaterThan(150);
    expect(d.cap).toBe(5000);
    expect(d.custom).toBe(0);
    expect(typeof d.today).toBe('number');
  });

  it('GET 看板：未鉴权 → 403', async () => {
    const { env } = makeEnv([...statRules, ...rules()]);
    const res = await app.request('/api/admin/setting/email-block', { headers: {} }, env as never);
    expect(res.status).toBe(403);
  });
});
