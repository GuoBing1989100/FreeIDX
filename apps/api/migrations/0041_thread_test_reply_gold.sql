-- 0041 帖子测试标签 + 回复金币奖励：
--   test_status：互斥三态 0=无标签 / 1=已测可用 / 2=测试不可用，仅 gid∈{1,2} 可设置，列表/详情零 JOIN 直接下发。
--   reply_gold：回复奖励金币数，0=普通帖，>0=回复奖励帖（仅 gid∈{1,2} 发帖时可设）。
ALTER TABLE bbs_thread ADD COLUMN test_status INTEGER NOT NULL DEFAULT 0;
ALTER TABLE bbs_thread ADD COLUMN reply_gold INTEGER NOT NULL DEFAULT 0;
-- 回复金币发放账本：PK(tid,uid) 保证「每用户每帖仅首次回复得金币」，重复回复 INSERT 冲突即不发；
-- gold=实发快照、pid=获奖楼层，便于后台核对（golds 列本身无账本表，以此表留痕）。
CREATE TABLE bbs_reply_gold_log (
  tid INTEGER NOT NULL,
  uid INTEGER NOT NULL,
  pid INTEGER NOT NULL,
  gold INTEGER NOT NULL DEFAULT 0,
  create_date INTEGER NOT NULL,
  PRIMARY KEY (tid, uid)
);
CREATE INDEX bbs_reply_gold_log_uid ON bbs_reply_gold_log (uid);
