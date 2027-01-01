-- FreeIDX 0054_invite_code — 邀请码注册
-- kv setting.register_mode=1 时注册必填邀请码；一码一用（used_by=0 守卫保证并发下只有一人占到）。
-- 作废只删未使用码；已用码保留追溯（谁用哪个码注册）。
CREATE TABLE bbs_invite_code (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  note TEXT NOT NULL DEFAULT '',
  created_by INTEGER NOT NULL DEFAULT 0,
  create_date INTEGER NOT NULL DEFAULT 0,
  used_by INTEGER NOT NULL DEFAULT 0,
  used_date INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX idx_invite_code_used ON bbs_invite_code(used_by);
