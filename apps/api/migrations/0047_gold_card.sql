-- 0047_gold_card — 金币卡系统（v8）+ VIP 计划金币价 + 订单金币支付额。
-- 1) 金币卡：后台按 10/20/50/100 面额批量生成，前台输码兑换金币（与 VIP 卡 bbs_card 相互独立）。
-- 状态 status：0 未用 / 1 已用 / 2 已作废；expire_date=0 表示永久有效。
-- 注意：表体内不要写行尾 `--` 注释（SQLite 会保留进 sqlite_master，干扰 schema 快照的列级比对）。
CREATE TABLE IF NOT EXISTS bbs_gold_card (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  amount INTEGER NOT NULL DEFAULT 0,
  batch_no TEXT NOT NULL DEFAULT '',
  status INTEGER NOT NULL DEFAULT 0,
  redeemed_uid INTEGER NOT NULL DEFAULT 0,
  redeemed_date INTEGER NOT NULL DEFAULT 0,
  expire_date INTEGER NOT NULL DEFAULT 0,
  create_date INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_gold_card_status ON bbs_gold_card(status);
CREATE INDEX IF NOT EXISTS idx_gold_card_batch ON bbs_gold_card(batch_no);
CREATE INDEX IF NOT EXISTS idx_gold_card_redeemed ON bbs_gold_card(redeemed_uid);

-- 2) VIP 计划支持金币购买：gold_price=0 表示不支持金币兑换（仅人民币/卡密通道）。
ALTER TABLE bbs_vip_plan ADD COLUMN gold_price INTEGER NOT NULL DEFAULT 0;

-- 3) 订单实际金币支付额（provider='gold' 时写入；人民币/卡密单为 0），便于后台对账。
ALTER TABLE bbs_order ADD COLUMN pay_gold INTEGER NOT NULL DEFAULT 0;
