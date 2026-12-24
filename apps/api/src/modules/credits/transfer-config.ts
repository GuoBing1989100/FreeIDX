/**
 * 用户间转账开关（v25）：三币种转账（经验/金币/狗币）总闸门。
 *
 * 复用既有 KV 配置范式（与 tip_config / bounty_config 同构），不建新表、不加 D1 列：
 *  - KV 键 'transfer_config'，单行 JSON { enabled: 1|0 }，默认开启；
 *  - L0/L2 缓存（非 KV 白名单键，不写 KV），后台保存后 cache.del 即生效；
 *  - 关闭时：转账接口直接拒绝，个人中心面板不下发转账入口，前台隐藏转账卡。
 */
import type { D1b } from '../../core/db';
import type { Cache } from '../../core/cache';

export const TRANSFER_CONFIG_KEY = 'transfer_config';

export const TRANSFER_CONFIG_DEFAULTS = {
  enabled: 1,
} as const;

export interface TransferConfig {
  enabled: number;
}

export function normalizeTransferConfig(raw: unknown): TransferConfig {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const enabled = Math.trunc(Number(o.enabled ?? TRANSFER_CONFIG_DEFAULTS.enabled));
  return { enabled: enabled === 1 ? 1 : 0 };
}

/** 读取转账配置：L0/L2 缓存，后台保存后 cache.del 即生效。 */
export async function loadTransferConfig(cache: Cache, db: D1b): Promise<TransferConfig> {
  const cached = await cache.get<TransferConfig>(TRANSFER_CONFIG_KEY);
  if (cached && typeof cached === 'object') return normalizeTransferConfig(cached);
  const row = await db
    .prepare<{ v: string }>('SELECT v FROM bbs_kv WHERE k = ?')
    .bind(TRANSFER_CONFIG_KEY)
    .first<{ v: string }>();
  let cfg = normalizeTransferConfig({});
  if (row?.v) {
    try {
      cfg = normalizeTransferConfig(JSON.parse(row.v));
    } catch {
      /* 配置损坏时回落默认值（开启），不阻断转账读路径 */
    }
  }
  await cache.set(TRANSFER_CONFIG_KEY, cfg, 3600);
  return cfg;
}

export async function saveTransferConfig(db: D1b, cache: Cache, cfg: TransferConfig): Promise<void> {
  await db
    .prepare('REPLACE INTO bbs_kv (k,v,expiry) VALUES (?,?,0)')
    .bind(TRANSFER_CONFIG_KEY, JSON.stringify(cfg))
    .run();
  await cache.del(TRANSFER_CONFIG_KEY);
}
