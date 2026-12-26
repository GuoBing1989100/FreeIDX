/**
 * Turso（libSQL）后端：用纯 fetch 的 serverless compat 客户端连接远程库。
 *
 * 连接：Workers isolate 内复用同一个 Client（serverless 驱动无长连接，纯 HTTPS 往返，
 * 可安全跨请求复用）；凭证来自 Workers secret，不进源码。
 *
 * 映射：libSQL ResultSet.rows → StmtResult.results；rowsAffected → meta.changes；
 * 扫描行统计回退返回行数（与 D1 缺 meta 时的估算口径一致，观测头同口径）。
 */
import { createClient, type Client, type InValue } from '@tursodatabase/serverless/compat';
import type { DbLike, StmtLike, StmtResult } from './backend';

let cached: Client | null = null;

function client(url: string, authToken: string): Client {
  if (!cached) cached = createClient({ url, authToken });
  return cached;
}

interface TursoStatement {
  sql: string;
  args: InValue[];
}

class TursoStmt implements StmtLike {
  constructor(
    private readonly client: Client,
    private readonly statement: TursoStatement,
  ) {}

  bind(...values: unknown[]): StmtLike {
    return new TursoStmt(this.client, {
      sql: this.statement.sql,
      args: [...this.statement.args, ...(values as InValue[])],
    });
  }

  toStatement(): TursoStatement {
    return this.statement;
  }

  async first<C = unknown>(): Promise<C | null> {
    const r = await this.client.execute(this.statement);
    return (r.rows[0] ?? null) as C | null;
  }

  async all<T = unknown>(): Promise<StmtResult<T>> {
    const r = await this.client.execute(this.statement);
    return {
      results: r.rows as T[],
      meta: { changes: r.rowsAffected, rows_read: r.rows.length },
    };
  }

  async raw<T = unknown>(): Promise<T[]> {
    const r = await this.client.execute(this.statement);
    return r.rows as T[];
  }

  async run(): Promise<{ meta: { changes: number; last_row_id?: number } }> {
    const r = await this.client.execute(this.statement);
    const lastRow = r.lastInsertRowid;
    return {
      meta: {
        changes: r.rowsAffected,
        last_row_id: lastRow === undefined ? undefined : Number(lastRow),
      },
    };
  }
}

/** 由现成客户端构建后端（单测注入 mock client 用） */
export function createTursoDbWithClient(c: Client): DbLike {
  return {
    prepare(sql: string): StmtLike {
      return new TursoStmt(c, { sql, args: [] });
    },
    async batch(stmts: StmtLike[]): Promise<StmtResult<unknown>[]> {
      const res = await c.batch((stmts as TursoStmt[]).map((s) => s.toStatement()));
      return res.map((r) => ({
        results: r.rows,
        meta: { changes: r.rowsAffected, rows_read: r.rows.length },
      }));
    },
  };
}

/** Turso 后端工厂：凭证齐备时创建；isolate 内复用客户端 */
export function createTursoDb(url: string, authToken: string): DbLike {
  return createTursoDbWithClient(client(url, authToken));
}
