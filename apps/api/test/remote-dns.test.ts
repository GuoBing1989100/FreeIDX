import { afterEach, describe, expect, it, vi } from 'vitest';
import { hostAllowedByDns } from '../src/modules/attach/remote';

/**
 * 外链图片转存的 SSRF 复检（DoH）。
 * 字面量检查挡不住「域名 A 记录指向内网」：evil.com → 169.254.169.254 时，
 * 只看 URL 里的主机名会全部放行，这正是元数据抓取最常用的手法。
 */
const realFetch = globalThis.fetch;

function mockDoh(handler: (url: string) => Response | Promise<Response> | Error): ReturnType<typeof vi.fn> {
  const fn = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const out = handler(url);
    if (out instanceof Error) throw out;
    return out instanceof Promise ? await out : out;
  });
  globalThis.fetch = fn as unknown as typeof fetch;
  return fn;
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/dns-json' } });

afterEach(() => {
  globalThis.fetch = realFetch;
  vi.restoreAllMocks();
});

describe('hostAllowedByDns：域名解析后的内网拦截', () => {
  it('A 记录是公网地址 → 允许', async () => {
    mockDoh(() => json({ Status: 0, Answer: [{ type: 1, data: '93.184.216.34' }] }));
    await expect(hostAllowedByDns('example.com')).resolves.toBe(true);
  });

  it('A 记录落在 10/8 → 拒绝', async () => {
    mockDoh(() => json({ Status: 0, Answer: [{ type: 1, data: '10.1.2.3' }] }));
    await expect(hostAllowedByDns('intranet.example.com')).resolves.toBe(false);
  });

  it('A 记录是云元数据地址 169.254.169.254 → 拒绝', async () => {
    mockDoh(() => json({ Status: 0, Answer: [{ type: 1, data: '169.254.169.254' }] }));
    await expect(hostAllowedByDns('metadata.evil.test')).resolves.toBe(false);
  });

  it('多条 A 记录里只要有一条内网 → 拒绝（DNS 轮询不能成为绕过口）', async () => {
    mockDoh(() =>
      json({ Status: 0, Answer: [{ type: 1, data: '1.2.3.4' }, { type: 1, data: '192.168.0.10' }] }),
    );
    await expect(hostAllowedByDns('mixed.evil.test')).resolves.toBe(false);
  });

  it('只有 AAAA 且落在 fc00::/7 → 拒绝', async () => {
    mockDoh((url) =>
      url.includes('type=A&') || url.endsWith('type=A')
        ? json({ Status: 0, Answer: [] })
        : json({ Status: 0, Answer: [{ type: 28, data: 'fd00::1' }] }),
    );
    await expect(hostAllowedByDns('v6only.evil.test')).resolves.toBe(false);
  });

  it('两个端点都报错 → 无法确认，按不安全处理（宁可留外链）', async () => {
    mockDoh(() => Object.assign(new Error('network'), {}));
    await expect(hostAllowedByDns('unknown.example.com')).resolves.toBe(false);
  });

  it('IP 字面量不触发解析', async () => {
    const fn = mockDoh(() => json({ Status: 0, Answer: [] }));
    await expect(hostAllowedByDns('203.0.113.9')).resolves.toBe(true);
    expect(fn).not.toHaveBeenCalled();
  });

  it('同一域名短时间重复判定只解析一次（缓存）', async () => {
    const fn = mockDoh(() => json({ Status: 0, Answer: [{ type: 1, data: '93.184.216.34' }] }));
    await hostAllowedByDns('cache-hit.example.com');
    await hostAllowedByDns('cache-hit.example.com');
    expect(fn).toHaveBeenCalledTimes(1);
  });
});
