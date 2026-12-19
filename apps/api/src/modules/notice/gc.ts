/**
 * 站内通知 bbs_notice 超期物理 GC（#123 D1 占用优化）。
 *
 * 策略：只清理「已读（isread=1）且创建时间早于保留窗口」的通知；未读（isread=0）一律保留，
 * 避免用户漏看未读消息。保留天数读 setting.notice_retention_days，缺省/非法回落 30 天，钳制 1..3650。
 * 与 cacheGc / emailCodeGc 同口径：每日档单条 DELETE，meta.changes 计数；块级错误隔离由 cron.ts 负责。
 * 注意：后台「运行维护 · 孤儿通知」清理（admin/maintenance.ts 的 DB_TASKS.notice）是另一套口径
 * （按 recvuid 不存在的孤儿行），本模块只负责按时间 + 已读状态的日常保留期 GC，二者不重复。
 */
import type { D1b } from '../../core/db';

export const NOTICE_RETENTION_DEFAULT = 30;
export const NOTICE_RETENTION_MIN = 1;
export const NOTICE_RETENTION_MAX = 3650;
const DAY = 86400;

/** 读取通知保留天数（天）。setting 缺失/损坏/非正数 → 默认 30；超界钳制到 1..3650。 */
export async function noticeRetentionDays(db: D1b): Promise<number> {
  const row = await db
    .prepare<{ v: string }>('SELECT v FROM bbs_kv WHERE k = ?')
    .bind('setting')
    .first<{ v: string }>();
  let raw: { notice_retention_days?: unknown } = {};
  try {
    raw = JSON.parse(row?.v ?? '{}') as { notice_retention_days?: unknown };
  } catch {
    raw = {};
  }
  const n = Number(raw.notice_retention_days);
  if (!Number.isFinite(n) || n <= 0) return NOTICE_RETENTION_DEFAULT;
  return Math.min(NOTICE_RETENTION_MAX, Math.max(NOTICE_RETENTION_MIN, Math.trunc(n)));
}

/**
 * 物理删除已读且 create_date 早于 now - retentionDays 的通知，返回实删行数。
 * WHERE 固定带 isread = 1：未读通知永不被本任务删除；create_date > 0 排除历史脏时间戳。
 */
export async function gcReadNotices(db: D1b, now: number, retentionDays: number): Promise<number> {
  const days = Math.max(NOTICE_RETENTION_MIN, Math.trunc(retentionDays) || NOTICE_RETENTION_DEFAULT);
  const threshold = now - days * DAY;
  const res = await db
    .prepare('DELETE FROM bbs_notice WHERE isread = 1 AND create_date > 0 AND create_date < ?')
    .bind(threshold)
    .run();
  return Number((res as { meta?: { changes?: number } })?.meta?.changes ?? 0);
}
