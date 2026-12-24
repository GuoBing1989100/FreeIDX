/**
 * v16 发现页抽奖轮盘单测：
 *  - 纯函数：checkOpen（永久/每日跨零点/限时起止）、dayStartCST（UTC+8 日界）、
 *    pickWeighted（权重归一 + 库存/启用过滤）、validatePrizeInput（各类型校验）
 *  - drawLottery 事务集成（fakeD1Sql）：金币入账、金币卡发卡、停用/无奖品/次数/余额闸门、biz_key 幂等回查
 *  - 路由：GET /api/lottery/state 游客公开且不下发 weight、GET records 未登录 NOT_LOGIN、后台 adminGuard 403
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/index';
import { Code } from '@freeidx/shared';
import { Cache, l0Clear } from '../src/core/cache';
import { D1b } from '../src/core/db';
import {
  checkOpen,
  dayStartCST,
  drawLottery,
  listBigWins,
  pickWeighted,
  validatePrizeInput,
  DEFAULT_CONFIG,
  type LotteryCore,
  type LotteryPrize,
} from '../src/modules/lottery/core';
import { fakeD1Sql, fakeKv, type SqlRule } from './helpers/fake-d1';

function makeCore(rules: SqlRule[]) {
  const { db, calls } = fakeD1Sql(rules);
  const d1b = new D1b(db as never);
  const cache = new Cache({ DB: db, CACHE: fakeKv(), SITE_URL: '' } as never, d1b);
  return { core: { db: d1b, cache } as LotteryCore, calls };
}

const cfg = (over: Record<string, unknown> = {}) => ({ ...DEFAULT_CONFIG, ...over });
const prize = (over: Partial<LotteryPrize> = {}): LotteryPrize => ({
  id: 1,
  name: '金币奖',
  reward_type: 1,
  amount: 5,
  weight: 100,
  icon: '',
  sort: 0,
  enabled: 1,
  stock: -1,
  win_count: 0,
  create_date: 1700000000,
  ...over,
});

const COUNT_RECORD = /SELECT COUNT\(\*\) AS c FROM bbs_lottery_record WHERE uid = \? AND create_date >= \?/;
const CONFIG_SQL = /FROM bbs_lottery_config WHERE id = 1/;
const PRIZES_SQL = /FROM bbs_lottery_prize[\s\S]*?WHERE enabled = 1/;
const RECORD_INSERT = /INSERT INTO bbs_lottery_record/;
const GOLDS_UPDATE = /UPDATE bbs_user SET golds = ROUND\(golds \+ \?, 1\)/;
const CARD_INSERT = /INSERT INTO bbs_gold_card/;
const PRIZE_STOCK = /UPDATE bbs_lottery_prize SET win_count/;
const RECORD_BY_BIZ = /SELECT \* FROM bbs_lottery_record WHERE uid = \? AND biz_key = \?/;
const BALANCES = /SELECT golds,credits,rmbs FROM bbs_user WHERE uid = \?/;
const COST_BALANCE = /SELECT (golds|rmbs) AS v FROM bbs_user WHERE uid = \?/;

const CACHE_RULES: SqlRule[] = [
  { test: /SELECT v FROM bbs_cache/, first: null },
  { test: /REPLACE INTO bbs_cache/, rows: [] },
  { test: /DELETE FROM bbs_cache/, rows: [] },
];

beforeEach(() => l0Clear());

describe('checkOpen 开放窗口', () => {
  it('停用 → disabled；永久模式启用 → open', () => {
    expect(checkOpen(cfg({ enabled: 0, mode: 0 }), 1700000000)).toEqual({ open: false, reason: 'lottery.disabled' });
    expect(checkOpen(cfg({ enabled: 1, mode: 0 }), 1700000000).open).toBe(true);
  });

  it('每日时段：全天窗 open；22:00-02:00 跨零点，夜间/凌晨 open、中午 closedWindow', () => {
    const allDay = cfg({ enabled: 1, mode: 1, daily_start: 0, daily_end: 86400 });
    expect(checkOpen(allDay, 1700000000).open).toBe(true);

    const night = cfg({ enabled: 1, mode: 1, daily_start: 22 * 3600, daily_end: 2 * 3600 });
    // 北京 23:00（sec=82800 → ts=54000）
    expect(checkOpen(night, 54000).open).toBe(true);
    // 北京 01:00（sec=3600 → ts=61200）
    expect(checkOpen(night, 61200).open).toBe(true);
    // 北京 12:00（sec=43200 → ts=14400）
    const noon = checkOpen(night, 14400);
    expect(noon.open).toBe(false);
    expect(noon.reason).toBe('lottery.closedWindow');
  });

  it('限时模式：未开始 notStarted / 进行中 open / 已结束 ended', () => {
    const timed = cfg({ enabled: 1, mode: 2, start_at: 1000, end_at: 2000 });
    expect(checkOpen(timed, 500).reason).toBe('lottery.notStarted');
    expect(checkOpen(timed, 1500).open).toBe(true);
    expect(checkOpen(timed, 2500).reason).toBe('lottery.ended');
    // 无结束时间 → 开始后一直开放
    expect(checkOpen(cfg({ enabled: 1, mode: 2, start_at: 1000, end_at: 0 }), 9999).open).toBe(true);
  });
});

describe('dayStartCST 北京时间日界', () => {
  it('返回 UTC+8 当日 0 点，相邻两日相差 86400', () => {
    const t = 1700000000;
    const d0 = dayStartCST(t);
    expect(new Date(d0 * 1000).getUTCHours()).toBe(16); // 北京 00:00 = UTC 16:00
    expect(dayStartCST(t + 86400) - d0).toBe(86400);
  });
});

describe('pickWeighted 服务端权重随机', () => {
  it('空池 / 全停用 / weight=0 / 库存耗尽 → null', () => {
    expect(pickWeighted([])).toBeNull();
    expect(pickWeighted([prize({ enabled: 0 })])).toBeNull();
    expect(pickWeighted([prize({ weight: 0 })])).toBeNull();
    expect(pickWeighted([prize({ stock: 0 })])).toBeNull();
  });

  it('固定随机数按权重归一选中（100/100）', () => {
    const a = prize({ id: 1, weight: 100 });
    const b = prize({ id: 2, weight: 100 });
    expect(pickWeighted([a, b], () => 0.01)?.id).toBe(1);
    expect(pickWeighted([a, b], () => 0.99)?.id).toBe(2);
  });

  it('库存为 0 的奖品被排除，无限库存保留', () => {
    const soldOut = prize({ id: 1, weight: 100, stock: 0 });
    const infinite = prize({ id: 2, weight: 100, stock: -1 });
    expect(pickWeighted([soldOut, infinite], () => 0)?.id).toBe(2);
  });
});

describe('validatePrizeInput 奖品入参校验', () => {
  it('名称必填与长度', () => {
    expect(validatePrizeInput({ name: '', reward_type: 1, amount: 1, weight: 1 })).toBe('lottery.prizeNameRequired');
    expect(validatePrizeInput({ name: 'x'.repeat(31), reward_type: 1, amount: 1, weight: 1 })).toBe('lottery.prizeNameTooLong');
  });

  it('谢谢参与(type=0) 数额必须为 0；金币/经验需正数', () => {
    expect(validatePrizeInput({ name: '谢谢', reward_type: 0, amount: 5, weight: 1 })).toBe('lottery.prizeAmountInvalid');
    expect(validatePrizeInput({ name: '谢谢', reward_type: 0, amount: 0, weight: 1 })).toBeNull();
    expect(validatePrizeInput({ name: '金币', reward_type: 1, amount: 0, weight: 1 })).toBe('lottery.prizeAmountInvalid');
    expect(validatePrizeInput({ name: '金币', reward_type: 1, amount: 1.5, weight: 1 })).toBeNull();
  });

  it('狗币(type=3) 必须整数分；金币卡(type=4) 面额白名单 10/20/50/100', () => {
    expect(validatePrizeInput({ name: '狗币', reward_type: 3, amount: 1.5, weight: 1 })).toBe('lottery.rmbAmountInteger');
    expect(validatePrizeInput({ name: '狗币', reward_type: 3, amount: 100, weight: 1 })).toBeNull();
    expect(validatePrizeInput({ name: '卡', reward_type: 4, amount: 15, weight: 1 })).toBe('lottery.goldCardAmountInvalid');
    for (const amt of [10, 20, 50, 100]) {
      expect(validatePrizeInput({ name: '卡', reward_type: 4, amount: amt, weight: 1 })).toBeNull();
    }
  });

  it('权重/库存范围与非法类型', () => {
    expect(validatePrizeInput({ name: 'p', reward_type: 1, amount: 1, weight: 0 })).toBe('lottery.weightInvalid');
    expect(validatePrizeInput({ name: 'p', reward_type: 1, amount: 1, weight: 100001 })).toBe('lottery.weightInvalid');
    expect(validatePrizeInput({ name: 'p', reward_type: 1, amount: 1, weight: 1, stock: -2 })).toBe('lottery.stockInvalid');
    expect(validatePrizeInput({ name: 'p', reward_type: 1, amount: 1, weight: 1, stock: 1000001 })).toBe('lottery.stockInvalid');
    expect(validatePrizeInput({ name: 'p', reward_type: 9, amount: 1, weight: 1 })).toBe('lottery.prizeTypeInvalid');
  });
});

describe('drawLottery 事务集成（fakeD1Sql）', () => {
  it('停用 → disabled，且不查奖品/流水', async () => {
    const { core, calls } = makeCore([{ test: CONFIG_SQL, first: cfg({ enabled: 0 }) }]);
    const res = await drawLottery(core, 7, 1700000000, 'k-off');
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe('lottery.disabled');
    expect(calls.length).toBe(1);
  });

  it('无启用奖品 → noPrize', async () => {
    const { core } = makeCore([
      { test: CONFIG_SQL, first: cfg({ enabled: 1, mode: 0 }) },
      { test: PRIZES_SQL, rows: [] },
    ]);
    const res = await drawLottery(core, 7, 1700000000, 'k-empty');
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe('lottery.noPrize');
  });

  it('当日次数用尽 → dailyLimit（不发起写入）', async () => {
    const { core, calls } = makeCore([
      { test: CONFIG_SQL, first: cfg({ enabled: 1, mode: 0, daily_limit: 1 }) },
      { test: PRIZES_SQL, rows: [prize()] },
      { test: COUNT_RECORD, first: { c: 1 } },
    ]);
    const res = await drawLottery(core, 7, 1700000000, 'k-limit');
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe('lottery.dailyLimit');
    expect(calls.some((c) => RECORD_INSERT.test(c.sql))).toBe(false);
  });

  it('金币消耗余额不足 → credits.insufficient', async () => {
    const { core } = makeCore([
      { test: CONFIG_SQL, first: cfg({ enabled: 1, mode: 0, daily_limit: 0, cost_credit_type: 2, cost_amount: 10 }) },
      { test: PRIZES_SQL, rows: [prize()] },
      { test: COUNT_RECORD, first: { c: 0 } },
      { test: COST_BALANCE, first: { v: 2 } },
    ]);
    const res = await drawLottery(core, 7, 1700000000, 'k-poor');
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe('credits.insufficient');
  });

  it('金币中奖：record 插入 + golds ROUND 入账 + 库存累计，返回余额与剩余次数', async () => {
    let countCalls = 0;
    let bizCalls = 0;
    const { core, calls } = makeCore([
      { test: CONFIG_SQL, first: cfg({ enabled: 1, mode: 0, daily_limit: 1, cost_amount: 0 }) },
      { test: PRIZES_SQL, rows: [prize({ reward_type: 1, amount: 5 })] },
      {
        test: COUNT_RECORD,
        first: () => {
          countCalls += 1;
          return { c: countCalls === 1 ? 0 : 1 };
        },
      },
      { test: RECORD_INSERT, changes: 1 },
      { test: GOLDS_UPDATE, changes: 1 },
      { test: PRIZE_STOCK, changes: 1 },
      {
        test: RECORD_BY_BIZ,
        first: () => {
          bizCalls += 1;
          return bizCalls === 1
            ? null
            : { id: 99, uid: 7, prize_id: 1, prize_name: '金币奖', reward_type: 1, reward_amount: 5, card_code: '', cost: 0, biz_key: 'k1', create_date: 1700000000 };
        },
      },
      { test: BALANCES, first: { golds: 15, credits: 3, rmbs: 0 } },
      ...CACHE_RULES,
    ]);
    const res = await drawLottery(core, 7, 1700000000, 'k1');
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.record.biz_key).toBe('k1');
      expect(res.balances.golds).toBe(15);
      expect(res.remain).toBe(0);
    }
    expect(calls.some((c) => RECORD_INSERT.test(c.sql))).toBe(true);
    expect(calls.some((c) => GOLDS_UPDATE.test(c.sql))).toBe(true);
    expect(calls.some((c) => PRIZE_STOCK.test(c.sql))).toBe(true);
  });

  it('金币卡中奖：生成卡密并写入 bbs_gold_card（不自动兑换）', async () => {
    let countCalls = 0;
    let bizCalls = 0;
    const { core, calls } = makeCore([
      { test: CONFIG_SQL, first: cfg({ enabled: 1, mode: 0, daily_limit: 1 }) },
      { test: PRIZES_SQL, rows: [prize({ reward_type: 4, amount: 20 })] },
      {
        test: COUNT_RECORD,
        first: () => {
          countCalls += 1;
          return { c: countCalls === 1 ? 0 : 1 };
        },
      },
      { test: RECORD_INSERT, changes: 1 },
      { test: CARD_INSERT, changes: 1 },
      { test: PRIZE_STOCK, changes: 1 },
      {
        test: RECORD_BY_BIZ,
        first: () => {
          bizCalls += 1;
          return bizCalls === 1
            ? null
            : { id: 100, uid: 7, prize_id: 1, prize_name: '20金币卡', reward_type: 4, reward_amount: 20, card_code: 'GTEST-AAAA-BBBB', cost: 0, biz_key: 'k-card', create_date: 1700000000 };
        },
      },
      { test: BALANCES, first: { golds: 0, credits: 0, rmbs: 0 } },
      ...CACHE_RULES,
    ]);
    const res = await drawLottery(core, 7, 1700000000, 'k-card');
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.record.reward_type).toBe(4);
      expect(res.record.card_code).toMatch(/^G[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    }
    expect(calls.some((c) => CARD_INSERT.test(c.sql))).toBe(true);
  });

  it('biz_key 幂等：入口预检命中已存在流水 → 原样返回，不发起任何写入', async () => {
    const { core, calls } = makeCore([
      { test: CONFIG_SQL, first: cfg({ enabled: 1, mode: 0, daily_limit: 1 }) },
      { test: PRIZES_SQL, rows: [prize({ reward_type: 1, amount: 5 })] },
      { test: COUNT_RECORD, first: { c: 0 } },
      {
        test: RECORD_BY_BIZ,
        first: { id: 99, uid: 7, prize_id: 1, prize_name: '金币奖', reward_type: 1, reward_amount: 5, card_code: '', cost: 0, biz_key: 'k-dup', create_date: 1700000000 },
      },
      { test: /FROM bbs_lottery_prize WHERE id = \?/, first: prize({ id: 1, reward_type: 1, amount: 5 }) },
      { test: BALANCES, first: { golds: 15, credits: 3, rmbs: 0 } },
      ...CACHE_RULES,
    ]);
    const res = await drawLottery(core, 7, 1700000000, 'k-dup');
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.record.id).toBe(99);
    expect(calls.some((c) => RECORD_INSERT.test(c.sql))).toBe(false);
    expect(calls.some((c) => GOLDS_UPDATE.test(c.sql))).toBe(false);
    expect(calls.some((c) => PRIZE_STOCK.test(c.sql))).toBe(false);
  });
});

describe('抽奖路由鉴权与公开字段', () => {
  const baseRules: SqlRule[] = [
    { test: /SELECT v FROM bbs_kv WHERE k = \?/, first: { v: JSON.stringify({ runlevel: 5, sitename: 'S', lang: 'zh-cn' }) } },
    ...CACHE_RULES,
  ];
  function envOf(rules: SqlRule[]) {
    const { db } = fakeD1Sql(rules);
    return { DB: db, CACHE: fakeKv(), FILES: {}, SITE_URL: 'http://localhost' } as never;
  }

  it('GET /api/lottery/state 游客可读，奖品不下发 weight', async () => {
    const rules = [
      ...baseRules,
      { test: CONFIG_SQL, first: cfg({ enabled: 1, mode: 0 }) },
      {
        test: PRIZES_SQL,
        rows: [{ id: 1, name: 'P', reward_type: 1, amount: 1, icon: '', sort: 0, stock: -1, weight: 99, enabled: 1 }],
      },
    ];
    const res = await app.request('/api/lottery/state', {}, envOf(rules));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { code: number; data: { config: { enabled: number }; prizes: Record<string, unknown>[] } };
    expect(body.code).toBe(0);
    expect(body.data.config.enabled).toBe(1);
    expect(body.data.prizes[0]).not.toHaveProperty('weight');
  });

  it('GET /api/lottery/records 未登录 → NOT_LOGIN', async () => {
    const res = await app.request('/api/lottery/records', {}, envOf(baseRules));
    const body = (await res.json()) as { code: number };
    expect(body.code).toBe(Code.NOT_LOGIN);
  });

  it('GET /api/admin/lottery/config 无 admin_at → 403 NO_PERMISSION', async () => {
    const res = await app.request('/api/admin/lottery/config', {}, envOf(baseRules));
    expect(res.status).toBe(403);
    const body = (await res.json()) as { code: number };
    expect(body.code).toBe(Code.NO_PERMISSION);
  });

  it('GET /api/lottery/big-wins 游客可读，返回大奖榜与配置门槛', async () => {
    const rules = [
      ...baseRules,
      { test: CONFIG_SQL, first: cfg({ big_win_threshold: 50, big_win_limit: 10 }) },
      {
        test: /FROM bbs_lottery_record r/,
        rows: [{ id: 1, uid: 10, username: 'A', avatar: 0, prize_name: '金币', reward_type: 1, reward_amount: 100, create_date: 1700000000 }],
      },
    ];
    const res = await app.request('/api/lottery/big-wins', {}, envOf(rules));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { code: number; data: { list: Record<string, unknown>[]; threshold: number } };
    expect(body.code).toBe(0);
    expect(body.data.threshold).toBe(50);
    const [first] = body.data.list;
    expect(first?.username).toBe('A');
    expect(first?.reward_type).toBe(1);
  });
});

describe('listBigWins 公开大奖榜（v23；v24 全类型可配门槛）', () => {
  it('透传达标中奖条目（昵称/类型/数额/时间），非金币类型一并返回', async () => {
    const rows = [
      { id: 1, uid: 10, username: 'A', avatar: 0, prize_name: '100金币', reward_type: 1, reward_amount: 100, create_date: 1700000000 },
      { id: 2, uid: 11, username: 'B', avatar: 0, prize_name: '50金币卡', reward_type: 4, reward_amount: 50, create_date: 1700000001 },
    ];
    const { core } = makeCore([{ test: /FROM bbs_lottery_record r/, rows }]);
    const list = await listBigWins(core.db, 50, 10);
    expect(list).toHaveLength(2);
    const [first, second] = list;
    expect(first?.username).toBe('A');
    expect(first?.reward_type).toBe(1);
    expect(first?.reward_amount).toBe(100);
    expect(second?.reward_type).toBe(4);
    expect(second?.reward_amount).toBe(50);
  });
});
