/**
 * #123 站内通知超期 GC 函数级测试（v25 口径）：
 *  - noticeRetentionDays：setting.notice_retention_days 缺省/损坏/非正 → 默认 7；合法值透传；小数截断；超大钳制 3650。
 *  - gcReadNotices：DELETE 不再区分 isread（已读/未读一并清）+ create_date>0，阈值 = now - days*86400，返回实删行数。
 */
import { describe, it, expect } from 'vitest';
import { fakeD1Sql, type SqlRule } from './helpers/fake-d1';
import {
  gcReadNotices,
  noticeRetentionDays,
  NOTICE_RETENTION_DEFAULT,
  NOTICE_RETENTION_MAX,
} from '../src/modules/notice/gc';

const NOW = 1_700_000_000;

function makeDb(rs: SqlRule[]) {
  const { db, calls } = fakeD1Sql(rs);
  return { db: db as never, calls };
}

const settingRule = (v: string | null): SqlRule => ({
  test: /SELECT v FROM bbs_kv WHERE k = \?/,
  first: v === null ? null : { v },
});

describe('noticeRetentionDays（保留天数配置）', () => {
  it('setting 缺失 → 默认 7', async () => {
    const { db } = makeDb([settingRule(null)]);
    expect(await noticeRetentionDays(db)).toBe(NOTICE_RETENTION_DEFAULT);
  });

  it('合法值 7 → 7', async () => {
    const { db } = makeDb([settingRule(JSON.stringify({ notice_retention_days: 7 }))]);
    expect(await noticeRetentionDays(db)).toBe(7);
  });

  it('数字字符串 "14" → 14', async () => {
    const { db } = makeDb([settingRule(JSON.stringify({ notice_retention_days: '14' }))]);
    expect(await noticeRetentionDays(db)).toBe(14);
  });

  it('0 / 负数 / 非数字 → 回落默认 7', async () => {
    for (const v of [0, -5, 'abc']) {
      const { db } = makeDb([settingRule(JSON.stringify({ notice_retention_days: v }))]);
      expect(await noticeRetentionDays(db)).toBe(NOTICE_RETENTION_DEFAULT);
    }
  });

  it('小数 7.9 截断为 7', async () => {
    const { db } = makeDb([settingRule(JSON.stringify({ notice_retention_days: 7.9 }))]);
    expect(await noticeRetentionDays(db)).toBe(7);
  });

  it('超大值 99999 钳制到 3650', async () => {
    const { db } = makeDb([settingRule(JSON.stringify({ notice_retention_days: 99999 }))]);
    expect(await noticeRetentionDays(db)).toBe(NOTICE_RETENTION_MAX);
  });

  it('setting JSON 损坏 → 默认 7', async () => {
    const { db } = makeDb([settingRule('{broken')]);
    expect(await noticeRetentionDays(db)).toBe(NOTICE_RETENTION_DEFAULT);
  });
});

describe('gcReadNotices（超期物理删除，不分已读未读）', () => {
  it('按阈值删除旧通知并返回实删行数；SQL 不再带 isread，且 create_date>0', async () => {
    const { db, calls } = makeDb([{ test: /DELETE FROM bbs_notice/, rows: [], changes: 4 }]);
    const n = await gcReadNotices(db, NOW, 30);
    expect(n).toBe(4);
    const sql = calls[0]!.sql;
    expect(sql).not.toMatch(/isread/);
    expect(sql).toMatch(/create_date > 0/);
    expect(sql).toMatch(/create_date < \?/);
    expect(calls[0]!.params[0]).toBe(NOW - 30 * 86400);
  });

  it('保留 7 天 → 阈值 NOW-7d，changes=0 返回 0', async () => {
    const { db, calls } = makeDb([{ test: /DELETE FROM bbs_notice/, rows: [], changes: 0 }]);
    const n = await gcReadNotices(db, NOW, 7);
    expect(n).toBe(0);
    expect(calls[0]!.params[0]).toBe(NOW - 7 * 86400);
  });

  it('retentionDays 非法（0）→ 内部回落默认 7，不产生负阈值', async () => {
    const { db, calls } = makeDb([{ test: /DELETE FROM bbs_notice/, rows: [], changes: 0 }]);
    await gcReadNotices(db, NOW, 0);
    expect(calls[0]!.params[0]).toBe(NOW - NOTICE_RETENTION_DEFAULT * 86400);
  });
});
