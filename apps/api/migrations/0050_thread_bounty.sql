-- 0050 悬赏帖（v21）：发帖时冻结金币，楼主/版主采纳最佳回复后结算给答主，取消或过期全额退款。
-- 与 0041 reply_gold（首次回复即发、无冻结/采纳/退款）相互独立：悬赏走「先托管、后采纳/退款」。
-- status：0=进行中（金币已冻结）/ 1=已采纳（结算给答主，含平台抽成）/ 2=过期退款 / 3=楼主或版主取消退款。
-- 一帖至多一条悬赏：tid 即主键，发帖时随主题同事务插入。
CREATE TABLE bbs_thread_bounty (
  tid            INTEGER PRIMARY KEY,
  uid            INTEGER NOT NULL DEFAULT 0,   -- 悬赏发起人（主题作者）
  amount         INTEGER NOT NULL DEFAULT 0,   -- 冻结金币总额（整数，发帖时快照）
  fee            INTEGER NOT NULL DEFAULT 0,   -- 采纳时平台抽成快照（金币，默认 0）
  status         INTEGER NOT NULL DEFAULT 0,
  accepted_pid   INTEGER NOT NULL DEFAULT 0,   -- 被采纳的回复楼层 pid
  accepted_uid   INTEGER NOT NULL DEFAULT 0,   -- 被采纳回复作者 uid
  operator_uid   INTEGER NOT NULL DEFAULT 0,   -- 采纳/取消操作者（版主代操作时记录；过期退款为 0）
  create_date    INTEGER NOT NULL DEFAULT 0,
  expire_date    INTEGER NOT NULL DEFAULT 0,   -- 到期时间戳；0=不过期（后台默认 7 天）
  settle_date    INTEGER NOT NULL DEFAULT 0    -- 采纳/退款结算时间戳
);
CREATE INDEX idx_bounty_uid ON bbs_thread_bounty (uid);
CREATE INDEX idx_bounty_status_expire ON bbs_thread_bounty (status, expire_date);
CREATE INDEX idx_bounty_accepted_uid ON bbs_thread_bounty (accepted_uid);
