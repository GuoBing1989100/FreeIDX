-- 0048_lottery — 发现页抽奖轮盘（v16）
-- 1) bbs_lottery_config 单行配置（id=1）：开关 / 开放模式 / 每日次数 / 抽奖消耗 / 每日时段 / 限时起止 / 文案。
-- 2) bbs_lottery_prize 奖品：reward_type 1=金币 2=经验 3=狗币(rmbs,分) 4=金币卡密；weight 权重；stock=-1 无限。
-- 3) bbs_lottery_record 抽奖流水：奖品快照 + 发放额/卡密 + 消耗 + biz_key 幂等（uid,biz_key 唯一）。
-- 注意：表体内不要写行尾 `--` 注释（SQLite 会保留进 sqlite_master，干扰 schema 快照列级比对）。

CREATE TABLE IF NOT EXISTS bbs_lottery_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL DEFAULT 0,
  mode INTEGER NOT NULL DEFAULT 0,
  daily_limit INTEGER NOT NULL DEFAULT 1,
  cost_credit_type INTEGER NOT NULL DEFAULT 2,
  cost_amount INTEGER NOT NULL DEFAULT 0,
  daily_start INTEGER NOT NULL DEFAULT 0,
  daily_end INTEGER NOT NULL DEFAULT 86400,
  start_at INTEGER NOT NULL DEFAULT 0,
  end_at INTEGER NOT NULL DEFAULT 0,
  title TEXT NOT NULL DEFAULT '',
  subtitle TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS bbs_lottery_prize (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL DEFAULT '',
  reward_type INTEGER NOT NULL DEFAULT 1,
  amount REAL NOT NULL DEFAULT 0,
  weight INTEGER NOT NULL DEFAULT 1,
  icon TEXT NOT NULL DEFAULT '',
  sort INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  stock INTEGER NOT NULL DEFAULT -1,
  win_count INTEGER NOT NULL DEFAULT 0,
  create_date INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_lottery_prize_enabled ON bbs_lottery_prize(enabled, sort);

CREATE TABLE IF NOT EXISTS bbs_lottery_record (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid INTEGER NOT NULL DEFAULT 0,
  prize_id INTEGER NOT NULL DEFAULT 0,
  prize_name TEXT NOT NULL DEFAULT '',
  reward_type INTEGER NOT NULL DEFAULT 1,
  reward_amount REAL NOT NULL DEFAULT 0,
  card_code TEXT NOT NULL DEFAULT '',
  cost INTEGER NOT NULL DEFAULT 0,
  biz_key TEXT NOT NULL DEFAULT '',
  create_date INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_lottery_record_biz ON bbs_lottery_record(uid, biz_key);
CREATE INDEX IF NOT EXISTS idx_lottery_record_uid ON bbs_lottery_record(uid, create_date);
CREATE INDEX IF NOT EXISTS idx_lottery_record_prize ON bbs_lottery_record(prize_id);

INSERT OR IGNORE INTO bbs_lottery_config
  (id, enabled, mode, daily_limit, cost_credit_type, cost_amount, daily_start, daily_end, start_at, end_at, title, subtitle, updated_at)
VALUES
  (1, 0, 0, 1, 2, 0, 0, 86400, 0, 0, '', '', 0);
