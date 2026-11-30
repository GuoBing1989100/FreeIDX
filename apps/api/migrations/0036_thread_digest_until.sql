-- 精华时效（版务设精华时写入到期时间）：
--   1 级 30 天 / 2 级 15 天 / 3 级 7 天；0 = 无到期时间（历史数据与「取消精华」）。
-- 到期由 cron 每 5 分钟档自动把 digest 归零（不依赖人工取消），列表无需在 SQL 里做 CASE。
ALTER TABLE bbs_thread ADD COLUMN digest_until INTEGER NOT NULL DEFAULT 0;
