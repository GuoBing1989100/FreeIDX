-- 0043 帖子金币奖励公开账本：管理员按帖子质量发奖后，进帖所有人可见发放人 / 金额 / 备注 / 时间。
--   与 bbs_modlog(action='reward') 的区别：modlog 是管理审计日志（可能含内部字段、不直接面向访客），
--   本表是面向前台的公开奖励记录，详情接口按 tid 倒序下发，全员可读。
CREATE TABLE IF NOT EXISTS bbs_thread_reward (
  reward_id INTEGER PRIMARY KEY AUTOINCREMENT,
  tid INTEGER NOT NULL,
  uid INTEGER NOT NULL,
  author_uid INTEGER NOT NULL,
  gold INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  create_date INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_thread_reward_tid ON bbs_thread_reward (tid);
CREATE INDEX IF NOT EXISTS idx_thread_reward_uid ON bbs_thread_reward (uid);
