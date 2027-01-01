/**
 * 注册加固（v25，0054）测试：注册模式三档 / 邀请码 / 一次性邮箱黑名单 / 同 IP 注册上限。
 * 这一层是「一个 IP 能刷多少小号」的闸门，比 Turnstile 更容易被绕过的是人机验证常识题，
 * 所以守卫逻辑既要真拦，也要有明确的错误码给前端区分「输入错」与「被限流」。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../src/index';
import { Code, md5Hex } from '@freeidx/shared';
import { l0Clear } from '../src/core/cache';
import { fakeD1Sql, fakeKv, type SqlRule } from './helpers/fake-d1';
import { disposableHit, isDisposableEmail, parseDomains } from '../src/core/disposable-email';

const SECRET = 'unit-test-jwt-secret';
const CLIENT_PW = md5Hex('plain-pw-123');

const settingJson = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    runlevel: 5, sitename: 'FreeIDX', user_create_on: 1, user_create_email_on: 0, user_resetpw_on: 1, lang: 'zh-cn',
    ...over,
  });

function rules(over: SqlRule[] = [], setting = settingJson()): SqlRule[] {
  return [
    ...over,
    { test: /FROM bbs_kv/, first: { v: setting } },
    { test: /SELECT uid,last_date FROM bbs_session/, first: null },
    { test: /bbs_session/, first: null },
    { test: /FROM bbs_email_code WHERE email = \? AND scene = \? AND used = 0/, first: null },
    { test: /bbs_email_code/, first: null },
    { test: /FROM bbs_user WHERE email = \?/, first: null },
    { test: /FROM bbs_user WHERE username = \?/, first: null },
    { test: /FROM bbs_user WHERE uid = \?/, first: null },
    { test: /INSERT INTO bbs_user/, first: { uid: 7 } },
    { test: /UPDATE bbs_user/, first: null },
    { test: /bbs_invite_code/, first: null },
    { test: /bbs_cache/, first: null },
    { test: /FROM bbs_group/, rows: [] },
    { test: /FROM bbs_forum ORDER BY/, rows: [] },
    { test: /bbs_forum_access/, rows: [] },
  ];
}

function envFor(over: SqlRule[] = [], setting = settingJson()) {
  const fake = fakeD1Sql(rules(over, setting));
  return { env: { DB: fake.db, CACHE: fakeKv(), FILES: {}, SITE_URL: 'http://localhost:8787', JWT_SECRET: SECRET }, calls: fake.calls, fake };
}

async function post(path: string, body: unknown, env: unknown) {
  const res = await app.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }, env as never);
  return (await res.json()) as { code: number; message: string; data?: Record<string, unknown> };
}

const reg = (over: Record<string, unknown> = {}) => ({ username: 'newuser', email: 'n@e.com', password: CLIENT_PW, ...over });

beforeEach(() => {
  l0Clear();
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{"ok":true}', { status: 200 })));
});
afterEach(() => vi.unstubAllGlobals());

describe('一次性邮箱黑名单', () => {
  it('内置域名与子域命中，普通域名放行', () => {
    expect(isDisposableEmail('a@celebgp.com')).toBe(true);
    expect(isDisposableEmail('a@mail.yopmail.com')).toBe(true);
    expect(isDisposableEmail('a@gmail.com')).toBe(false);
    expect(isDisposableEmail('not-an-email')).toBe(false);
  });

  it('后台自定义清单：逗号/换行混排、带 @ 前缀也能归一', () => {
    const list = parseDomains('@spam.example, foo.bar\nnot-a-domain, spam.example');
    expect(list).toEqual(['spam.example', 'foo.bar']);
    expect(isDisposableEmail('x@spam.example', list)).toBe(true);
    expect(isDisposableEmail('x@other.example', list)).toBe(false);
  });

  it('批量导入：认 “*.域名”/网址形态，大小写与末尾点归一', () => {
    const list = parseDomains('  *.Chacuo.NET  \nhttps://temp.Example.com/path?x=1 ，Bad_Underscore.com');
    expect(list).toEqual(['chacuo.net', 'temp.example.com']);
    expect(isDisposableEmail('a@chacuo.net', list)).toBe(true);
    expect(isDisposableEmail('a@Temp.Example.com', list)).toBe(true);
  });

  it('白名单优先：主流邮箱连子域都放行，不被关键词误伤', () => {
    for (const d of ['qq.com', '163.com', '126.com', 'gmail.com', 'outlook.com', 'protonmail.com', 'mail.ru', 'proton.me']) {
      expect(isDisposableEmail(`a@${d}`)).toBe(false);
    }
    expect(isDisposableEmail('a@mail.qq.com')).toBe(false);
  });

  it('关键词启发式：拦 tempmail/trash/yop 系新站，不误伤 template/contest 这类正常域名', () => {
    expect(isDisposableEmail('a@temp-mail.xyz')).toBe(true);
    expect(isDisposableEmail('a@mailinator2.io')).toBe(true);
    expect(isDisposableEmail('a@trashmailer.net')).toBe(true);
    expect(isDisposableEmail('a@template.com')).toBe(false);
    expect(isDisposableEmail('a@contestmail.com')).toBe(false);
    expect(isDisposableEmail('a@contest.example')).toBe(false);
  });

  it('命中原因分得清「名单」与「关键词」（后台按这个提示该补哪条）', () => {
    expect(disposableHit('a@yopmail.com')?.reason).toBe('list');
    expect(disposableHit('a@temp-mail.xyz')?.reason).toBe('keyword');
    expect(disposableHit('a@x.tempmailo.xyz')).toMatchObject({ reason: 'keyword', domain: 'x.tempmailo.xyz' });
    expect(disposableHit('a@gmail.com')).toBeNull();
  });
});

describe('POST /api/auth/register：注册模式', () => {
  it('register_mode=2 关闭注册 → -1', async () => {
    const { env } = envFor([], settingJson({ register_mode: 2 }));
    expect((await post('/api/auth/register', reg(), env)).code).toBe(Code.NOT_LOGIN);
  });

  it('旧键兼容：没有 register_mode 时按 user_create_on=0 判为关闭', async () => {
    const { env } = envFor([], settingJson({ user_create_on: 0 }));
    expect((await post('/api/auth/register', reg(), env)).code).toBe(Code.NOT_LOGIN);
  });

  it('register_mode=1 缺邀请码 → -10，错误文案指向邀请制', async () => {
    const { env } = envFor([], settingJson({ register_mode: 1 }));
    const json = await post('/api/auth/register', reg(), env);
    expect(json.code).toBe(Code.VALIDATION_ERROR);
    expect(json.message).toContain('邀请码');
  });

  it('register_mode=1 邀请码不存在/已使用 → -10 且不建号', async () => {
    const { env, calls } = envFor([{ test: /bbs_invite_code/, first: null }], settingJson({ register_mode: 1 }));
    const json = await post('/api/auth/register', reg({ inviteCode: 'FI-ABC23456' }), env);
    expect(json.code).toBe(Code.VALIDATION_ERROR);
    expect(calls.some((c) => /INSERT INTO bbs_user/.test(c.sql))).toBe(false);
  });

  it('register_mode=1 有效邀请码 → 注册成功并占用该码（used_by=新 uid）', async () => {
    const { env, calls } = envFor(
      [
        { test: /FROM bbs_invite_code WHERE code = \? AND used_by = 0/, first: { id: 1, code: 'FI-ABC23456', note: '', created_by: 1, create_date: 0, used_by: 0, used_date: 0 } },
        { test: /UPDATE bbs_invite_code SET used_by = \?/, rows: [], changes: 1 },
      ],
      settingJson({ register_mode: 1 }),
    );
    const json = await post('/api/auth/register', reg({ inviteCode: 'fi-abc23456' }), env);
    expect(json.code).toBe(Code.OK);
    const take = calls.find((c) => /UPDATE bbs_invite_code SET used_by = \?/.test(c.sql));
    expect(take?.params[0]).toBe(7); // used_by = 新 uid
    expect(take?.params[2]).toBe('FI-ABC23456'); // 输入已被规范化成大写
  });

  it('邀请码被并发抢走（UPDATE 影响 0 行）→ 回滚刚建的账号并报 -10', async () => {
    const { env, calls } = envFor(
      [
        { test: /FROM bbs_invite_code WHERE code = \? AND used_by = 0/, first: { id: 1, code: 'FI-ABC23456', note: '', created_by: 1, create_date: 0, used_by: 0, used_date: 0 } },
        { test: /UPDATE bbs_invite_code SET used_by = \?/, rows: [], changes: 0 },
      ],
      settingJson({ register_mode: 1 }),
    );
    const json = await post('/api/auth/register', reg({ inviteCode: 'FI-ABC23456' }), env);
    expect(json.code).toBe(Code.VALIDATION_ERROR);
    expect(calls.some((c) => /DELETE FROM bbs_user WHERE uid = \?/.test(c.sql))).toBe(true);
  });
});

describe('POST /api/auth/email-code：邀请制发码也必须持码', () => {
  it('register_mode=1 无邀请码 → -10（不让陌生人拿本站发信池轰炸邮箱）', async () => {
    const { env, calls } = envFor([{ test: /bbs_invite_code/, first: null }], settingJson({ register_mode: 1, user_create_email_on: 1 }));
    const json = await post('/api/auth/email-code', { scene: 'user_create', email: 'x@e.com' }, env);
    expect(json.code).toBe(Code.VALIDATION_ERROR);
    expect(calls.some((c) => /INSERT INTO bbs_email_code/.test(c.sql))).toBe(false);
  });

  it('开放注册模式不要求邀请码（本用例只断言走到「邮件池未配」而非邀请码错误）', async () => {
    const { env } = envFor([], settingJson({ user_create_email_on: 1 }));
    const json = await post('/api/auth/email-code', { scene: 'user_create', email: 'x@e.com' }, env);
    expect(json.message).not.toContain('邀请码');
  });
});

describe('POST /api/auth/register：一次性邮箱与 IP 限频', () => {
  it('内置一次性邮箱域名 → 1003', async () => {
    const { env } = envFor();
    const json = await post('/api/auth/register', reg({ email: 'someone@celebgp.com' }), env);
    expect(json.code).toBe(Code.FORM_INVALID_EMAIL);
    expect(json.message).toContain('一次性');
  });

  it('后台自定义黑名单域名同样拦截', async () => {
    const { env } = envFor([], settingJson({ email_block_domains: 'yopmail.com\nspam.example' }));
    expect((await post('/api/auth/register', reg({ email: 'a@sub.spam.example' }), env)).code).toBe(Code.FORM_INVALID_EMAIL);
  });

  it('拦截同时落一条统计（后台看板的数据源）', async () => {
    const { env, calls } = envFor();
    await post('/api/auth/register', reg({ email: 'someone@temp-mail.xyz' }), env);
    const ins = calls.find((c) => /INSERT INTO bbs_email_block/.test(c.sql));
    expect(ins).toBeTruthy();
    // 位置参数：ymd / domain / reason
    expect(ins?.params[1]).toBe('temp-mail.xyz');
    expect(ins?.params[2]).toBe('keyword');
  });

  it('发码接口也拦一次性邮箱（别把发信额度烧在收完就忘的地址上）', async () => {
    const { env, calls } = envFor([], settingJson({ user_create_email_on: 1 }));
    const json = await post('/api/auth/email-code', { scene: 'user_create', email: 'a@yopmail.com' }, env);
    expect(json.code).toBe(Code.FORM_INVALID_EMAIL);
    expect(calls.some((c) => /INSERT INTO bbs_email_code/.test(c.sql))).toBe(false);
  });

  it('同 IP 每小时上限 1：第一个成功，第二个被限流（-7）', async () => {
    const { env } = envFor([], settingJson({ reg_ip_hour: 1, reg_ip_day: 10 }));
    expect((await post('/api/auth/register', reg(), env)).code).toBe(Code.OK);
    const second = await post('/api/auth/register', reg({ username: 'second', email: 's@e.com' }), env);
    expect(second.code).toBe(Code.RATE_LIMITED);
  });

  it('上限为 0 = 关闭该条限制（可连续注册）', async () => {
    const { env } = envFor([], settingJson({ reg_ip_hour: 0, reg_ip_day: 0 }));
    expect((await post('/api/auth/register', reg(), env)).code).toBe(Code.OK);
    expect((await post('/api/auth/register', reg({ username: 'second', email: 's@e.com' }), env)).code).toBe(Code.OK);
  });
});
