import { describe, it, expect, beforeEach } from 'vitest';
import { app } from '../src/index';
import { fakeD1 } from './helpers/fake-d1';
import { Code } from '@freeidx/shared';
import { l0Clear } from '../src/core/cache';

const env = { DB: fakeD1().db, CACHE: {}, FILES: {}, SITE_URL: 'http://localhost' };

const BOT_UAS = [
  'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
  'GPTBot/1.0 (+https://openai.com/gptbot)',
  'Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)',
  'Mozilla/5.0 (compatible; baiduspider/2.0; +http://www.baidu.com/search/spider.html)',
  'Bytespider;https://zhanzhang.baidu.com/',
];

const HUMAN_UAS = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
  'curl/7.79.1',
  'okhttp/4.11.0',
  'python-requests/2.31.0',
];

const SAMPLE_BOT_UA = BOT_UAS[0] ?? '';

async function hit(path: string, ua: string, method = 'GET') {
  return app.request(path, { method, headers: { 'user-agent': ua } }, env as never);
}

beforeEach(() => l0Clear());

describe('/api 爬虫闸门 apiBotGuard', () => {
  it.each(BOT_UAS)('自报爬虫 UA 打 /api → 403 NO_PERMISSION：%s', async (ua: string) => {
    const res = await hit('/api/nope', ua);
    expect(res.status).toBe(403);
    expect(((await res.json()) as { code: number }).code).toBe(Code.NO_PERMISSION);
  });

  it.each(HUMAN_UAS)('浏览器/脚本 UA 放行（下游 404，不被 403）：%s', async (ua: string) => {
    const res = await hit('/api/nope', ua);
    expect(res.status).not.toBe(403);
    expect(res.status).toBe(404);
    expect(((await res.json()) as { code: number }).code).toBe(Code.NOT_FOUND);
  });

  it('健康检查 /api/health 对爬虫 UA 放行', async () => {
    const res = await hit('/api/health', SAMPLE_BOT_UA);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { code: number }).code).toBe(Code.OK);
  });

  it('OPTIONS 预检对爬虫 UA 放行（不被 403）', async () => {
    const res = await hit('/api/nope', SAMPLE_BOT_UA, 'OPTIONS');
    expect(res.status).not.toBe(403);
  });

  it('非 /api 页面路径不由本闸拦截', async () => {
    const res = await hit('/', SAMPLE_BOT_UA);
    expect(res.status).not.toBe(403);
  });
});
