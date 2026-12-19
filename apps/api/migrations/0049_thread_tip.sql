-- 0049_thread_tip — 普通用户金币打赏（v20）
-- 复用 bbs_thread_reward 公开账本（详情接口下发、ThreadRewards 组件展示）：
--   biz_key 打赏幂等键（前端一次点击生成；管理员奖励为空串，不受唯一索引约束）
--   fee     平台抽成金币数（feeRate 百分比，0=不抽成）；作者实得 = gold - fee
-- 部分唯一索引：同一打赏者对同一主题的同一 biz_key 至多一行，双击/重试整批回滚。
ALTER TABLE bbs_thread_reward ADD COLUMN biz_key TEXT NOT NULL DEFAULT '';
ALTER TABLE bbs_thread_reward ADD COLUMN fee INTEGER NOT NULL DEFAULT 0;
CREATE UNIQUE INDEX IF NOT EXISTS uq_thread_reward_biz ON bbs_thread_reward (tid, uid, biz_key) WHERE biz_key <> '';
