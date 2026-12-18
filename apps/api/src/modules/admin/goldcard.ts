/**
 * 后台金币卡管理（v8，迁移 0047）：批量生成（10/20/50/100 档）/ 列表筛选 / 作废 / 删除。
 * 挂载于 adminGuard 之后（/api/admin/* 全局强制 gid=1）。与 VIP 卡（admin/payment.ts 的 /api/admin/cards）相互独立。
 */
import { Hono } from 'hono';
import { Code } from '@freeidx/shared';
import { AppError, ok } from '../../middleware/envelope';
import type { D1b } from '../../core/db';
import {
  GOLD_CARD_AMOUNTS,
  deleteGoldCards,
  generateGoldCards,
  listGoldCards,
  voidGoldCards,
} from '../goldcard/core';
import { intParam, readJsonObject, type ReadEnv } from '../shared';
import type { ApiT } from '../../core/i18n';

const nowSec = (): number => Math.floor(Date.now() / 1000);

/** 批量操作公共入参：ids 为非空数字数组（上限 200，与单次生成对齐） */
function parseGoldCardIds(body: Record<string, unknown>, t: ApiT): number[] {
  const raw = Array.isArray(body.ids) ? body.ids : [];
  const ids = [...new Set(raw.map((x) => Math.trunc(Number(x))).filter((x) => Number.isInteger(x) && x > 0))];
  if (!ids.length || ids.length > 200) throw new AppError(Code.VALIDATION_ERROR, t('admin.idsInvalid'));
  return ids;
}

export function adminGoldCardRoutes(): Hono<ReadEnv> {
  const app = new Hono<ReadEnv>();

  // 列表：批次/状态筛选 + 有界分页（无 total，前端用「返回条数===size」判断下一页）
  app.get('/api/admin/gold-cards', async (c) => {
    const db = c.get('db') as D1b;
    const batchNo = c.req.query('batch');
    const statusQ = c.req.query('status');
    let status: 0 | 1 | 2 | undefined;
    if (statusQ === '0' || statusQ === '1' || statusQ === '2') status = Number(statusQ) as 0 | 1 | 2;
    const size = Math.min(200, Math.max(1, intParam(c.req.query('size'), 50)));
    const page = Math.max(1, intParam(c.req.query('page'), 1));
    const list = await listGoldCards(db, { batchNo, status, limit: size, offset: (page - 1) * size });
    return ok(c, 'ok', { data: { list, page, size } });
  });

  // 批量生成：amount 必须是 10/20/50/100 白名单档位；明文卡密仅此一次回显
  app.post('/api/admin/gold-cards', async (c) => {
    const db = c.get('db') as D1b;
    const t = c.get('t');
    const body = await readJsonObject(c);
    const amount = Math.trunc(Number(body.amount ?? 0));
    if (!GOLD_CARD_AMOUNTS.includes(amount as (typeof GOLD_CARD_AMOUNTS)[number])) {
      throw new AppError(Code.VALIDATION_ERROR, t('common.paramError'));
    }
    const count = Math.trunc(Number(body.count ?? 1));
    if (!Number.isFinite(count) || count < 1 || count > 200) throw new AppError(Code.VALIDATION_ERROR, t('admin.countInvalid'));
    const expireDate = Math.trunc(Number(body.expire_date ?? 0)) || 0;
    const batchNo = String(body.batch_no ?? '').trim() || `G${nowSec().toString(36).toUpperCase()}`;
    const cards = await generateGoldCards(db, { amount, count, batchNo, expireDate }, nowSec());
    return ok(c, t('admin.cardGenDone'), { data: { batch_no: batchNo, count: cards.length, cards } });
  });

  // 作废：仅未使用卡可作废（status 0→2），已使用卡跳过并回告实际张数
  app.post('/api/admin/gold-cards/void', async (c) => {
    const db = c.get('db') as D1b;
    const t = c.get('t');
    const body = await readJsonObject(c);
    const ids = parseGoldCardIds(body, t);
    const voided = await voidGoldCards(db, ids, nowSec());
    return ok(c, t('admin.cardVoidDone'), { data: { voided } });
  });

  // 删除：仅未使用/已作废卡可删，已使用卡保留账目（SQL 条件跳过），回告实际张数
  app.post('/api/admin/gold-cards/delete', async (c) => {
    const db = c.get('db') as D1b;
    const t = c.get('t');
    const body = await readJsonObject(c);
    const ids = parseGoldCardIds(body, t);
    const deleted = await deleteGoldCards(db, ids);
    return ok(c, t('admin.cardDeleteDone'), { data: { deleted } });
  });

  return app;
}
