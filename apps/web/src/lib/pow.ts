/**
 * 同源 PoW 人机校验（2027-01）—— 取代 Turnstile 的跨域 iframe。
 *
 * 为什么换：Turnstile 在页面里插一个指向 challenges.cloudflare.com 的跨域 iframe，结果再 postMessage
 * 回传。这条链上任何一环被拦（扩展给 iframe 套 sandbox、隐私插件屏蔽第三方存储、跨境抖动），
 * iframe 就停在 about:blank，postMessage 因 origin 不匹配被拒 → 300010 → 挂件永久「验证失败」，
 * 且官方只给「故障排除」链接、没有重试入口。PoW 全部跑在同源与本地 CPU 上，没有可被掐的环节。
 *
 * 代价只有一次本地计算（19 位前导零，桌面约 0.3s、中端手机约 1s）。为了让人察觉不到：
 * 首次交互后用空闲时间预解一份，真正提交时直接取用；用掉之后后台再补一份。
 */
import type { PowProof } from '@freeidx/shared';

/** 挑战形状（服务端 GET /api/auth/pow 的 data；bits=0 表示服务端未启用） */
interface Challenge {
  salt: string;
  bits: number;
  exp: number;
  sig: string;
}

/* ---------- SHA-256（单块，比较的是十进制 counter 的 UTF-8 字节，与服务端 crypto.subtle 口径一致） ---------- */

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98,
  0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8,
  0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819,
  0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
  0xc67178f2,
]);
const H0 = new Uint32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
]);
/** 工作区复用：求解循环每轮都要跑，逐轮分配数组会明显拖慢（也喂 GC） */
const W = new Uint32Array(64);
const OUT = new Uint32Array(8);

/**
 * 对 64 字节单块做压缩，结果写进 out。
 * 这个函数在求解时会被调用几十万次，是全站最热的循环：索引一律用 `as number` 断言
 * （tsconfig 的 noUncheckedIndexedAccess 会把每个 TypedArray 读取推断成 number|undefined，
 * 不解断言就得在热路径里塞一堆分支）。
 */
function digestBlock(block: Uint8Array, out: Uint8Array): void {
  for (let i = 0; i < 16; i++) {
    const o = i * 4;
    W[i] =
      ((block[o] as number) << 24) |
      ((block[o + 1] as number) << 16) |
      ((block[o + 2] as number) << 8) |
      (block[o + 3] as number);
  }
  for (let i = 16; i < 64; i++) {
    const w15 = W[i - 15] as number;
    const w2 = W[i - 2] as number;
    const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
    const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
    W[i] = ((W[i - 16] as number) + s0 + (W[i - 7] as number) + s1) | 0;
  }
  let a = H0[0] as number;
  let b = H0[1] as number;
  let c = H0[2] as number;
  let d = H0[3] as number;
  let e = H0[4] as number;
  let f = H0[5] as number;
  let g = H0[6] as number;
  let h = H0[7] as number;
  for (let i = 0; i < 64; i++) {
    const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
    const ch = (e & f) ^ (~e & g);
    const t1 = (h + S1 + ch + (K[i] as number) + (W[i] as number)) | 0;
    const S0v = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
    const maj = (a & b) ^ (a & c) ^ (b & c);
    const t2 = (S0v + maj) | 0;
    h = g;
    g = f;
    f = e;
    e = (d + t1) | 0;
    d = c;
    c = b;
    b = a;
    a = (t1 + t2) | 0;
  }
  OUT[0] = ((H0[0] as number) + a) | 0;
  OUT[1] = ((H0[1] as number) + b) | 0;
  OUT[2] = ((H0[2] as number) + c) | 0;
  OUT[3] = ((H0[3] as number) + d) | 0;
  OUT[4] = ((H0[4] as number) + e) | 0;
  OUT[5] = ((H0[5] as number) + f) | 0;
  OUT[6] = ((H0[6] as number) + g) | 0;
  OUT[7] = ((H0[7] as number) + h) | 0;
  for (let i = 0; i < 8; i++) {
    const x = OUT[i] as number;
    out[i * 4] = x >>> 24;
    out[i * 4 + 1] = x >>> 16;
    out[i * 4 + 2] = x >>> 8;
    out[i * 4 + 3] = x;
  }
}

/**
 * 求解：找最小 counter 使 SHA-256("<salt>.<counter>") 前 bits 位为 0。
 * 消息长度固定在一个块内（salt 是 16 位十六进制 + '.' + 十进制 counter），所以每轮只需
 * 改写 counter 数字段与补位，17 字节的 `<salt>.` 前缀只写一次。
 * 每 CHUNK 轮让出一次事件循环：一次求解 0.3~1s，全程占用主线程会让「提交中」看起来像卡死。
 */
async function solve(ch: Challenge): Promise<PowProof | null> {
  const { bits, salt } = ch;
  const prefixLen = salt.length + 1;
  const block = new Uint8Array(64);
  const out = new Uint8Array(32);
  for (let i = 0; i < salt.length; i++) block[i] = salt.charCodeAt(i);
  block[salt.length] = 0x2e; // '.'
  const CHUNK = 32768;
  const full = bits >> 3;
  const rest = bits & 7;
  let counter = 0;
  for (;;) {
    for (let n = 0; n < CHUNK; n++, counter++) {
      const cs = String(counter);
      const len = prefixLen + cs.length;
      for (let i = 0; i < cs.length; i++) block[prefixLen + i] = cs.charCodeAt(i);
      block[len] = 0x80;
      for (let i = len + 1; i < 62; i++) block[i] = 0;
      const bitLen = len * 8;
      block[62] = (bitLen >>> 8) & 0xff;
      block[63] = bitLen & 0xff;
      digestBlock(block, out);
      let ok = true;
      for (let i = 0; i < full; i++)
        if ((out[i] as number) !== 0) {
          ok = false;
          break;
        }
      if (ok && rest && ((out[full] as number) >> (8 - rest)) !== 0) ok = false;
      if (ok) return { salt, bits, exp: ch.exp, sig: ch.sig, counter };
    }
    await new Promise((r) => setTimeout(r, 0));
    if (counter > 10_000_000) return null;
  }
}

/* ---------- 挑战获取与复用 ---------- */

/** 服务端未启用 PoW 时置 true，此后不再请求（本地开发/未配密钥） */
let disabled = false;
let ready: PowProof | null = null;
let pending: Promise<PowProof | null> | null = null;

async function fetchChallenge(): Promise<Challenge | null> {
  try {
    const res = await fetch('/api/auth/pow', { credentials: 'include', headers: { Accept: 'application/json' } });
    if (!res.ok) return null;
    const body = (await res.json()) as { data?: Challenge | null };
    const ch = body.data;
    if (!ch || !ch.bits || !ch.salt) {
      disabled = true;
      return null;
    }
    return ch;
  } catch {
    return null;
  }
}

/** 解一份新的（去重：并发调用共用同一个 Promise） */
function compute(): Promise<PowProof | null> {
  if (pending) return pending;
  pending = (async () => {
    try {
      const ch = await fetchChallenge();
      if (!ch) return null;
      return await solve(ch);
    } catch {
      return null;
    } finally {
      pending = null;
    }
  })();
  return pending;
}

/** 空闲时补一份，供下一次提交直接取用 */
function prewarm(): void {
  if (disabled || ready || pending) return;
  const ric = window.requestIdleCallback;
  const go = () => void compute().then((p) => { if (p) ready = p; });
  if (typeof ric === 'function') ric(go, { timeout: 3_000 });
  else window.setTimeout(go, 800);
}

/**
 * 取一份证明（用后即废：服务端会把 salt 记为已消费，同一份不能提交两次）。
 * 取走后立刻后台补一份 —— 用户连续操作时第二次提交才不用等。
 */
export async function powProof(): Promise<PowProof | undefined> {
  if (disabled) return undefined;
  if (ready && ready.exp * 1000 - Date.now() > 30_000) {
    const p = ready;
    ready = null;
    prewarm();
    return p;
  }
  const p = await compute();
  prewarm();
  return p ?? undefined;
}

/** 首屏空闲预热（main.tsx 在用户首次交互后调用；失败不影响任何功能） */
export function installPowWarm(): void {
  if (typeof window === 'undefined') return;
  let done = false;
  const warm = () => {
    if (done) return;
    done = true;
    prewarm();
  };
  window.addEventListener('pointerdown', warm, { once: true, passive: true });
  window.addEventListener('pointerover', warm, { once: true, passive: true });
  window.addEventListener('keydown', warm, { once: true, passive: true });
}
