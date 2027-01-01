/**
 * 后台邀请码管理（迁移 0054）：批量生成 / 列表筛选 / 作废。
 * 挂载于 adminGuard 之后（/api/admin/* 全局 gid=1）。注册模式开关在「站点设置 → 注册模式」，
 * 这里只管码本身；一码一用，作废只删未使用码，已用码保留「谁用哪个码注册」的追溯。
 */
import { Hono } from 'hono';
import { Code } from '@freeidx/shared';
import { AppError, ok } from '../../middleware/envelope';
import type { D1b } from '../../core/db';
import type { ApiT } from '../../core/i18n';
import { INVITE_GEN_MAX, codeStats, generateCodes, listCodes, voidCodes } from '../invite/core';
import { adminUidOf, intParam, readJsonObject, type ReadEnv } from '../shared';

const nowSec = (): number => Math.floor(Date.now() / 1000);

/** 批量作废入参：ids 为非空数字数组（上限与生成对齐） */
function parseIds(body: Record<string, unknown>, t: ApiT): number[] {
  const raw = Array.isArray(body.ids) ? body.ids : [];
  const ids = [...new Set(raw.map((x) => Math.trunc(Number(x))).filter((x) => Number.isInteger(x) && x > 0))];
  if (!ids.length || ids.length > INVITE_GEN_MAX) throw new AppError(Code.VALIDATION_ERROR, t('admin.idsInvalid'));
  return ids;
}

export function adminInviteRoutes(): Hono<ReadEnv> {
  const app = new Hono<ReadEnv>();

  // 列表：used=0 未使用 / 1 已使用 / 省略全部；附未用·已用总数供概览
  app.get('/api/admin/invite', async (c) => {
    const db = c.get('db') as D1b;
    const usedQ = c.req.query('used');
    const used = usedQ === '0' ? 0 : usedQ === '1' ? 1 : undefined;
    const size = Math.min(200, Math.max(1, intParam(c.req.query('size'), 50)));
    const page = Math.max(1, intParam(c.req.query('page'), 1));
    const list = await listCodes(db, { used, limit: size, offset: (page - 1) * size });
    return ok(c, 'ok', { data: { list, page, size, stats: await codeStats(db) } });
  });

  // 批量生成：count 1..100，note 为批次备注（前端展示用）
  app.post('/api/admin/invite', async (c) => {
    const db = c.get('db') as D1b;
    const t = c.get('t');
    const body = await readJsonObject(c);
    const count = Math.trunc(Number(body.count ?? 1));
    if (!Number.isFinite(count) || count < 1 || count > INVITE_GEN_MAX) {
      throw new AppError(Code.VALIDATION_ERROR, t('admin.countInvalid'));
    }
    const note = String(body.note ?? '').trim().slice(0, 40);
    const codes = await generateCodes(db, { count, note, createdBy: await adminUidOf(c) }, nowSec());
    return ok(c, t('auth.inviteGenDone'), { data: { count: codes.length, codes } });
  });

  // 作废：只删未使用的码，已用码跳过并回告实际条数
  app.post('/api/admin/invite/void', async (c) => {
    const db = c.get('db') as D1b;
    const t = c.get('t');
    const body = await readJsonObject(c);
    const voided = await voidCodes(db, parseIds(body, t));
    return ok(c, t('auth.inviteVoidDone'), { data: { voided } });
  });

  return app;
}
