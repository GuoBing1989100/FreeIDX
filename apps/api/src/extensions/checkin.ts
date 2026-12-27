/**
 * checkin 每日签到插件：用户每日签到领奖励——经验/金币/狗币（tt_credits 三币种）+ VIP 会员天数，
 * 数值存 ext:checkin:config（后台「插件中心」可配，0=关闭该奖励），出厂 installed=1、enable=0。
 *  - 数据归插件独占（bbs_checkin 表 schema 归核心，见 migrations/0012_checkin.sql）；
 *    PK(uid, day) 幂等：重复签到 INSERT 冲突整批回滚，零副作用。
 *  - credits 走积分账本（铁律 §15.1：point_log 流水 reason='checkin'，幂等键 checkin:{uid}:{day}）；
 *    VIP 天数复用订单履约口径（core/order.ts fulfillOrder）：vip_expire_at = MAX(现值, now) + days*86400，不挂组。
 *  - bootstrap 只下发与访客无关部分（enabled + rewards）；viewer 相关状态（今日已签/累计天数）
 *    由 GET /api/checkin 提供（contributeBootstrap 无请求上下文，且游客 bootstrap 可被边缘缓存共享）。
 *  - API 路由在 modules/plugins/routes.ts（isEnabled 门控；契约③ registerRoute 只接管非 /api 路径）。
 */
import { RunLevel, type ExtSchema } from '@freeidx/shared';
import type { ExtensionApi, ExtensionModule } from '../core/extensions/registry';
import { loadSetting } from '../core/loaders';
import { loadExtConfig } from '../core/ext-store';
import { creditDeltaStmts, dayNo } from '../core/points';
import type { D1b, Stmt } from '../core/db';
import type { Cache } from '../core/cache';
import { L } from '../core/i18n';

const CHECKIN_EXT_ID = 'checkin';

/** 后台配置表单 schema：四个数值字段（ExtFieldType 无数字控件，text + 服务端 Number 解析），键名与 ext:checkin:config 一一对应（勿改名） */
const CHECKIN_SCHEMA: ExtSchema = {
  brief: L('每日签到：用户每日签到领奖励，支持经验/金币/狗币/VIP 会员天数，数值可配，0=关闭该奖励。', '每日簽到：使用者每日簽到領獎勵，支援經驗/金幣/狗幣/VIP 會員天數，數值可配，0=關閉該獎勵。'),
  intro: L('启用后首页右侧栏出现「每日签到」卡片。下方奖励数值全部可选，0 表示不发放；签到按天幂等，重复点击不会重复发放。VIP 天数从 max(当前到期时间, 现在) 起算，未过期会员自动叠加。', '啟用後首頁右側欄出現「每日簽到」卡片。下方獎勵數值全部可選，0 表示不發放；簽到按天冪等，重複點擊不會重複發放。VIP 天數從 max(目前到期時間, 現在) 起算，未過期會員自動疊加。'),
  fields: [
    {
      key: 'exp',
      type: 'text',
      label: L('经验奖励（积分）', '經驗獎勵（積分）'),
      placeholder: L('如 5，0=不发放', '如 5，0=不發放'),
      help: L('每次签到发放的经验值（bbs_user.credits，走 point_log 流水），影响用户组自动升级。', '每次簽到發放的經驗值（bbs_user.credits，走 point_log 流水），影響使用者組自動升級。'),
    },
    {
      key: 'gold',
      type: 'text',
      label: L('金币奖励', '金幣獎勵'),
      placeholder: L('如 10，0=不发放', '如 10，0=不發放'),
      help: L('每次签到发放的金币（bbs_user.golds），无流水账本。', '每次簽到發放的金幣（bbs_user.golds），無流水帳本。'),
    },
    {
      key: 'rmb',
      type: 'text',
      label: L('狗币奖励（分）', '狗幣獎勵（分）'),
      placeholder: L('如 100，0=不发放', '如 100，0=不發放'),
      help: L('每次签到发放的狗币，最小单位为分（bbs_user.rmbs），无流水账本。', '每次簽到發放的狗幣，最小單位為分（bbs_user.rmbs），無流水帳本。'),
    },
    {
      key: 'vipDays',
      type: 'text',
      label: L('会员天数奖励', '會員天數獎勵'),
      placeholder: L('如 1，0=不发放', '如 1，0=不發放'),
      help: L('每次签到延长的 VIP 天数（bbs_user.vip_expire_at），享有会员权益（如附件免费下载）；不挂会员用户组。', '每次簽到延長的 VIP 天數（bbs_user.vip_expire_at），享有會員權益（如附件免費下載）；不掛會員使用者組。'),
    },
  ],
};

interface CheckinRewards {
  exp: number;
  gold: number;
  rmb: number;
  vipDays: number;
}

/** 配置 → 非负整数奖励（非法/缺省按 0=关闭） */
function parseCheckinRewards(config: Record<string, unknown>): CheckinRewards {
  const int = (v: unknown): number => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  };
  return { exp: int(config.exp), gold: int(config.gold), rmb: int(config.rmb), vipDays: int(config.vipDays) };
}

/** 读奖励配置（ext:checkin:config，三层缓存读穿） */
export function loadCheckinRewards(cache: Cache, db: D1b): Promise<CheckinRewards> {
  return loadExtConfig(cache, db, CHECKIN_EXT_ID).then(parseCheckinRewards);
}

/** 本周签到概览（UTC 周，索引 0=周一 … 6=周日）：todayIndex 供前台高亮今天，week 为七天签到标记 */
interface CheckinWeek {
  todayIndex: number;
  week: boolean[];
}

/** 日序号 → 星期下标（0=周一；1970-01-01 为周四，故偏移 +3） */
function weekIndex(day: number): number {
  return (day + 3) % 7;
}

/** 游客/未登录的空白周态（今天仍照常高亮） */
export function emptyWeek(day = dayNo(Math.floor(Date.now() / 1000))): CheckinWeek {
  return { todayIndex: weekIndex(day), week: Array.from({ length: 7 }, () => false) };
}

/** 本周（周一~周日）签到标记：与 dayNo/签到日键同一 UTC 口径 */
async function checkinWeek(db: D1b, uid: number): Promise<CheckinWeek> {
  const day = dayNo(Math.floor(Date.now() / 1000));
  const todayIndex = weekIndex(day);
  const monday = day - todayIndex;
  const rows = await db
    .prepare<{ day: number }>('SELECT day FROM bbs_checkin WHERE uid = ? AND day >= ? AND day < ?')
    .bind(uid, monday, monday + 7)
    .all();
  const week = Array.from({ length: 7 }, () => false);
  for (const r of rows.results) week[Number(r.day) - monday] = true;
  return { todayIndex, week };
}

/** 签到状态（viewer 相关）：今日是否已签 + 累计签到天数 + 本周七天标记 */
export async function checkinStatus(db: D1b, uid: number): Promise<{ checked: boolean; days: number } & CheckinWeek> {
  const day = dayNo(Math.floor(Date.now() / 1000));
  const [today, total, week] = await Promise.all([
    db.prepare<{ uid: number }>('SELECT uid FROM bbs_checkin WHERE uid = ? AND day = ?').bind(uid, day).first<{ uid: number }>(),
    db.prepare<{ c: number }>('SELECT COUNT(*) AS c FROM bbs_checkin WHERE uid = ?').bind(uid).first<{ c: number }>(),
    checkinWeek(db, uid),
  ]);
  return { checked: !!today, days: Number(total?.c ?? 0), ...week };
}

/** 今日签到者列表：卡头「今日共 N 人签到」+ 签到者头像/昵称/时间/金币，≤10 条按时间倒序 */
interface CheckinTodayUser {
  uid: number;
  username: string;
  avatar: number;
  /** 本次签到发放的金币数（bbs_checkin.gold，0=该奖励未开启，前端不显示徽章） */
  gold: number;
  createDate: number;
}

export async function checkinToday(db: D1b, limit = 10): Promise<{ todayCount: number; todayUsers: CheckinTodayUser[] }> {
  const day = dayNo(Math.floor(Date.now() / 1000));
  const [cnt, rows] = await Promise.all([
    db.prepare<{ c: number }>('SELECT COUNT(*) AS c FROM bbs_checkin WHERE day = ?').bind(day).first<{ c: number }>(),
    db
      .prepare<{ uid: number; username: string; avatar: number; gold: number; create_date: number }>(
        'SELECT c.uid,u.username,u.avatar,c.gold,c.create_date FROM bbs_checkin c JOIN bbs_user u ON u.uid = c.uid WHERE c.day = ? ORDER BY c.create_date DESC LIMIT ?',
      )
      .bind(day, limit)
      .all(),
  ]);
  return {
    todayCount: Number(cnt?.c ?? 0),
    todayUsers: rows.results.map((r) => ({
      uid: r.uid,
      username: r.username,
      avatar: r.avatar,
      gold: Number(r.gold ?? 0),
      createDate: Number(r.create_date ?? 0),
    })),
  };
}

/**
 * 执行签到（单批 DB.batch() 事务）：INSERT 签到记录 + 三币种入账 + VIP 延期，全部同批原子生效。
 * bbs_checkin PK / bbs_point_log biz_key 任一唯一冲突 → 'already'（今日已签，整批回滚幂等跳过）。
 */
export async function doCheckin(
  core: { db: D1b; cache: Cache },
  uid: number,
): Promise<{ granted: CheckinRewards } | 'already'> {
  const ts = Math.floor(Date.now() / 1000);
  const day = dayNo(ts);
  const rewards = await loadCheckinRewards(core.cache, core.db);
  const stmts: Stmt[] = [
    core.db
      .prepare('INSERT INTO bbs_checkin (uid, day, exp, gold, rmb, vip_days, create_date) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(uid, day, rewards.exp, rewards.gold, rewards.rmb, rewards.vipDays, ts),
  ];
  // credits 必须留 point_log 流水（铁律 §15.1）；golds/rmbs 仅余额直加
  stmts.push(
    ...creditDeltaStmts(core, { uid, creditType: 1, change: rewards.exp, reason: 'checkin', bizKey: `checkin:${uid}:${day}`, ts }),
  );
  if (rewards.gold > 0) {
    stmts.push(...creditDeltaStmts(core, { uid, creditType: 2, change: rewards.gold, reason: 'checkin', bizKey: `checkin:${uid}:${day}:gold`, ts }));
  }
  if (rewards.rmb > 0) {
    stmts.push(...creditDeltaStmts(core, { uid, creditType: 3, change: rewards.rmb, reason: 'checkin', bizKey: `checkin:${uid}:${day}:rmb`, ts }));
  }
  if (rewards.vipDays > 0) {
    // 与订单履约同口径：未过期用户叠加、过期/无会员用户从当下起算
    stmts.push(
      core.db.prepare('UPDATE bbs_user SET vip_expire_at = MAX(vip_expire_at, ?) + ? WHERE uid = ?').bind(ts, rewards.vipDays * 86400, uid) as unknown as Stmt,
    );
  }
  try {
    await core.db.batch(stmts);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/UNIQUE constraint failed: (bbs_checkin|bbs_point_log)/i.test(msg)) return 'already';
    throw e;
  }
  if (rewards.vipDays > 0) await core.cache.del(`user:${uid}`);
  return { granted: rewards };
}

export const checkinPlugin: ExtensionModule = {
  manifest: {
    id: CHECKIN_EXT_ID,
    name: L('每日签到', '每日簽到'),
    version: '1.0.0',
    installed: 1,
    enable: 0, // 出厂停用：后台「插件中心」启用并配置奖励后生效（与 ads 一致）
    capabilities: { rewards: ['exp', 'gold', 'rmb', 'vipDays'] },
  },
  schema: CHECKIN_SCHEMA,
  setup(api: ExtensionApi) {
    // 契约 ⑦：启用标记 + 奖励配置随核心 bootstrap 一次下发（与访客无关，可安全随游客边缘缓存共享）
    api.contributeBootstrap(async (ext) => {
      const ctx = api.ctx;
      if (!ctx) return;
      const { db, cache } = ctx as { db: D1b; cache: Cache };
      // runlevel 关站短路（§17.4 同 ads）：签到入口随站点关闭自动收起
      const setting = await loadSetting(cache, db);
      if (setting.runlevel <= RunLevel.CLOSED_SITE) return;
      ext['checkin'] = { enabled: true, rewards: await loadCheckinRewards(cache, db) };
    });
  },
};
