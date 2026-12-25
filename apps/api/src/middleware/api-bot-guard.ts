/**
 * /api 爬虫闸门（边缘零成本）：robots.txt 基线已 `Disallow: /api/`，API 仅供前端浏览器与自有脚本调用。
 *
 * 对自报为爬虫的 UA（searchbot / aibot）在任何 D1/KV 读取之前直接 403，砍掉爬虫高频回源对
 * D1 免费层每日读取限额的消耗。人类浏览器与未自报 bot 的脚本（curl / python-requests / okhttp /
 * TVBox…）UA 会被 classifyUserAgent 判为 human，照常放行。
 *
 * 豁免：
 *   - `/api/health`（部署 / 监控健康检查，不查库）
 *   - `OPTIONS`（CORS 预检，不带真实访问语义）
 *
 * 成本：仅一次 UA 子串匹配，不装载 viewer / setting / 扩展运行时。
 */
import { createMiddleware } from 'hono/factory';
import { Code } from '@freeidx/shared';
import { classifyUserAgent } from '../core/crawler';

export function apiBotGuard() {
  return createMiddleware(async (c, next) => {
    const path = c.req.path;
    if (path !== '/api' && !path.startsWith('/api/')) return next();
    if (path === '/api/health') return next();
    if (c.req.method === 'OPTIONS') return next();
    const ua = c.req.header('user-agent') ?? '';
    if (classifyUserAgent(ua) !== 'human') {
      return c.json({ code: Code.NO_PERMISSION, message: 'forbidden: crawler not allowed' }, 403);
    }
    await next();
  });
}
