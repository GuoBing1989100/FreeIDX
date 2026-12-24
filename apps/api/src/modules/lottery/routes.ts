/**
 * 发现页抽奖轮盘前台路由（v16，迁移 0048）：
 *  GET  /api/lottery/state    活动配置 + 公开奖品（不含权重）+ 登录态今日次数/余额
 *  POST /api/lottery/draw     抽奖（登录；服务端权重随机 + 事务发放/发码，biz_key 幂等）
 *  GET  /api/lottery/records  我的中奖记录（分页）
 * 概率权重绝不随 state 下发，前端只拿到展示字段与转盘目标 index。
 */
import { Hono, type Context } from 'hono';
import { Code, type ApiKey } from '@freeidx/shared';
import { AppError, ok } from '../../middleware/envelope';
import { loadViewer } from '../../core/loaders';
import type { D1b } from '../../core/db';
import type { Cache } from '../../core/cache';
import { intParam, readJsonObject, type ReadEnv } from '../shared';
import {
  checkOpen,
  drawLottery,
  getConfig,
  listBigWins,
  listMyRecords,
  listPrizes,
  todayCount,
  type LotteryCore,
} from './core';

type Ctx = Context<ReadEnv>;
const nowSec = (): number => Math.floor(Date.now() / 1000);

async function requireUser(c: Ctx): Promise<{ core: LotteryCore; uid: number }> {
  const core: LotteryCore = { db: c.get('db') as D1b, cache: c.get('cache') as Cache };
  const v = await loadViewer(core.cache, core.db, c);
  if (v.uid <= 0) throw new AppError(Code.NOT_LOGIN, c.get('t')('common.pleaseLogin'));
  return { core, uid: v.uid };
}

/** GET /api/lottery/state —— 活动状态 + 奖品展示列表（游客可读，登录附加个人次数/余额） */
async function lotteryState(c: Ctx): Promise<Response> {
  const core: LotteryCore = { db: c.get('db') as D1b, cache: c.get('cache') as Cache };
  const cfg = await getConfig(core.db);
  const open = checkOpen(cfg, nowSec());
  const prizes = await listPrizes(core.db, true);
  const publicPrizes = prizes.map((p) => ({
    id: p.id,
    name: p.name,
    reward_type: p.reward_type,
    amount: p.amount,
    icon: p.icon,
    sort: p.sort,
    stock: p.stock,
  }));

  const v = await loadViewer(core.cache, core.db, c);
  let my: Record<string, unknown> | null = null;
  if (v.uid > 0) {
    const used = await todayCount(core.db, v.uid, nowSec());
    const u = await core.db
      .prepare<{ golds: number; credits: number; rmbs: number }>('SELECT golds,credits,rmbs FROM bbs_user WHERE uid = ?')
      .bind(v.uid)
      .first<{ golds: number; credits: number; rmbs: number }>();
    my = {
      today_count: used,
      remain: cfg.daily_limit > 0 ? Math.max(0, cfg.daily_limit - used) : -1,
      balances: {
        golds: Number(u?.golds ?? 0),
        credits: Number(u?.credits ?? 0),
        rmbs: Number(u?.rmbs ?? 0),
      },
    };
  }

  return ok(c, 'ok', {
    data: {
      config: {
        enabled: cfg.enabled,
        mode: cfg.mode,
        daily_limit: cfg.daily_limit,
        cost_credit_type: cfg.cost_credit_type,
        cost_amount: cfg.cost_amount,
        daily_start: cfg.daily_start,
        daily_end: cfg.daily_end,
        start_at: cfg.start_at,
        end_at: cfg.end_at,
        title: cfg.title,
        subtitle: cfg.subtitle,
        open: open.open,
        reason: open.reason ?? '',
      },
      prizes: publicPrizes,
      my,
    },
  });
}

/** POST /api/lottery/draw —— 抽奖 */
async function lotteryDraw(c: Ctx): Promise<Response> {
  const t = c.get('t');
  const { core, uid } = await requireUser(c);
  const body = await readJsonObject(c);
  let bizKey = String(body.biz_key ?? '').trim().slice(0, 64);
  if (!bizKey) bizKey = `L${nowSec().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

  const result = await drawLottery(core, uid, nowSec(), bizKey);
  if (!result.ok) throw new AppError(Code.VALIDATION_ERROR, t(result.reason as ApiKey));

  // 转盘目标下标：以公开奖品列表（sort,id 顺序）为准，前端据此旋转到对应扇区
  const prizes = await listPrizes(core.db, true);
  const index = Math.max(0, prizes.findIndex((p) => p.id === result.prize.id));

  return ok(c, t('lottery.drawDone'), {
    data: {
      prize: {
        id: result.prize.id,
        name: result.prize.name,
        reward_type: result.prize.reward_type,
        amount: result.prize.amount,
        icon: result.prize.icon,
      },
      index,
      record: {
        id: result.record.id,
        card_code: result.record.card_code,
        reward_amount: result.record.reward_amount,
        reward_type: result.record.reward_type,
        cost: result.record.cost,
        create_date: result.record.create_date,
      },
      balances: result.balances,
      today_count: result.todayCount,
      remain: result.remain,
    },
  });
}

/** GET /api/lottery/records —— 我的中奖记录 */
async function lotteryRecords(c: Ctx): Promise<Response> {
  const { core, uid } = await requireUser(c);
  const page = Math.max(1, intParam(c.req.query('page'), 1));
  const size = Math.min(50, Math.max(1, intParam(c.req.query('size'), 20)));
  const list = await listMyRecords(core.db, uid, size, (page - 1) * size);
  return ok(c, 'ok', { data: { list, page, size } });
}

/** GET /api/lottery/big-wins —— 公开大奖公示（游客可读，门槛/条数取活动配置，全发奖类型） */
async function lotteryBigWins(c: Ctx): Promise<Response> {
  const core: LotteryCore = { db: c.get('db') as D1b, cache: c.get('cache') as Cache };
  const cfg = await getConfig(core.db);
  const list = await listBigWins(core.db, cfg.big_win_threshold, cfg.big_win_limit);
  return ok(c, 'ok', { data: { list, threshold: cfg.big_win_threshold } });
}

export function lotteryRoutes(): Hono<ReadEnv> {
  const app = new Hono<ReadEnv>();
  app.get('/api/lottery/state', lotteryState);
  app.post('/api/lottery/draw', lotteryDraw);
  app.get('/api/lottery/records', lotteryRecords);
  app.get('/api/lottery/big-wins', lotteryBigWins);
  return app;
}
