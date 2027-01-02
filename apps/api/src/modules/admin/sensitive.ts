/**
 * 违禁词后台接口（本站面向国内口径：命中即不予发布）：
 *   GET  /api/admin/sensitive        回显（开关 / 字数上下限 / 词表全量）
 *   PUT  /api/admin/sensitive        整量保存（规整化去重，字数阈值钳制）
 *   POST /api/admin/sensitive/test   粘贴一段文字试跑：返回命中的词条与可见字数
 * 存储见 core/sensitive.ts（bbs_kv 单行 JSON `sensitive:cfg`，写后 cache.del 即时生效）；
 * 全部路由挂在 adminGuard 之后（app.use('/api/admin/*')），gid≠1 一律进不来。
 */
import { Hono } from 'hono';
import { Code } from '@freeidx/shared';
import { AppError, ok } from '../../middleware/envelope';
import { core, readJson, type ReadEnv } from '../shared';
import {
  loadSensitive,
  normalizeCfg,
  normalizeWords,
  saveSensitive,
  scanAllSensitive,
  visibleLen,
  SENSITIVE_MAX_WORDS,
} from '../../core/sensitive';

interface SaveBody {
  on?: number;
  minChars?: number;
  maxChars?: number;
  words?: unknown;
}

export function adminSensitiveRoutes(): Hono<ReadEnv> {
  const app = new Hono<ReadEnv>();

  app.get('/api/admin/sensitive', async (c) => {
    const { db, cache } = core(c);
    const cfg = await loadSensitive(cache, db);
    return ok(c, 'ok', { data: cfg });
  });

  app.put('/api/admin/sensitive', async (c) => {
    const { db, cache } = core(c);
    const t = c.get('t');
    const b = await readJson<SaveBody>(c);
    const words = normalizeWords(b.words);
    // 超上限不是错，但要让站长知道「被截掉了多少」，避免以为保存成功
    const rawCount = Array.isArray(b.words) ? b.words.length : 0;
    if (rawCount > SENSITIVE_MAX_WORDS && words.length >= SENSITIVE_MAX_WORDS) {
      throw new AppError(Code.VALIDATION_ERROR, t('admin.sensitiveTooMany', { n: SENSITIVE_MAX_WORDS }));
    }
    const cfg = normalizeCfg({ on: Number(b.on) === 1 ? 1 : 0, minChars: b.minChars, maxChars: b.maxChars, words });
    // 上下限互相打架（最小值 > 最大值）时直接拒绝：否则等于把回帖通道全关，且看着像「系统坏了」
    if (cfg.minChars > 0 && cfg.maxChars > 0 && cfg.minChars > cfg.maxChars) {
      throw new AppError(Code.VALIDATION_ERROR, t('admin.sensitiveLimitInvalid'));
    }
    await saveSensitive(db, cache, cfg);
    return ok(c, 'ok', { data: cfg });
  });

  app.post('/api/admin/sensitive/test', async (c) => {
    const { db, cache } = core(c);
    const b = await readJson<{ text?: string }>(c);
    const text = String(b.text ?? '');
    const cfg = await loadSensitive(cache, db);
    return ok(c, 'ok', {
      data: {
        on: cfg.on,
        hits: scanAllSensitive(cfg, text).slice(0, 20),
        chars: visibleLen(text),
        minChars: cfg.minChars,
        maxChars: cfg.maxChars,
      },
    });
  });

  return app;
}
