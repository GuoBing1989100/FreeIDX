/**
 * 邀请码注册（迁移 0054，kv setting.register_mode=1 时生效）。
 * 一码一用：注册成功后立刻写 used_by/used_date，作废只删「未使用」的码，已用码保留账目。
 * 码形如 `FI-` + 8 位大写字母数字（去掉 0/O/1/I 防手抄歧义），全局唯一（DB UNIQUE + 冲突重试）。
 */
import type { D1b } from '../../core/db';

/** 去掉了 0/O/1/I 的 32 字符表：口头/手写转述不容易错 */
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LEN = 8;
/** 单次批量生成上限（与后台其它批量操作对齐） */
export const INVITE_GEN_MAX = 100;

export interface InviteCodeRow {
  id: number;
  code: string;
  note: string;
  created_by: number;
  create_date: number;
  used_by: number;
  used_date: number;
}

export function randomCode(): string {
  const bytes = new Uint8Array(CODE_LEN);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < CODE_LEN; i++) out += ALPHABET.charAt((bytes[i] ?? 0) % ALPHABET.length);
  return `FI-${out}`;
}

/** 规范化用户输入：去空格/连字符差异，统一大写（用户抄写时最容易错的两种） */
export function normInviteCode(raw: string): string {
  return String(raw ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '');
}

/** 查一码是否可用（存在且未使用）；不可用返回 null */
export async function findUsableCode(db: D1b, code: string): Promise<InviteCodeRow | null> {
  const row = await db
    .prepare<InviteCodeRow>(
      'SELECT id,code,note,created_by,create_date,used_by,used_date FROM bbs_invite_code WHERE code = ? AND used_by = 0',
    )
    .bind(normInviteCode(code))
    .first<InviteCodeRow>();
  return row ? { ...row, id: Number(row.id) } : null;
}

/**
 * 占用一码（注册成功后调用）。`used_by = 0` 守卫保证并发下只有一个人能占到；
 * 返回 false 表示码刚被别人抢走，调用方需回滚刚创建的用户。
 */
export async function consumeCode(db: D1b, code: string, uid: number, ts: number): Promise<boolean> {
  const r = await db
    .prepare('UPDATE bbs_invite_code SET used_by = ?, used_date = ? WHERE code = ? AND used_by = 0')
    .bind(uid, ts, normInviteCode(code))
    .run();
  return Number(r.meta?.changes ?? 0) > 0;
}

/** 批量生成（冲突重试 3 次，仍冲突则跳过该张，绝不覆盖已有码） */
export async function generateCodes(
  db: D1b,
  opts: { count: number; note: string; createdBy: number },
  ts: number,
): Promise<string[]> {
  const out: string[] = [];
  for (let i = 0; i < opts.count; i++) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const code = randomCode();
      const dup = await db.prepare('SELECT id FROM bbs_invite_code WHERE code = ?').bind(code).first<{ id: number }>();
      if (dup) continue;
      await db
        .prepare('INSERT INTO bbs_invite_code (code, note, created_by, create_date, used_by, used_date) VALUES (?, ?, ?, ?, 0, 0)')
        .bind(code, opts.note, opts.createdBy, ts)
        .run();
      out.push(code);
      break;
    }
  }
  return out;
}

/** 列表：used 省略=全部，0=未使用，1=已使用（id 倒序，有界分页） */
export async function listCodes(
  db: D1b,
  q: { used?: 0 | 1; limit: number; offset: number },
): Promise<InviteCodeRow[]> {
  const where = q.used === 0 ? ' WHERE used_by = 0' : q.used === 1 ? ' WHERE used_by > 0' : '';
  const rows = await db
    .prepare<InviteCodeRow>(
      `SELECT id,code,note,created_by,create_date,used_by,used_date FROM bbs_invite_code${where} ORDER BY id DESC LIMIT ? OFFSET ?`,
    )
    .bind(q.limit, q.offset)
    .all();
  return rows.results.map((r: InviteCodeRow) => ({ ...r, id: Number(r.id), used_by: Number(r.used_by) }));
}

/** 作废：只删未使用的码（已用码删掉会丢“谁用哪个码注册”的追溯） */
export async function voidCodes(db: D1b, ids: number[]): Promise<number> {
  if (!ids.length) return 0;
  const holes = ids.map(() => '?').join(',');
  const r = await db
    .prepare(`DELETE FROM bbs_invite_code WHERE used_by = 0 AND id IN (${holes})`)
    .bind(...ids)
    .run();
  return Number(r.meta?.changes ?? 0);
}

/** 统计（后台概览用）：未用 / 已用 */
export async function codeStats(db: D1b): Promise<{ unused: number; used: number }> {
  const row = await db
    .prepare<{ unused: number; used: number }>(
      'SELECT SUM(CASE WHEN used_by = 0 THEN 1 ELSE 0 END) AS unused, SUM(CASE WHEN used_by > 0 THEN 1 ELSE 0 END) AS used FROM bbs_invite_code',
    )
    .first<{ unused: number; used: number }>();
  return { unused: Number(row?.unused ?? 0) || 0, used: Number(row?.used ?? 0) || 0 };
}
