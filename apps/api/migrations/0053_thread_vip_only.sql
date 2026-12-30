-- FreeIDX 0053_thread_vip_only — VIP 专属主题
-- vip_only=1：标题在列表/公开页可见，详情仅 VIP 组(gid=106) 可进入；作者/管理员(gid=1)/超版(gid=2) 豁免。
-- 与付费位 content_buy 独立、可叠加：先过 VIP 身份墙，再过付费购买墙。
ALTER TABLE bbs_thread ADD COLUMN vip_only INTEGER NOT NULL DEFAULT 0;
