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

/**
 * 不跨请求复用 client：compat 内部的 AsyncLock 把排队请求的 resolve 留在队列里，
 * 单例共享、并发多请求时会在 release 时跨请求上下文触发 continuation，workerd
 * 判定「跨请求 Promise 解析」并取消该请求（1101 / hung）。每请求新建一个 client，
 * 其内部锁不与其他请求交错，规避该兼容层竞态。serverless 驱动纯 fetch、无长连接，
 * 每请求新建没有连接复用成本。
 */
function client(url: string, authToken: string): Client {
  return createClient({ url, authToken });
}

interface TursoStatement {
  sql: string;
  args: InValue[];
}

/**
 * libSQL 返回的行是只读（冻结）对象；业务层存在原地改写行属性的老逻辑（如 loaders
 * 归一化 icon_file / icon_time），直接赋值会抛 TypeError。这里把每行浅拷贝成普通可变对象，
 * 与 D1 后端返回的可改行行为对齐（仅拷贝一层，嵌套引用保持原样，业务不深改）。
 */
function cloneRow<T>(row: T): T {
  if (row == null || typeof row !== 'object') return row;
  return { ...(row as Record<string, unknown>) } as T;
}

/**
 * serverless compat 客户端的 `rows` 是按 `columns` 顺序排布的位置数组（D1 / 裸 libSQL
 * 返回的是命名对象行）。这里按列名还原成对象行，业务层才能用 `f.fid` 这类列名取值；
 * 已是对象行或 columns 缺失时原样返回，兼容不同驱动形态。
 */
function rowToObject(row: unknown, columns?: string[]): Record<string, unknown> | unknown {
  if (row == null || typeof row !== 'object' || !Array.isArray(row)) return row;
  if (!columns || !columns.length) return row;
  const obj: Record<string, unknown> = {};
  columns.forEach((name, i) => {
    obj[name] = (row as unknown[])[i];
  });
  return obj;
}

/** 把一个 ResultSet 的位置数组行统一映射成对象行（含可变浅拷贝）。 */
function mapRows<T>(r: { rows: unknown[]; columns?: string[] }): T[] {
  return r.rows.map((row) => cloneRow(rowToObject(row, r.columns)) as T);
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
    const rows = mapRows<unknown>(r);
    return (rows[0] ?? null) as C;
  }

  async all<T = unknown>(): Promise<StmtResult<T>> {
    const r = await this.client.execute(this.statement);
    return {
      results: mapRows<T>(r),
      meta: { changes: r.rowsAffected, rows_read: r.rows.length },
    };
  }

  async raw<T = unknown>(): Promise<T[]> {
    const r = await this.client.execute(this.statement);
    return mapRows<T>(r);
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
        results: mapRows<unknown>(r),
        meta: { changes: r.rowsAffected, rows_read: r.rows.length },
      }));
    },
  };
}

/** Turso 后端工厂：凭证齐备时创建；isolate 内复用客户端 */
export function createTursoDb(url: string, authToken: string): DbLike {
  return createTursoDbWithClient(client(url, authToken));
}
