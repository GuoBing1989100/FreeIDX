-- 0046 附件级多币种购买幂等表（积分 / 金币 / 人民币）。
-- 背景：bbs_attach 自 0001 起即有 credits/golds/rmbs 三列；v5 仅 credits 走 bbs_point_log
-- biz_key='attach:{aid}:{uid}' 幂等，golds/rmbs 无账本，重复 GET 下载存在重复扣费风险。
-- 本表以 (aid,uid) 为主键记录「已购附件」，三币种统一幂等；历史 credits 购买仍可由
-- bbs_point_log 的 biz_key 识别（读取侧 UNION 兼容，无需回填）。
CREATE TABLE IF NOT EXISTS bbs_attach_purchase (
  aid INTEGER NOT NULL,
  uid INTEGER NOT NULL,
  credit_type INTEGER NOT NULL DEFAULT 1,
  price INTEGER NOT NULL DEFAULT 0,
  create_date INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (aid, uid)
);

CREATE INDEX IF NOT EXISTS bbs_attach_purchase_uid ON bbs_attach_purchase (uid);
