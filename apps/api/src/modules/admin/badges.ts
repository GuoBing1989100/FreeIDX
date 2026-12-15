/**
 * 后台徽章管理（0042）：
 *  - GET    /api/admin/badges                 徽章定义列表（含禁用 + 持有用户数）
 *  - POST   /api/admin/badges                 新建徽章（自制：名称/图标/颜色/等级/经验阈值/描述/类型/默认/排序/启用）
 *  - PUT    /api/admin/badges/:id             更新徽章
 *  - DELETE /api/admin/badges/:id             删除徽章（级联清理用户关联）
 *  - GET    /api/admin/users/:uid/badges      某用户徽章状态（已拥有 + 全部定义，供派发）
 *  - POST   /api/admin/users/:uid/badges      派发 / 收回 { badgeId, action: 'grant'|'revoke' }
 * 路由统一挂在 /api/admin/* 下，adminGuard 已在 index.ts 全局覆盖（仅 gid=1）。
 */
import { Hono, type Context } from 'hono';
import { Code } from '@freeidx/shared';
import { AppError, ok } from '../../middleware/envelope';
import type { ApiT } from '../../core/i18n';
import { core, readJson, decodeBase64, type ReadEnv } from '../shared';
import { filesBucket } from '../attach/core';
import { listBadgeDefs, grantBadge, revokeBadge, type BadgeDef } from '../../core/badge';

type Ctx = Context<ReadEnv>;

const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const intIn = (v: unknown, min: number, max: number, dflt: number): number => {
  const n = Number(v);
  if (!Number.isFinite(n)) return dflt;
  return Math.min(max, Math.max(min, Math.trunc(n)));
};
const str = (v: unknown, max: number): string => String(v ?? '').trim().slice(0, max);

/** 从请求体解析并校验徽章字段；partial=true 时仅更新传入字段（PUT） */
function parseBadgeBody(b: Record<string, unknown>, t: ApiT, partial = false): Partial<BadgeDef> {
  const out: Partial<BadgeDef> = {};
  if (!partial || b.name !== undefined) {
    const name = str(b.name, 30);
    if (!name) throw new AppError(Code.VALIDATION_ERROR, t('admin.badgeNameRequired'));
    out.name = name;
  }
  if (!partial || b.icon !== undefined) out.icon = str(b.icon, 500);
  if (!partial || b.color !== undefined) {
    const color = str(b.color, 7) || '#f59e0b';
    out.color = COLOR_RE.test(color) ? color.toLowerCase() : '#f59e0b';
  }
  if (!partial || b.level !== undefined) out.level = intIn(b.level, 0, 999, 1);
  if (!partial || b.needExp !== undefined) out.needExp = intIn(b.needExp, 0, 2_147_483_647, 0);
  if (!partial || b.needGold !== undefined) out.needGold = intIn(b.needGold, 0, 2_147_483_647, 0);
  if (!partial || b.description !== undefined) out.description = str(b.description, 200);
  if (!partial || b.sort !== undefined) out.sort = intIn(b.sort, -9999, 9999, 0);
  if (!partial || b.enabled !== undefined) out.enabled = b.enabled === true || Number(b.enabled) === 1 ? 1 : 0;
  if (!partial || b.isDefault !== undefined) out.isDefault = b.isDefault === true || Number(b.isDefault) === 1 ? 1 : 0;
  if (!partial || b.kind !== undefined) {
    out.kind = (['exp', 'gold', 'manual'].includes(String(b.kind)) ? String(b.kind) : 'manual') as BadgeDef['kind'];
  }
  return out;
}

export function adminBadgeRoutes(): Hono<ReadEnv> {
  const app = new Hono<ReadEnv>();

  /** 徽章定义列表（含持有数） */
  app.get('/api/admin/badges', async (c: Ctx) => {
    const { db } = core(c);
    const defs = await listBadgeDefs(db, false);
    const countRows = await db
      .prepare<{ badge_id: number; c: number }>(
        'SELECT badge_id, COUNT(*) AS c FROM bbs_user_badge GROUP BY badge_id',
      )
      .all();
    const countMap = new Map(countRows.results.map((r) => [Number(r.badge_id), Number(r.c)]));
    const list = defs.map((d) => ({ ...d, userCount: countMap.get(d.badgeId) ?? 0 }));
    return ok(c, 'ok', { data: { list } });
  });

  /** 新建徽章 */
  app.post('/api/admin/badges', async (c: Ctx) => {
    const { db } = core(c);
    const t = c.get('t');
    const b = (await readJson(c)) as Record<string, unknown>;
    const fields = parseBadgeBody(b, t, false);
    const ts = Math.floor(Date.now() / 1000);
    const r = await db
      .prepare(
        `INSERT INTO bbs_badge (name, icon, color, level, need_exp, description, kind, is_default, sort, enabled, create_date, need_gold)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        fields.name ?? '',
        fields.icon ?? '',
        fields.color ?? '#f59e0b',
        fields.level ?? 1,
        fields.needExp ?? 0,
        fields.description ?? '',
        fields.kind ?? 'manual',
        fields.isDefault ?? 0,
        fields.sort ?? 0,
        fields.enabled ?? 1,
        ts,
        fields.needGold ?? 0,
      )
      .run();
    return ok(c, t('common.saved'), { data: { badgeId: Number(r.meta?.last_row_id ?? 0) } });
  });

  /**
   * 徽章图标上传（base64 dataURL → R2 site/badge/，返回 /files/ 直链）。
   * 仅 gid=1（adminGuard 全局覆盖 /api/admin/*）；图标经 /files/site/ 公共前缀匿名可读。
   */
  app.post('/api/admin/badges/upload-icon', async (c: Ctx) => {
    const t = c.get('t');
    const b = (await readJson(c)) as Record<string, unknown>;
    const raw = String(b.data ?? '').trim();
    const m = /^data:image\/(png|jpe?g|gif|webp);base64,([A-Za-z0-9+/=\s]+)$/.exec(raw);
    if (!m) throw new AppError(Code.VALIDATION_ERROR, t('admin.iconFormat'));
    const ext = m[1] === 'jpeg' ? 'jpg' : m[1];
    let bytes: Uint8Array;
    try {
      bytes = decodeBase64(raw, t);
    } catch {
      throw new AppError(Code.VALIDATION_ERROR, t('admin.iconDecodeFailed'));
    }
    const MAX_BYTES = 512 * 1024;
    if (!bytes.length || bytes.length > MAX_BYTES) {
      throw new AppError(Code.FORM_FILE_TOO_LARGE, t('admin.iconTooLarge'), { size: bytes.length });
    }
    const key = `site/badge/${Date.now()}-${Math.random().toString(36).slice(2, 10)}.${ext}`;
    await filesBucket(c.env).put(key, bytes, {
      httpMetadata: { contentType: `image/${ext === 'jpg' ? 'jpeg' : ext}` },
    });
    return ok(c, t('common.saved'), { data: { url: `/files/${key}` } });
  });

  /** 更新徽章 */
  app.put('/api/admin/badges/:id', async (c: Ctx) => {
    const { db } = core(c);
    const t = c.get('t');
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) throw new AppError(Code.VALIDATION_ERROR, t('admin.uidInvalid'));
    const b = (await readJson(c)) as Record<string, unknown>;
    const fields = parseBadgeBody(b, t, true);
    const cur = await db.prepare<{ badge_id: number }>('SELECT badge_id FROM bbs_badge WHERE badge_id = ?').bind(id).first<{ badge_id: number }>();
    if (!cur) throw new AppError(Code.NOT_FOUND, t('admin.badgeNotFound'));
    const sets: string[] = [];
    const params: (string | number)[] = [];
    const map: Record<string, string> = {
      name: 'name', icon: 'icon', color: 'color', level: 'level', needExp: 'need_exp', needGold: 'need_gold',
      description: 'description', kind: 'kind', isDefault: 'is_default', sort: 'sort', enabled: 'enabled',
    };
    for (const [k, col] of Object.entries(map)) {
      if (fields[k as keyof BadgeDef] !== undefined) {
        sets.push(`${col} = ?`);
        params.push(fields[k as keyof BadgeDef] as string | number);
      }
    }
    if (!sets.length) return ok(c, t('common.saved'), { data: { badgeId: id } });
    params.push(id);
    await db.prepare(`UPDATE bbs_badge SET ${sets.join(', ')} WHERE badge_id = ?`).bind(...params).run();
    return ok(c, t('common.saved'), { data: { badgeId: id } });
  });

  /** 删除徽章（级联清理用户关联） */
  app.delete('/api/admin/badges/:id', async (c: Ctx) => {
    const { db } = core(c);
    const t = c.get('t');
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) throw new AppError(Code.VALIDATION_ERROR, t('admin.uidInvalid'));
    await db.batch([
      db.prepare('DELETE FROM bbs_user_badge WHERE badge_id = ?').bind(id),
      db.prepare('DELETE FROM bbs_badge WHERE badge_id = ?').bind(id),
    ]);
    return ok(c, t('common.deleted'));
  });

  /** 某用户徽章状态：已拥有（含被禁用定义）+ 全部定义 */
  app.get('/api/admin/users/:uid/badges', async (c: Ctx) => {
    const { db } = core(c);
    const uid = Number(c.req.param('uid'));
    if (!Number.isInteger(uid) || uid <= 0) throw new AppError(Code.VALIDATION_ERROR, c.get('t')('admin.uidInvalid'));
    const user = await db
      .prepare<{ uid: number; username: string; gid: number; credits: number; golds: number }>(
        'SELECT uid, username, gid, credits, golds FROM bbs_user WHERE uid = ?',
      )
      .bind(uid)
      .first<{ uid: number; username: string; gid: number; credits: number; golds: number }>();
    if (!user) throw new AppError(Code.NOT_FOUND, c.get('t')('common.userNotFound'));
    const [defs, ownedRows] = await Promise.all([
      listBadgeDefs(db, false),
      db
        .prepare<Record<string, number | string>>(
          `SELECT b.badge_id, b.name, b.icon, b.color, b.level, b.description, b.enabled, ub.source, ub.obtain_date
           FROM bbs_user_badge ub JOIN bbs_badge b ON b.badge_id = ub.badge_id
           WHERE ub.uid = ? ORDER BY b.level DESC, b.sort ASC`,
        )
        .bind(uid)
        .all(),
    ]);
    const owned = ownedRows.results.map((r) => ({
      badgeId: Number(r.badge_id),
      name: String(r.name ?? ''),
      icon: String(r.icon ?? ''),
      color: String(r.color ?? '#f59e0b'),
      level: Number(r.level ?? 0),
      description: String(r.description ?? ''),
      enabled: Number(r.enabled ?? 1),
      source: String(r.source ?? 'admin'),
      obtainDate: Number(r.obtain_date ?? 0),
    }));
    return ok(c, 'ok', { data: { user, defs, owned } });
  });

  /** 派发 / 收回徽章 */
  app.post('/api/admin/users/:uid/badges', async (c: Ctx) => {
    const { db } = core(c);
    const t = c.get('t');
    const uid = Number(c.req.param('uid'));
    if (!Number.isInteger(uid) || uid <= 0) throw new AppError(Code.VALIDATION_ERROR, t('admin.uidInvalid'));
    const b = (await readJson(c)) as Record<string, unknown>;
    const badgeId = Number(b.badgeId);
    const action = String(b.action ?? 'grant');
    if (!Number.isInteger(badgeId) || badgeId <= 0) throw new AppError(Code.VALIDATION_ERROR, t('admin.badgeNotFound'));
    const user = await db.prepare<{ uid: number }>('SELECT uid FROM bbs_user WHERE uid = ?').bind(uid).first<{ uid: number }>();
    if (!user) throw new AppError(Code.NOT_FOUND, t('common.userNotFound'));
    if (action === 'revoke') {
      await revokeBadge(db, uid, badgeId);
      return ok(c, t('common.deleted'));
    }
    const granted = await grantBadge(db, uid, badgeId, 'admin');
    return ok(c, granted ? t('admin.badgeGranted') : t('admin.badgeAlreadyOwned'), { data: { granted } });
  });

  return app;
}
