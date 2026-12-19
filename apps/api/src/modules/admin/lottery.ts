/**
 * 后台抽奖轮盘管理（v16，迁移 0048），挂载于 adminGuard 之后（/api/admin/* 全局强制 gid=1）。
 *  - GET/PUT /api/admin/lottery/config   活动配置（开关/模式/次数/消耗/时间窗/文案）
 *  - GET/POST /api/admin/lottery/prizes  奖品列表（含权重/库存/累计中奖）/ 新增
 *  - PUT/DELETE /api/admin/lottery/prizes/:id  编辑 / 删除
 *  - GET /api/admin/lottery/records      全部中奖记录（uid/prize_id 筛选 + 分页）
 */
import { Hono } from 'hono';
import { Code, type ApiKey } from '@freeidx/shared';
import { AppError, ok } from '../../middleware/envelope';
import type { D1b } from '../../core/db';
import { intParam, readJsonObject, type ReadEnv } from '../shared';
import {
  createPrize,
  deletePrize,
  getConfig,
  listAllRecords,
  listPrizes,
  saveConfig,
  updatePrize,
  validatePrizeInput,
} from '../lottery/core';

const nowSec = (): number => Math.floor(Date.now() / 1000);

export function adminLotteryRoutes(): Hono<ReadEnv> {
  const app = new Hono<ReadEnv>();

  // 配置读取
  app.get('/api/admin/lottery/config', async (c) => {
    const db = c.get('db') as D1b;
    return ok(c, 'ok', { data: await getConfig(db) });
  });

  // 配置保存（白名单校验在 saveConfig 内）
  app.put('/api/admin/lottery/config', async (c) => {
    const db = c.get('db') as D1b;
    const body = await readJsonObject(c);
    const cfg = await saveConfig(db, body, nowSec());
    return ok(c, 'ok', { data: cfg });
  });

  // 奖品列表（后台含 weight/stock/win_count 全字段）
  app.get('/api/admin/lottery/prizes', async (c) => {
    const db = c.get('db') as D1b;
    const list = await listPrizes(db, false);
    return ok(c, 'ok', { data: { list } });
  });

  // 新增奖品
  app.post('/api/admin/lottery/prizes', async (c) => {
    const db = c.get('db') as D1b;
    const t = c.get('t');
    const body = await readJsonObject(c);
    const err = validatePrizeInput(body);
    if (err) throw new AppError(Code.VALIDATION_ERROR, t(err as ApiKey));
    const prize = await createPrize(db, body, nowSec());
    return ok(c, 'ok', { data: prize });
  });

  // 编辑奖品
  app.put('/api/admin/lottery/prizes/:id', async (c) => {
    const db = c.get('db') as D1b;
    const t = c.get('t');
    const id = intParam(c.req.param('id'));
    if (id <= 0) throw new AppError(Code.VALIDATION_ERROR, t('common.paramError'));
    const body = await readJsonObject(c);
    const err = validatePrizeInput(body);
    if (err) throw new AppError(Code.VALIDATION_ERROR, t(err as ApiKey));
    const changes = await updatePrize(db, id, body);
    if (changes <= 0) throw new AppError(Code.NOT_FOUND, t('lottery.prizeNotFound'));
    return ok(c, 'ok', { data: { id } });
  });

  // 删除奖品（历史中奖记录保留 prize_name 快照，不受影响）
  app.delete('/api/admin/lottery/prizes/:id', async (c) => {
    const db = c.get('db') as D1b;
    const id = intParam(c.req.param('id'));
    if (id <= 0) throw new AppError(Code.VALIDATION_ERROR, c.get('t')('common.paramError'));
    const deleted = await deletePrize(db, id);
    return ok(c, 'ok', { data: { deleted } });
  });

  // 全部中奖记录（uid / prize_id 筛选 + 有界分页）
  app.get('/api/admin/lottery/records', async (c) => {
    const db = c.get('db') as D1b;
    const uid = intParam(c.req.query('uid'));
    const prizeId = intParam(c.req.query('prize_id'));
    const size = Math.min(200, Math.max(1, intParam(c.req.query('size'), 50)));
    const page = Math.max(1, intParam(c.req.query('page'), 1));
    const list = await listAllRecords(db, { uid, prizeId, limit: size, offset: (page - 1) * size });
    return ok(c, 'ok', { data: { list, page, size } });
  });

  return app;
}
