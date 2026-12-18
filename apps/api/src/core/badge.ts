/**
 * 徽章系统核心（0042）：
 *  - bbs_badge 定义（后台 CRUD）：kind='exp' 经验成长链（按 need_exp 自动授予）/ 'manual' 手动自制；
 *    is_default=1 注册即得（读时兜底补发给老用户）。
 *  - bbs_user_badge 用户关联：PK(uid,badge_id) 幂等，source=register/exp/admin。
 *  - 经验链保留每一档（徽章墙），侧栏/帖子/楼层旁只展示 level 最高的一枚（topBadgeOf）。
 *  - 自动同步采用「读时懒补偿」：bootstrap / 公开主页 / 作者批量附加时按当前 credits 幂等补授，
 *    不侵入积分写事务，覆盖签到/发帖/后台调整/回扣等所有经验来源。
 */
import type { D1b, Stmt } from './db';

export interface BadgeDef {
  badgeId: number;
  name: string;
  icon: string;
  color: string;
  level: number;
  needExp: number;
  /** 金币勋章（kind='gold'）的金币阈值；经验徽章为 0 */
  needGold: number;
  description: string;
  /** exp=经验成长链；gold=金币军职勋章链；manual=管理员手动自制 */
  kind: 'exp' | 'gold' | 'manual';
  isDefault: number;
  sort: number;
  enabled: number;
  createDate: number;
}

export interface BadgeView {
  badgeId: number;
  name: string;
  icon: string;
  color: string;
  level: number;
  kind: string;
  description: string;
  source: string;
  obtainDate: number;
}

export interface MedalProgress {
  /** 当前金币余额 */
  currentGold: number;
  /** 当前最高军职勋章（无则 null） */
  top: BadgeView | null;
  /** 下一枚未达成的金币勋章（无则 null） */
  next: BadgeDef | null;
  /** 距下一枚勋章还差多少金币 */
  needGold: number;
}

export interface BadgeProgress {
  /** 当前经验值 */
  currentExp: number;
  /** 当前最高徽章档位（无徽章为 0） */
  currentLevel: number;
  /** 当前展示徽章（level 最高） */
  top: BadgeView | null;
  /** 下一个未达成的经验链徽章（无则 null） */
  next: BadgeDef | null;
  /** 距下一档还差多少经验（next 存在时） */
  needExp: number;
}

const now = () => Math.floor(Date.now() / 1000);

function defFromRow(r: Record<string, number | string>): BadgeDef {
  return {
    badgeId: Number(r.badge_id),
    name: String(r.name ?? ''),
    icon: String(r.icon ?? ''),
    color: String(r.color ?? '#f59e0b'),
    level: Number(r.level ?? 1),
    needExp: Number(r.need_exp ?? 0),
    needGold: Number(r.need_gold ?? 0),
    description: String(r.description ?? ''),
    kind: (['exp', 'gold', 'manual'].includes(String(r.kind)) ? String(r.kind) : 'manual') as BadgeDef['kind'],
    isDefault: Number(r.is_default ?? 0),
    sort: Number(r.sort ?? 0),
    enabled: Number(r.enabled ?? 1),
    createDate: Number(r.create_date ?? 0),
  };
}

function viewFromRow(r: Record<string, number | string>): BadgeView {
  return {
    badgeId: Number(r.badge_id),
    name: String(r.name ?? ''),
    icon: String(r.icon ?? ''),
    color: String(r.color ?? '#f59e0b'),
    level: Number(r.level ?? 0),
    kind: String(r.kind ?? 'manual'),
    description: String(r.description ?? ''),
    source: String(r.source ?? 'admin'),
    obtainDate: Number(r.obtain_date ?? 0),
  };
}

/** 徽章定义列表（onlyEnabled=true 仅启用；后台管理传 false 含禁用） */
export async function listBadgeDefs(db: D1b, onlyEnabled = false): Promise<BadgeDef[]> {
  const sql = `SELECT * FROM bbs_badge ${onlyEnabled ? 'WHERE enabled = 1' : ''} ORDER BY sort ASC, level ASC, badge_id ASC`;
  const r = await db.prepare<Record<string, number | string>>(sql).all();
  return r.results.map(defFromRow);
}

/** badge_id → 定义映射 */
export async function badgeDefMap(db: D1b): Promise<Map<number, BadgeDef>> {
  const defs = await listBadgeDefs(db, false);
  return new Map(defs.map((d) => [d.badgeId, d]));
}

/** 单用户已获得徽章（JOIN 启用定义，按 level 降序、sort 升序） */
export async function getUserBadges(db: D1b, uid: number): Promise<BadgeView[]> {
  const r = await db
    .prepare<Record<string, number | string>>(
      `SELECT b.badge_id, b.name, b.icon, b.color, b.level, b.kind, b.description, ub.source, ub.obtain_date
       FROM bbs_user_badge ub JOIN bbs_badge b ON b.badge_id = ub.badge_id
       WHERE ub.uid = ? AND b.enabled = 1
       ORDER BY b.level DESC, b.sort ASC, b.badge_id ASC`,
    )
    .bind(uid)
    .all();
  return r.results.map(viewFromRow);
}

/** 从徽章列表取当前最高档（level 最大；并列取 sort 小、badge_id 小） */
export function topBadgeOf(views: BadgeView[]): BadgeView | null {
  if (!views.length) return null;
  return [...views].sort((a, b) => b.level - a.level || a.badgeId - b.badgeId)[0] ?? null;
}

/** 计算某用户按经验/金币/默认应自动获得、但尚未拥有的徽章 */
function dueBadges(
  defs: BadgeDef[],
  owned: Set<number>,
  credits: number,
  golds: number,
): { badgeId: number; source: string; level: number }[] {
  const out: { badgeId: number; source: string; level: number }[] = [];
  for (const d of defs) {
    if (!d.enabled || owned.has(d.badgeId)) continue;
    if (d.isDefault === 1) {
      // 注册默认（如初级徽章、小兵军职）优先，避免与金币链重复入队
      out.push({ badgeId: d.badgeId, source: 'register', level: d.level });
      continue;
    }
    if (d.kind === 'exp' && d.needExp > 0 && credits >= d.needExp) {
      out.push({ badgeId: d.badgeId, source: 'exp', level: d.level });
    } else if (d.kind === 'gold' && golds >= d.needGold) {
      out.push({ badgeId: d.badgeId, source: 'gold', level: d.level });
    }
  }
  return out;
}

/**
 * 确保单用户的自动徽章（默认 + 经验链 + 金币军职链），幂等。返回最新徽章列表。
 * 读时懒补偿：bootstrap / 公开主页调用；重复调用无副作用（PK 冲突忽略）。
 * 金币军职为「实时升降级」：按当前 golds 补授达标勋章，并回收余额已不达标、且由系统自动授予
 * （source='gold'）的军职；管理员手动配发（source='admin'/'manual'）与注册默认小兵
 * （source='register'，阈值 0 恒达标）不受回收影响。
 */
export async function ensureUserBadges(db: D1b, uid: number, credits: number, golds: number): Promise<BadgeView[]> {
  if (uid <= 0) return [];
  try {
  const [defs, ownedRows] = await Promise.all([
    listBadgeDefs(db, true),
    db.prepare<{ badge_id: number; source: string }>('SELECT badge_id, source FROM bbs_user_badge WHERE uid = ?').bind(uid).all(),
  ]);
  const owned = new Set(ownedRows.results.map((r) => Number(r.badge_id)));
  const c0 = Math.max(0, Math.trunc(credits || 0));
  const g0 = Math.max(0, Math.round((Number(golds) || 0) * 10) / 10);
  const due = dueBadges(defs, owned, c0, g0);

  // 实时降级：仅回收 source='gold' 的自动军职；手动/注册来源一律保留。
  const goldDefs = defs.filter((d) => d.kind === 'gold');
  const expectedGold = new Set(goldDefs.filter((d) => d.needGold <= g0).map((d) => d.badgeId));
  const revokeIds = ownedRows.results
    .filter(
      (r) =>
        String(r.source) === 'gold' &&
        goldDefs.some((d) => d.badgeId === Number(r.badge_id)) &&
        !expectedGold.has(Number(r.badge_id)),
    )
    .map((r) => Number(r.badge_id));

  const stmts: Stmt[] = [];
  if (due.length) {
    const ts = now();
    for (const d of due) {
      stmts.push(
        db
          .prepare('INSERT OR IGNORE INTO bbs_user_badge (uid, badge_id, level, source, obtain_date) VALUES (?, ?, ?, ?, ?)')
          .bind(uid, d.badgeId, d.level, d.source, ts),
      );
    }
  }
  for (const badgeId of revokeIds) {
    stmts.push(
      db
        .prepare("DELETE FROM bbs_user_badge WHERE uid = ? AND badge_id = ? AND source = 'gold'")
        .bind(uid, badgeId),
    );
  }
  if (stmts.length) await db.batch(stmts);
  return getUserBadges(db, uid);
  } catch (e) {
    // 徽章为增强能力：表缺失/查询异常时静默降级为空徽章，不阻断 bootstrap/注册等主链路
    console.error('[badge] ensureUserBadges degraded to empty badges:', e);
    return [];
  }
}

/**
 * 批量确保多个用户的自动徽章（帖子列表/详情作者用），返回 uid → 最高徽章。
 * 一次查定义 + 一次查关联，内存计算后批量 INSERT，避免逐用户往返。
 */
export async function ensureUsersTopBadges(
  db: D1b,
  users: { uid: number; credits?: number }[],
): Promise<Map<number, BadgeView | null>> {
  const result = new Map<number, BadgeView | null>();
  try {
  const uniq = [...new Map(users.map((u) => [u.uid, u])).values()].filter((u) => u.uid > 0);
  if (!uniq.length) return result;
  const uids = uniq.map((u) => u.uid);
  // 未显式给 credits 时批量补查（帖子/楼层作者只传 uid 的场景）
  const missing = uniq.filter((u) => typeof u.credits !== 'number');
  if (missing.length) {
    const rows = await db
      .prepare<{ uid: number; credits: number }>(
        `SELECT uid, credits FROM bbs_user WHERE uid IN (${missing.map(() => '?').join(',')})`,
      )
      .bind(...missing.map((u) => u.uid))
      .all();
    const creditMap = new Map(rows.results.map((r) => [Number(r.uid), Number(r.credits)]));
    for (const u of uniq) {
      if (typeof u.credits !== 'number') u.credits = creditMap.get(u.uid) ?? 0;
    }
  }
  const defs = await listBadgeDefs(db, true);
  const ownedRows = await db
    .prepare<{ uid: number; badge_id: number; level: number; source: string; obtain_date: number }>(
      `SELECT uid, badge_id, level, source, obtain_date FROM bbs_user_badge WHERE uid IN (${uids.map(() => '?').join(',')})`,
    )
    .bind(...uids)
    .all();
  const ownedByUser = new Map<number, Set<number>>();
  const viewByUser = new Map<number, BadgeView[]>();
  for (const r of ownedRows.results) {
    const uid = Number(r.uid);
    if (!ownedByUser.has(uid)) ownedByUser.set(uid, new Set());
    ownedByUser.get(uid)!.add(Number(r.badge_id));
    const def = defs.find((d) => d.badgeId === Number(r.badge_id));
    if (def) {
      if (!viewByUser.has(uid)) viewByUser.set(uid, []);
      viewByUser.get(uid)!.push({
        badgeId: def.badgeId,
        name: def.name,
        icon: def.icon,
        color: def.color,
        level: Number(r.level ?? def.level),
        kind: def.kind,
        description: def.description,
        source: String(r.source ?? 'admin'),
        obtainDate: Number(r.obtain_date ?? 0),
      });
    }
  }
  const ts = now();
  const stmts: Stmt[] = [];
  for (const u of uniq) {
    const owned = ownedByUser.get(u.uid) ?? new Set<number>();
    // 批量作者路径（帖子列表/楼层）只服务经验徽章 topBadge，金币勋章不在此展示，gold 传 0 不补授
    const due = dueBadges(defs, owned, Math.max(0, Math.trunc(u.credits || 0)), 0);
    for (const d of due) {
      stmts.push(
        db
          .prepare('INSERT OR IGNORE INTO bbs_user_badge (uid, badge_id, level, source, obtain_date) VALUES (?, ?, ?, ?, ?)')
          .bind(u.uid, d.badgeId, d.level, d.source, ts),
      );
      // 同步进内存视图，避免补授后再查一次
      const def = defs.find((x) => x.badgeId === d.badgeId);
      if (def) {
        if (!viewByUser.has(u.uid)) viewByUser.set(u.uid, []);
        viewByUser.get(u.uid)!.push({
          badgeId: def.badgeId,
          name: def.name,
          icon: def.icon,
          color: def.color,
          level: d.level,
          kind: def.kind,
          description: def.description,
          source: d.source,
          obtainDate: ts,
        });
      }
    }
  }
  if (stmts.length) await db.batch(stmts);
  for (const u of uniq) {
    // 批量作者路径（帖子列表/楼层/热门）只服务经验徽章 topBadge；金币军职不在此展示，
    // 也不做 gold 同步（批量 golds 传 0，避免误删），军职由单用户接口/侧栏/个人页展示。
    const expViews = (viewByUser.get(u.uid) ?? []).filter((v) => v.kind !== 'gold');
    result.set(u.uid, topBadgeOf(expViews));
  }
  return result;
  } catch (e) {
    console.error('[badge] ensureUsersTopBadges degraded to empty map:', e);
    return result;
  }
}

/** 管理员手动派发徽章（幂等） */
export async function grantBadge(db: D1b, uid: number, badgeId: number, source = 'admin'): Promise<boolean> {
  const def = await db.prepare<{ badge_id: number }>('SELECT badge_id FROM bbs_badge WHERE badge_id = ?').bind(badgeId).first<{ badge_id: number }>();
  if (!def) return false;
  const r = await db
    .prepare('INSERT OR IGNORE INTO bbs_user_badge (uid, badge_id, level, source, obtain_date) VALUES (?, ?, ?, ?, ?)')
    .bind(uid, badgeId, 0, source, now())
    .run();
  return (r.meta?.changes ?? 0) > 0;
}

/** 管理员收回徽章（经验链徽章若仍达标，下次读时会被懒补偿重新授予，属预期） */
export async function revokeBadge(db: D1b, uid: number, badgeId: number): Promise<void> {
  await db.prepare('DELETE FROM bbs_user_badge WHERE uid = ? AND badge_id = ?').bind(uid, badgeId).run();
}

/** 个人主页/侧栏进度：当前最高徽章 + 下一个经验门槛与差值 */
export async function getBadgeProgress(db: D1b, uid: number, credits: number, views?: BadgeView[]): Promise<BadgeProgress> {
  const exp0 = Math.max(0, Math.trunc(credits || 0));
  try {
  const [defs, ownedViews] = await Promise.all([listBadgeDefs(db, true), Promise.resolve(views ?? null)]);
  const list = ownedViews ?? (await getUserBadges(db, uid));
  const top = topBadgeOf(list);
  const exp = Math.max(0, Math.trunc(credits || 0));
  const next = defs
    .filter((d) => d.kind === 'exp' && d.needExp > exp)
    .sort((a, b) => a.needExp - b.needExp || a.level - b.level)[0] ?? null;
  return {
    currentExp: exp,
    currentLevel: top?.level ?? 0,
    top,
    next,
    needExp: next ? Math.max(0, next.needExp - exp) : 0,
  };
  } catch (e) {
    console.error('[badge] getBadgeProgress degraded to zero progress:', e);
    return { currentExp: exp0, currentLevel: 0, top: null, next: null, needExp: 0 };
  }
}

/** 从徽章列表取当前最高军职勋章（kind='gold'，level 最大；并列取 sort 小、badge_id 小） */
export function topMedalOf(views: BadgeView[]): BadgeView | null {
  const medals = views.filter((v) => v.kind === 'gold');
  if (!medals.length) return null;
  return [...medals].sort((a, b) => b.level - a.level || a.badgeId - b.badgeId)[0] ?? null;
}

/** 个人主页/侧栏军职进度：当前最高勋章 + 下一枚金币门槛与差值 */
export async function getMedalProgress(db: D1b, uid: number, golds: number, views?: BadgeView[]): Promise<MedalProgress> {
  const g0 = Math.max(0, Math.round((Number(golds) || 0) * 10) / 10);
  try {
    const [defs, ownedViews] = await Promise.all([listBadgeDefs(db, true), Promise.resolve(views ?? null)]);
    const list = ownedViews ?? (await getUserBadges(db, uid));
    const top = topMedalOf(list);
    // 实时升降级：下一枚取「阈值高于当前余额」的最低军职（不排除已拥有），
    // 金币消费后余额下降，进度条随之回退到当前应冲的下一级。
    const next = defs
      .filter((d) => d.kind === 'gold' && d.needGold > g0)
      .sort((a, b) => a.needGold - b.needGold || a.level - b.level)[0] ?? null;
    return {
      currentGold: g0,
      top,
      next,
      needGold: next ? Math.max(0, next.needGold - g0) : 0,
    };
  } catch (e) {
    console.error('[badge] getMedalProgress degraded to zero progress:', e);
    return { currentGold: g0, top: null, next: null, needGold: 0 };
  }
}
