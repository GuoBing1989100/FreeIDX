/**
 * 一次性邮箱拦截统计（后台「一次性邮箱」设置页的闭环数据源）。
 *
 * 目的：名单永远滞后于新冒出来的临时邮箱站，站长需要看到「今天拦了哪些域名、用什么规则拦的」，
 * 才能决定往黑名单里补什么，而不是靠猜。
 *
 * 存储：bbs_email_block(ymd, domain, reason, hits)，主键 (ymd, domain, reason)，
 * 写路径一条原子 UPSERT（SQLite 的 hits = hits + 1 在并发下不会丢计数）。
 * 刻意不用 kv：KV 同一 key 每秒只能写 1 次，批量注册正是「同一瞬间几十次拦截」的场景，
 * 用 KV 会在最需要数据的时候把计数丢掉；而这张表一天最多几十行，写额度可忽略。
 */
import type { D1b } from './db';
import type { DisposableHit } from './disposable-email';

/** UTC 日期串（与发信日计数、注册 IP 日桶同一口径） */
export function blockStatYmd(ts: number): string {
  return new Date(ts * 1000).toISOString().slice(0, 10);
}

/**
 * 记一次拦截。fail-soft：统计失败绝不能把「本来就要拒绝的注册」变成 500，
 * 但也不能静默 —— 只告警，业务继续按一次性邮箱拒掉。
 */
export async function recordEmailBlock(db: D1b, hit: DisposableHit, ts: number): Promise<void> {
  try {
    await db
      .prepare(
        'INSERT INTO bbs_email_block (ymd, domain, reason, hits) VALUES (?, ?, ?, 1) ' +
          'ON CONFLICT(ymd, domain, reason) DO UPDATE SET hits = hits + 1',
      )
      .bind(blockStatYmd(ts), hit.domain, hit.reason)
      .run();
  } catch (e) {
    console.warn('[email-block] stat write failed:', e instanceof Error ? e.message : e);
  }
}

export interface BlockStatView {
  /** 今日（UTC）拦截次数 */
  today: number;
  /** 近 N 天逐日合计（新→旧） */
  days: { ymd: string; hits: number }[];
  /** 近 N 天热点域名（新发现的临时邮箱站会集中出现在这里） */
  top: { domain: string; reason: string; hits: number }[];
}

/** 读统计（只读，后台页打开时拉一次；任何失败都退回空数据，不让设置页打不开） */
export async function loadEmailBlockStat(db: D1b, ts: number, days = 7): Promise<BlockStatView> {
  const today = blockStatYmd(ts);
  const since = blockStatYmd(ts - (days - 1) * 86400);
  const empty: BlockStatView = { today: 0, days: [], top: [] };
  try {
    const [byDay, byDomain] = await Promise.all([
      db
        .prepare<{ ymd: string; hits: number }>(
          'SELECT ymd, SUM(hits) AS hits FROM bbs_email_block WHERE ymd >= ? GROUP BY ymd ORDER BY ymd DESC',
        )
        .bind(since)
        .all(),
      db
        .prepare<{ domain: string; reason: string; hits: number }>(
          'SELECT domain, reason, SUM(hits) AS hits FROM bbs_email_block WHERE ymd >= ? ' +
            'GROUP BY domain, reason ORDER BY hits DESC LIMIT 20',
        )
        .bind(since)
        .all(),
    ]);
    const dayRows = (byDay.results ?? []).map((r) => ({ ymd: String(r.ymd), hits: Number(r.hits ?? 0) }));
    return {
      today: dayRows.find((r) => r.ymd === today)?.hits ?? 0,
      days: dayRows,
      top: (byDomain.results ?? []).map((r) => ({
        domain: String(r.domain),
        reason: String(r.reason),
        hits: Number(r.hits ?? 0),
      })),
    };
  } catch (e) {
    console.warn('[email-block] stat read failed:', e instanceof Error ? e.message : e);
    return empty;
  }
}
