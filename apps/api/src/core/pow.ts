/**
 * 同源工作量证明（PoW）—— 人机校验的替代实现（2027-01，取代 Turnstile 的跨域 iframe）。
 *
 * 为什么换：Turnstile 要在页面里插一个指向 challenges.cloudflare.com 的跨域 iframe，挑战结果再
 * postMessage 回传。这条链路上任何一环被拦（广告拦截扩展给 iframe 套 sandbox、隐私插件屏蔽第三方
 * 存储、跨境抖动），浏览器就把 iframe 停在 about:blank，postMessage 因 origin 不匹配被拒，用户看到
 * 的是一块永远「验证失败」的死区；而 CF 在挂件里只给一个「故障排除」链接，没有重试入口。
 *
 * PoW 没有这些环节：挑战由本站签发（同源），求解在访客本地 CPU 上跑，提交时只多带一个 counter。
 * 对访客只是一次几百毫秒的本地计算；对脚本的成本则被拉到同一量级 —— 想刷 N 次就得付 N 次算力，
 * 配合既有的「同邮箱 60s/日 10 封、每 IP 每小时 10 次、注册 IP 双窗口」频控，批量注册这条路基本堵死。
 *
 * 口径：
 *  - 挑战 { salt, bits, exp, sig } 由 HMAC-SHA256 签名，bits 与 exp 都在签名内 ⇒ 攻击者无法降难度/续期
 *  - 求解：找最小的 counter 使 SHA-256("<salt>.<counter>") 前 bits 位为 0
 *  - 一次性：校验通过即在 L2（D1 bbs_cache）打消费标记，同 salt 不能二次用（防算一次的证明被无限重放）
 *  - 降级：未配置 POW_SECRET / JWT_SECRET 时直通（与 turnstile.ts 「账号未到货就直通」同一思路，本地开发不受影响）
 */
import type { Env } from '../types/env';
import type { Cache } from './cache';

/** 难度：19 位前导零 ≈ 期望 2^19 次哈希。桌面 ~0.3s、中端手机 ~1s；调高只改这一个常量 */
export const POW_BITS = 19;
/** 挑战有效期（秒）：与前端复用窗口一致，过期即重新签发 */
export const POW_TTL = 300;
/** counter 上界：期望 2^19，留 20 倍余量；超出直接判假，挡掉「传 1e18 骗服务端循环」 */
const MAX_COUNTER = 10_000_000;

/** 实际难度：POW_BITS 可覆盖默认，钳制在 8~26（26 已是中端手机数秒，再高就是骚扰访客） */
function bitsOf(env: Env): number {
  const n = Number(env.POW_BITS);
  if (!Number.isInteger(n)) return POW_BITS;
  return Math.min(26, Math.max(8, n));
}

export interface PowProof {
  salt: string;
  bits: number;
  exp: number;
  sig: string;
  counter: number;
}

export interface PowChallenge {
  salt: string;
  bits: number;
  exp: number;
  sig: string;
}

/**
 * 只认 POW_SECRET，**不回退 JWT_SECRET**：这是开关而不是兜底 —— 一旦靠 JWT_SECRET 隐式启用，
 * 所有配了 JWT_SECRET 的环境都会突然要求访客算力，而「访客脚本是否已带证明」无法在服务端自证。
 * 显式配了它才开闸，没配就退回 Turnstile（或两者都无 ⇒ 直通，仅限本地开发）。
 */
function powKey(env: Env): string {
  return env.POW_SECRET ?? '';
}

function toHex(buf: Uint8Array): string {
  let s = '';
  for (const b of buf) s += b.toString(16).padStart(2, '0');
  return s;
}

/** 定长比较：签名比对不用 ===，避免按字节提前退出的时间差泄露 */
function sameHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function hmacHex(secret: string, data: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return toHex(new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(data))));
}

async function sha256(text: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}

/** 前 bits 位是否全 0（bits 不要求 8 的整数倍） */
function hasLeadingZeroBits(h: Uint8Array, bits: number): boolean {
  const full = bits >> 3;
  for (let i = 0; i < full; i++) if ((h[i] ?? 0xff) !== 0) return false;
  const rest = bits & 7;
  if (rest) return ((h[full] ?? 0xff) >> (8 - rest)) === 0;
  return true;
}

const sigPayload = (salt: string, bits: number, exp: number): string => `${salt}.${bits}.${exp}`;

/**
 * 签发挑战；未配置密钥时返回 null（前端据此跳过求解，服务端也直通）。
 * 不绑 IP：访客可能经 NAT/移动网络在不同 IP 出网，绑 IP 只会误伤合法用户 ——
 * 「一次性 + 300s 有效期 + 19 位算力」已经把重放空间压到没有。
 */
export async function issuePowChallenge(env: Env): Promise<PowChallenge | null> {
  const secret = powKey(env);
  if (!secret) return null;
  const salt = toHex(crypto.getRandomValues(new Uint8Array(8)));
  const bits = bitsOf(env);
  const exp = Math.floor(Date.now() / 1000) + POW_TTL;
  const sig = await hmacHex(secret, sigPayload(salt, bits, exp));
  return { salt, bits, exp, sig };
}

/** 校验证明：签名 → 有效期 → 哈希前缀 → 一次性消费 */
export async function verifyPow(env: Env, cache: Cache, proof: PowProof | undefined): Promise<boolean> {
  const secret = powKey(env);
  if (!secret) return true;
  if (!proof || typeof proof !== 'object') return false;
  const { salt, bits, exp, sig, counter } = proof;
  if (typeof salt !== 'string' || !/^[0-9a-f]{16}$/.test(salt)) return false;
  if (bits !== bitsOf(env)) return false;
  const now = Math.floor(Date.now() / 1000);
  if (!Number.isInteger(exp) || exp <= now || exp > now + POW_TTL + 60) return false;
  if (typeof sig !== 'string' || !sameHex(sig, await hmacHex(secret, sigPayload(salt, bits, exp)))) return false;
  if (!Number.isInteger(counter) || counter < 0 || counter > MAX_COUNTER) return false;
  if (!hasLeadingZeroBits(await sha256(`${salt}.${counter}`), bits)) return false;
  /* 一次性：先查后写。并发重放的窗口只有毫秒级，且同一份证明能做的事本身就是「一次请求」，
     故不做原子占位（D1 无 CAS），只保证「算一次不能刷 N 次」这一主要目标。 */
  const usedKey = `pow_used:${salt}`;
  if (await cache.get<number>(usedKey)) return false;
  await cache.set(usedKey, 1, POW_TTL);
  return true;
}
