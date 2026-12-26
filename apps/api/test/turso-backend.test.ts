import { describe, it, expect, vi } from 'vitest';
import { D1b } from '../src/core/db';
import { createTursoDbWithClient } from '../src/core/db/turso';

/**
 * Turso 后端适配映射：ResultSet.rows → results、rowsAffected → changes、
 * lastInsertRowid → last_row_id，位置参数经 bind 透传。隔离验证，不连真实库。
 */
function makeClient(rows: unknown[], rowsAffected = 0, lastId?: bigint, columns: string[] = []) {
  const calls: { sql: string; args: unknown[] }[] = [];
  const execute = vi.fn(async (stmt: { sql: string; args?: unknown[] }) => {
    calls.push({ sql: stmt.sql, args: stmt.args ?? [] });
    return {
      columns,
      columnTypes: [],
      rows,
      rowsAffected,
      lastInsertRowid: lastId,
      toJSON: () => ({}),
    };
  });
  const batch = vi.fn(async (stmts: { sql: string; args?: unknown[] }[]) =>
    stmts.map((s, i) => ({
      columns,
      columnTypes: [],
      rows: [rows[i] ?? {}],
      rowsAffected,
      lastInsertRowid: lastId,
      toJSON: () => ({}),
    })),
  );
  return { calls, execute, batch };
}

function dbOf(client: ReturnType<typeof makeClient>): D1b {
  return new D1b(createTursoDbWithClient(client as never));
}

describe('Turso 后端适配', () => {
  it('first 取首行，all 映射 results 与 rows_read', async () => {
    const c = makeClient([{ uid: 1, name: 'a' }, { uid: 2, name: 'b' }]);
    const db = dbOf(c);
    const first = await db.prepare('SELECT * FROM u WHERE uid = ?').bind(1).first<{ uid: number }>();
    expect(first).toEqual({ uid: 1, name: 'a' });

    const all = await db.prepare('SELECT * FROM u').all();
    expect(all.results).toHaveLength(2);
    expect(all.meta.rows_read).toBe(2);
    expect(c.calls[0]!.args).toEqual([1]);
    expect(c.calls[1]!.sql).toBe('SELECT * FROM u');
  });

  it('run 映射 changes 与 last_row_id', async () => {
    const c = makeClient([], 1, 42n);
    const db = dbOf(c);
    const r = await db.prepare('INSERT INTO u (name) VALUES (?)').bind('x').run();
    expect(r.meta.changes).toBe(1);
    expect(r.meta.last_row_id).toBe(42);
  });

  it('位置数组行按 columns 还原为命名对象行，且克隆为可变对象', async () => {
    const c = makeClient([[1, '综合交流', 0], [2, '技术共享', 1]], 0, undefined, ['fid', 'name', 'accesson']);
    const db = dbOf(c);
    const all = await db.prepare('SELECT fid,name,accesson FROM bbs_forum').all();
    expect(all.results).toEqual([
      { fid: 1, name: '综合交流', accesson: 0 },
      { fid: 2, name: '技术共享', accesson: 1 },
    ]);
    // 克隆出的普通对象可原地改写（对齐 D1 可改行行为）
    const first = all.results[0] as Record<string, unknown>;
    first.icon_file = 'forum/1.jpg';
    expect(first.icon_file).toBe('forum/1.jpg');
  });

  it('batch 逐条映射为 results，计数合并为一次子请求', async () => {
    const c = makeClient([{ a: 1 }, { b: 2 }], 1);
    const db = dbOf(c);
    const stmts = [
      db.prepare('UPDATE u SET x=1 WHERE uid=?').bind(1),
      db.prepare('UPDATE u SET x=2 WHERE uid=?').bind(2),
    ];
    const res = await db.batch(stmts);
    expect(res).toHaveLength(2);
    expect(res[0]!.results[0]!).toEqual({ a: 1 });
    expect(c.batch).toHaveBeenCalledTimes(1);
    expect(db.stats.subrequests).toBe(1);
  });
});
