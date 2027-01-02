/**
 * 人机校验唯一入口（同名口径：登录 / 注册 / 发码 / 找回密码 / 发帖 / 回帖）。
 *
 * 校验顺序：先是同源 PoW（本地一次哈希 + 一次 L2 读写，无网络往返），PoW 不通过再看 Turnstile token。
 * 保留 Turnstile 分支只为「浏览器里还缓存着旧版前端包」的兼容期 —— 旧包只带 token 不带证明，
 * 在他们自己的浏览器上挂件能跑通时仍可正常注册登录，不必强制刷新。
 *
 * 直通条件为「两把密钥都没配」（仅本地开发）：此前只看 TURNSTILE_SECRET，删掉它等于全站无闸门。
 * PoW 的开关是 POW_SECRET，不回退 JWT_SECRET —— 见 core/pow.ts 的 powKey 注释。
 */
import type { Env } from '../types/env';
import type { Cache } from './cache';
import { verifyTurnstile } from './turnstile';
import { verifyPow, type PowProof } from './pow';

export async function verifyHuman(
  env: Env,
  cache: Cache,
  ip: string,
  turnstileToken: string | undefined,
  proof: PowProof | undefined,
): Promise<boolean> {
  const hasPow = Boolean(env.POW_SECRET);
  const hasTs = Boolean(env.TURNSTILE_SECRET);
  if (!hasPow && !hasTs) return true;
  if (hasPow && (await verifyPow(env, cache, proof))) return true;
  if (hasTs && turnstileToken) return verifyTurnstile(env, turnstileToken, ip);
  return false;
}
