/**
 * VIP 内容墙的「状态码 + 声明」层（用户 2027-01 定调）：
 * 光靠页面里的 <meta name="robots" content="noindex"> 不够 ——
 *  ① 有些抓取方只读响应头，不解析 meta；
 *  ② 「200 + 空正文」在语义上等于「请求成功，这帖就这样」，脚本/代理分不清「被锁」与「本来就空」。
 * 所以口径是三层：权限隔离（无权不查/不拼正文）+ 可抓取的 200 noindex 页（不制造死链）+ 403 明确拒绝。
 */
import { describe, it, expect } from 'vitest';
import { Hono } from 'hono';
import { AppError, handleError } from '../src/middleware/envelope';
import { Code } from '@freeidx/shared';

describe('VIP 墙状态码与 X-Robots-Tag', () => {
  it('403 的权限墙：HTTP 403 + noindex 响应头 + 不可缓存', async () => {
    const app = new Hono();
    app.get('/vip', () => {
      throw new AppError(Code.NO_PERMISSION, '需要 VIP 才能查看', {}, 403);
    });
    app.onError(handleError);
    const res = await app.request('/vip');
    expect(res.status).toBe(403);
    expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = (await res.json()) as { code: number; message: string };
    expect(body.code).toBe(Code.NO_PERMISSION);
    expect(body.message).toBe('需要 VIP 才能查看');
  });

  it('业务错误仍是 HTTP 200 + code（ajax 语义未被改动）', async () => {
    const app = new Hono();
    app.get('/biz', () => {
      throw new AppError(Code.VALIDATION_ERROR, '参数不对');
    });
    app.onError(handleError);
    const res = await app.request('/biz');
    expect(res.status).toBe(200);
    expect(res.headers.get('x-robots-tag')).toBeNull();
  });
});
