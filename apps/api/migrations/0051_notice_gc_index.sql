-- #123 通知超期 GC：每日按 (isread, create_date) 清理已读旧通知。
-- 现有索引均以 recvuid 开头（用户视角查询），全局时间清理会全表扫描；补复合索引支撑 DELETE 范围扫描。
CREATE INDEX IF NOT EXISTS bbs_notice_gc ON bbs_notice (isread, create_date);
