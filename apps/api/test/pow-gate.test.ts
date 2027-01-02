/**
 * 同源 PoW 人机校验（2027-01，取代 Turnstile 跨域 iframe）：
 * 签发 → 求解 → 校验 → 一次性消费，以及「配了 POW_SECRET 才开闸」的开关语义。
 * 难度用 POW_BITS=8 压到 2^8 次哈希，测试不为此付出算力。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/index';
import { Code } from '@freeidx/shared';
import { l0Clear } from '../src/core/cache';
import { issuePowChallenge, verifyPow } from '../src/core/pow';
import { fakeD1Sql, fakeKv, type SqlRule } from './helpers/fake-d1';

const POW_SECRET = 'unit-test-pow-secret';

function memCache() {
  const m = new Map<string, unknown>();
  return {
    get: async (k: string) => m.get(k) ?? null,
    set: async (k: string, v: unknown) => {
      m.set(k, v);
    },
  } as unknown as Parameters<typeof verifyPow>[1];
}

/** 用 WebCrypto 暴力求解（位数很小，几次就命中） */
async function solve(ch: { salt: string; bits: number; exp: number; sig: string }) {
  const enc = new TextEncoder();
  for (let counter = 0; counter < 100_000; counter++) {
    const h = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(`${ch.salt}.${counter}`)));
    const full = ch.bits >> 3;
    let ok = true;
    for (let i = 0; i < full; i++)
      if (h[i] !== 0) {
        ok = false;
        break;
      }
    const rest = ch.bits & 7;
    if (ok && rest && ((h[full] ?? 0xff) >> (8 - rest)) !== 0) ok = false;
    if (ok) return { ...ch, counter };
  }
  throw new Error('求解失败');
}

beforeEach(() => l0Clear());

describe('PoW 签发与校验', () => {
  const env = { POW_SECRET, POW_BITS: '8' } as never;

  it('合法证明通过，且同一份只能用一次（重放被拒）', async () => {
    const cache = memCache();
    const proof = await solve((await issuePowChallenge(env))!);
    expect(await verifyPow(env, cache, proof)).toBe(true);
    expect(await verifyPow(env, cache, proof)).toBe(false);
  });

  it('降难度 / 续期 / 改签名 / 错 counter 一律拒绝', async () => {
    const cache = memCache();
    const proof = await solve((await issuePowChallenge(env))!);
    /* 挑战签名绑定了 bits=8：把位数改成 4 再解一份便宜的解，服务端按签名里的 8 位复算 → 不认 */
    const forged = await solve({ ...(await issuePowChallenge(env))!, bits: 4 });
    expect(await verifyPow(env, cache, forged)).toBe(false);
    expect(await verifyPow(env, cache, { ...proof, exp: proof.exp + 60 })).toBe(false);
    expect(await verifyPow(env, cache, { ...proof, sig: 'a'.repeat(64) })).toBe(false);
    expect(await verifyPow(env, cache, { ...proof, counter: proof.counter + 1 })).toBe(false);
    expect(await verifyPow(env, cache, undefined)).toBe(false);
  });

  it('未配 POW_SECRET ⇒ 直通且不签发挑战（本地开发/未启用）', async () => {
    const env2 = {} as never;
    expect(await issuePowChallenge(env2)).toBeNull();
    expect(await verifyPow(env2, memCache(), undefined)).toBe(true);
  });
});

describe('闸门接线：/api/auth/login', () => {
  /** 只到「人机校验通过后」为止：账号不存在即返回表单错误，不为本测试铺整条登录链 */
  const rules: SqlRule[] = [
    { test: /FROM bbs_user WHERE username = \?/, first: null },
    { test: /FROM bbs_user WHERE email = \?/, first: null },
    { test: /bbs_cache/, first: null },
  ];
  const envWith = (extra: Record<string, unknown>) => {
    const { db } = fakeD1Sql(rules);
    return { DB: db, CACHE: fakeKv(), FILES: {}, SITE_URL: 'http://localhost', JWT_SECRET: 'jwt-x', ...extra } as never;
  };
  const post = async (body: unknown, env: unknown) => {
    const res = await app.request(
      '/api/auth/login',
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) },
      env as never,
    );
    return (await res.json()) as { code: number };
  };

  it('开了 POW_SECRET：不带证明 → CAPTCHA_FAILED', async () => {
    const env = envWith({ POW_SECRET, POW_BITS: '8' });
    expect((await post({ account: 'nobody', password: 'x' }, env)).code).toBe(Code.CAPTCHA_FAILED);
  });

  it('开了 POW_SECRET：带合法证明 → 过闸（后续因账号不存在而报表单错误）', async () => {
    const env = envWith({ POW_SECRET, POW_BITS: '8' });
    const res = await app.request('/api/auth/pow', {}, env);
    const ch = ((await res.json()) as { data: { salt: string; bits: number; exp: number; sig: string } }).data;
    expect(ch.bits).toBe(8);
    const pow = await solve(ch);
    const out = await post({ account: 'nobody', password: 'x', pow }, env);
    expect(out.code).not.toBe(Code.CAPTCHA_FAILED);
  });

  it('未开 POW_SECRET ⇒ 请求不带证明也不拦（Turnstile 未配时全放行）', async () => {
    const env = envWith({});
    const out = await post({ account: 'nobody', password: 'x' }, env);
    expect(out.code).not.toBe(Code.CAPTCHA_FAILED);
  });
});
