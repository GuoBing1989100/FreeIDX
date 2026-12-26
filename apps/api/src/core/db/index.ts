/**
 * 数据访问封装（铁律 3）：per-request 查询计数 + 显式投影 + 游标分页原语。
 * 禁止 SELECT *：列表查询绝不触碰 message/message_fmt（§7）。
 *
 * 后端可插拔：本类只持有后端无关的 `DbLike`（D1 或 Turso，见 ./backend、./turso），
 * 业务路由不感知底层驱动。
 */
import type { BudgetStats } from './budget';
import { guardBeforeQuery, newStats } from './budget';
import { D1Db, type DbLike, type StmtLike, type StmtResult } from './backend';
import { createTursoDb } from './turso';
import type { Env } from '../../types/env';

/**
 * 读取结果的扫描行：优先后端回报的 `meta.rows_read`（SQLite 实际扫描行数，与免费层限额同口径），
 * 取不到（本地 mock / 旧环境 meta 缺字段）时回退返回结果长度，作为上界估算。
 */
function rowsReadOf<T>(r: StmtResult<T> | null | undefined): number {
  const metaRows = r?.meta?.rows_read;
  if (typeof metaRows === 'number' && metaRows >= 0) return metaRows;
  return r?.results?.length ?? 0;
}

export class D1b {
  readonly stats: BudgetStats = newStats();
  constructor(private readonly backend: DbLike) {}

  /** 包装一条语句；bind 保持链式 */
  prepare<T = unknown>(sql: string): Stmt<T> {
    return new Stmt<T>(this, this.backend.prepare(sql));
  }

  /** 多语句单往返：计 1 子请求、N 条查询（batch 语义，§7 DB.batch 合并） */
  async batch<T = unknown>(stmts: Stmt[]): Promise<StmtResult<T>[]> {
    this.count(1, stmts.length);
    const results = (await this.backend.batch(stmts.map((s) => s.backend()))) as StmtResult<T>[];
    for (const r of results) this.stats.rowsReadEstimate += rowsReadOf(r);
    return results;
  }

  /** 供中间件在响应头暴露实测计数（T3-7 runtime 面板数据源） */
  static of(db: D1Database): D1b {
    return new D1b(new D1Db(db));
  }

  count(sub: number, queries: number, rows = 0): void {
    guardBeforeQuery(this.stats);
    this.stats.d1Queries += queries;
    this.stats.subrequests += sub;
    this.stats.rowsReadEstimate += rows;
  }

  /** 手动 CPU 打点（哈希等纯计算，§8.4） */
  addCpu(ms: number): void {
    this.stats.cpuMsEstimate += ms;
  }
}

export class Stmt<T = unknown> {
  constructor(
    private readonly host: D1b,
    private readonly b: StmtLike,
  ) {}

  bind(...values: unknown[]): Stmt<T> {
    return new Stmt<T>(this.host, this.b.bind(...values));
  }

  /** @internal 暴露后端句柄供 batch 合并 */
  backend(): StmtLike {
    return this.b;
  }

  async first<C = T>(colName?: string): Promise<C | null> {
    this.host.count(1, 1, 1);
    // 列名重载仅 D1 后端支持；业务现未使用，Turso 后端返回整行后按列名取字段。
    const row = await this.b.first<C>();
    if (colName && row && typeof row === 'object') {
      return (row as Record<string, unknown>)[colName] as C;
    }
    return row;
  }

  async all(): Promise<StmtResult<T>> {
    this.host.count(1, 1);
    const r = await this.b.all<T>();
    this.host.stats.rowsReadEstimate += rowsReadOf(r);
    return r;
  }

  async raw<R = T>(): Promise<R[]> {
    this.host.count(1, 1);
    const r = await this.b.raw<R>();
    this.host.stats.rowsReadEstimate += r.length;
    return r;
  }

  /** 写语句执行：返回 changes / last_row_id 元信息（写路径不消费 results，仅 meta 有用） */
  async run(): Promise<{ meta: { changes: number; last_row_id?: number } }> {
    this.host.count(1, 1);
    return this.b.run();
  }
}

/**
 * 按环境选择后端：配置了 Turso 凭证优先 Turso；否则回退 D1 绑定（本地开发/灰度回退）。
 */
export function createDb(env: Env): D1b {
  if (env.TURSO_URL && env.TURSO_AUTH_TOKEN) {
    return new D1b(createTursoDb(env.TURSO_URL, env.TURSO_AUTH_TOKEN));
  }
  return D1b.of(env.DB);
}
