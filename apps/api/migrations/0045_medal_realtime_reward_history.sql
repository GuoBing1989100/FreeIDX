-- 0045 军职勋章改为「按当前金币实时升降级」+ 回填 0043 之前的管理员金币奖励公开记录。
-- 1) 口径变更：金币军职按当前金币余额实时晋升/降级。系统自动授予（source='gold'）的勋章
--    在余额跌破阈值时回收；管理员手动配发（source='admin'/'manual'）与注册默认小兵
--    （source='register'，阈值 0 恒达标）不受影响。
UPDATE bbs_badge SET description = '当前金币达到 100 自动晋升，余额下降会实时降级'       WHERE badge_id = 7;
UPDATE bbs_badge SET description = '当前金币达到 500 自动晋升，余额下降会实时降级'       WHERE badge_id = 8;
UPDATE bbs_badge SET description = '当前金币达到 1500 自动晋升，余额下降会实时降级'      WHERE badge_id = 9;
UPDATE bbs_badge SET description = '当前金币达到 4000 自动晋升，余额下降会实时降级'      WHERE badge_id = 10;
UPDATE bbs_badge SET description = '当前金币达到 10000 自动晋升，余额下降会实时降级'     WHERE badge_id = 11;
UPDATE bbs_badge SET description = '当前金币达到 25000 自动晋升，余额下降会实时降级'     WHERE badge_id = 12;
UPDATE bbs_badge SET description = '当前金币达到 60000 自动晋升，余额下降会实时降级'     WHERE badge_id = 13;
UPDATE bbs_badge SET description = '当前金币达到 150000 自动晋升，余额下降会实时降级'  WHERE badge_id = 14;
UPDATE bbs_badge SET description = '当前金币达到 400000 自动晋升，余额下降会实时降级'    WHERE badge_id = 15;
UPDATE bbs_badge SET description = '当前金币达到 1000000 自动晋升，余额下降会实时降级'  WHERE badge_id = 16;
UPDATE bbs_badge SET description = '当前金币达到 3000000 荣登最高军职，余额下降会实时降级' WHERE badge_id = 17;

-- 2) 历史奖励回填：0043 之前管理员按帖发奖仅写 bbs_modlog(action='reward')。
--    早期 modlog 未存金额（无金额列、golds 无账本），故 gold 无法恢复（置 0，前端对 gold<=0 不显示 +N）；
--    发放人 uid / 帖子 tid / 备注 comment / 时间 create_date 可恢复，author_uid 取主题作者（主题已删则 0）。
--    NOT EXISTS 幂等：0043 之后 modlog 与 bbs_thread_reward 同事务写入，已存在的记录自动跳过，可重复执行。
INSERT INTO bbs_thread_reward (tid, uid, author_uid, gold, note, create_date)
SELECT m.tid,
       m.uid,
       COALESCE(t.uid, 0),
       COALESCE(m.rmbs, 0),
       m.comment,
       m.create_date
  FROM bbs_modlog m
  LEFT JOIN bbs_thread t ON t.tid = m.tid
 WHERE m.action = 'reward'
   AND m.tid > 0
   AND NOT EXISTS (
         SELECT 1 FROM bbs_thread_reward r
          WHERE r.tid = m.tid
            AND r.uid = m.uid
            AND r.create_date = m.create_date
            AND COALESCE(r.note, '') = COALESCE(m.comment, '')
       );
