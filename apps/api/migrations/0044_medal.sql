-- 0044 军职勋章系统：复用 bbs_badge / bbs_user_badge，kind='gold' 表示金币递进勋章。
-- need_gold 为金币阈值（当前金币余额达到即授予，已获得的勋章永久保留，不随消费回收）。
-- 12 级军职：小兵 → 屯长 → 军侯 → 司马 → 都尉 → 校尉 → 中郎将 → 骠骑将军 → 车骑将军 → 卫将军 → 大将军 → 最高军职。

ALTER TABLE bbs_badge ADD COLUMN need_gold INTEGER NOT NULL DEFAULT 0;

INSERT OR IGNORE INTO bbs_badge
  (badge_id, name, icon, color, level, need_exp, need_gold, description, kind, is_default, sort, enabled, create_date)
VALUES
  (6,  '小兵',       '🪖', '#94a3b8', 1,  0, 0,       '初入军营，注册即得的最低军职',           'gold', 1, 60, 1, CAST(strftime('%s','now') AS INTEGER)),
  (7,  '屯长',       '🔰', '#a16207', 2,  0, 100,     '金币达到 100 自动晋升',                  'gold', 0, 61, 1, CAST(strftime('%s','now') AS INTEGER)),
  (8,  '军侯',       '🎖️', '#b45309', 3,  0, 500,     '金币达到 500 自动晋升',                  'gold', 0, 62, 1, CAST(strftime('%s','now') AS INTEGER)),
  (9,  '司马',       '🗡️', '#64748b', 4,  0, 1500,    '金币达到 1500 自动晋升',                 'gold', 0, 63, 1, CAST(strftime('%s','now') AS INTEGER)),
  (10, '都尉',       '⚔️', '#475569', 5,  0, 4000,    '金币达到 4000 自动晋升',                 'gold', 0, 64, 1, CAST(strftime('%s','now') AS INTEGER)),
  (11, '校尉',       '🏅', '#ca8a04', 6,  0, 10000,   '金币达到 10000 自动晋升',                'gold', 0, 65, 1, CAST(strftime('%s','now') AS INTEGER)),
  (12, '中郎将',     '🎗️', '#d97706', 7,  0, 25000,   '金币达到 25000 自动晋升',                'gold', 0, 66, 1, CAST(strftime('%s','now') AS INTEGER)),
  (13, '骠骑将军',   '🐎', '#dc2626', 8,  0, 60000,   '金币达到 60000 自动晋升',                'gold', 0, 67, 1, CAST(strftime('%s','now') AS INTEGER)),
  (14, '车骑将军',   '🏇', '#b91c1c', 9,  0, 150000,  '金币达到 150000 自动晋升',               'gold', 0, 68, 1, CAST(strftime('%s','now') AS INTEGER)),
  (15, '卫将军',     '🏰', '#7c3aed', 10, 0, 400000,  '金币达到 400000 自动晋升',               'gold', 0, 69, 1, CAST(strftime('%s','now') AS INTEGER)),
  (16, '大将军',     '👑', '#a21caf', 11, 0, 1000000, '金币达到 1000000 自动晋升',              'gold', 0, 70, 1, CAST(strftime('%s','now') AS INTEGER)),
  (17, '最高军职',   '🦅', '#f59e0b', 12, 0, 3000000, '金币达到 3000000 荣登最高军职',          'gold', 0, 71, 1, CAST(strftime('%s','now') AS INTEGER));
