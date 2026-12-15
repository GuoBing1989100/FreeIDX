-- 0042 徽章系统：后台可自制徽章 + 经验成长链 + 用户徽章关联
--   bbs_badge：徽章定义（后台 CRUD）。kind='exp' 经验成长链（按 need_exp 自动授予）；
--              kind='manual' 管理员自制/手动派发（need_exp=0，不参与自动同步）。
--              is_default=1 注册即得（通常为最低档初级徽章，读时兜底补发给老用户）。
--   bbs_user_badge：用户已获得徽章关联，PK(uid,badge_id) 防重复；source 记录来源 register/exp/admin。
--   经验链保留每一档（Lv1~Lv5 都在徽章墙），侧栏/帖子/楼层旁只展示 level 最高的一枚。
CREATE TABLE bbs_badge (
  badge_id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL DEFAULT '',
  icon TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT '#f59e0b',
  level INTEGER NOT NULL DEFAULT 1,
  need_exp INTEGER NOT NULL DEFAULT 0,
  description TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'manual',
  is_default INTEGER NOT NULL DEFAULT 0,
  sort INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  create_date INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE bbs_user_badge (
  uid INTEGER NOT NULL,
  badge_id INTEGER NOT NULL,
  level INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'admin',
  obtain_date INTEGER NOT NULL,
  PRIMARY KEY (uid, badge_id)
);
CREATE INDEX bbs_user_badge_badge ON bbs_user_badge (badge_id);
CREATE INDEX bbs_user_badge_uid ON bbs_user_badge (uid);

-- 出厂经验成长链（固定 id 幂等；后台可改/删/增，删除定义时级联清理用户关联）
INSERT OR IGNORE INTO bbs_badge
  (badge_id, name, icon, color, level, need_exp, description, kind, is_default, sort, enabled, create_date)
VALUES
  (1, '新手会员', '🌱', '#22c55e', 1, 0,     '注册即可获得的初级徽章',           'exp', 1, 10, 1, 0),
  (2, '活跃会员', '🥉', '#b45309', 2, 100,   '经验达到 100 自动获得',            'exp', 0, 20, 1, 0),
  (3, '资深会员', '🥈', '#64748b', 3, 500,   '经验达到 500 自动获得',            'exp', 0, 30, 1, 0),
  (4, '论坛达人', '🥇', '#d97706', 4, 2000,  '经验达到 2000 自动获得',           'exp', 0, 40, 1, 0),
  (5, '传奇元老', '👑', '#7c3aed', 5, 10000, '经验达到 10000 自动获得',          'exp', 0, 50, 1, 0);
