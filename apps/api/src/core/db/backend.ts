/**
 * 数据库后端抽象：抹平 Cloudflare D1 与 Turso（libSQL）之间的驱动差异。
 *
 * 业务层只依赖本文件的 `DbLike` / `StmtLike` 面，不直接触碰 D1PreparedStatement 或
 * libSQL Client；切换后端只改工厂（./index.ts 的 createDb），业务路由/核心零改动。
 *
 * 两套后端都用标准 SQLite SQL（IN / COUNT / LEFT JOIN / LIMIT / 占位符 `?`），方言一致。
 */

/** 一条语句的读取结果（与 D1Result 对外消费面对齐：只取 results + meta.changes/rows_read/last_row_id） */
export interface StmtResult<T = unknown> {
  results: T[];
  meta: { changes: number; rows_read?: number; last_row_id?: number };
}

/** 与 D1PreparedStatement 同形的语句句柄（位置参数链式 bind） */
export interface StmtLike {
  bind(...values: unknown[]): StmtLike;
  /** 取首行；不传列名返回整行。Turso 后端不支持单列取值（业务未使用该重载）。 */
  first<C = unknown>(): Promise<C | null>;
  all<T = unknown>(): Promise<StmtResult<T>>;
  raw<T = unknown>(): Promise<T[]>;
  run(): Promise<{ meta: { changes: number; last_row_id?: number } }>;
}

/** 与 D1Database 同形的库句柄 */
export interface DbLike {
  prepare(sql: string): StmtLike;
  batch(stmts: StmtLike[]): Promise<StmtResult<unknown>[]>;
}

/* ============================ D1 后端适配 ============================ */

class D1Stmt implements StmtLike {
  constructor(
    private readonly d1: D1PreparedStatement,
    private readonly args: unknown[],
  ) {}

  bind(...values: unknown[]): StmtLike {
    return new D1Stmt(this.d1, [...this.args, ...values]);
  }

  private stmt(): D1PreparedStatement {
    return this.d1.bind(...this.args);
  }

  async first<C = unknown>(): Promise<C | null> {
    return (this.stmt().first<C>() ?? null) as C | null;
  }

  async all<T = unknown>(): Promise<StmtResult<T>> {
    const r = await this.stmt().all<T>();
    return { results: r.results, meta: r.meta };
  }

  async raw<T = unknown>(): Promise<T[]> {
    return this.stmt().raw<T>();
  }

  async run(): Promise<{ meta: { changes: number; last_row_id?: number } }> {
    const r = await this.stmt().run();
    return {
      meta: {
        changes: Number(r.meta?.changes ?? 0),
        last_row_id: r.meta?.last_row_id,
      },
    };
  }

  /** 暴露底层 D1 语句供 batch 合并单往返（D1 后端专用） */
  inner(): D1PreparedStatement {
    return this.stmt();
  }
}

/** D1 后端：包装环境绑定的 D1Database */
export class D1Db implements DbLike {
  constructor(private readonly db: D1Database) {}

  prepare(sql: string): StmtLike {
    return new D1Stmt(this.db.prepare(sql), []);
  }

  async batch(stmts: StmtLike[]): Promise<StmtResult<unknown>[]> {
    const inner = (stmts as unknown as D1Stmt[]).map((s) => s.inner());
    const res = await this.db.batch<unknown>(inner);
    return res.map((r) => ({ results: r.results, meta: r.meta }));
  }
}
