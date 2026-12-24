-- 0052 lottery big-win config（v24）：大奖上榜门槛与公示条数后台可调；公示纳入全部发奖类型。
-- threshold 对各奖品原始数额比较（金币/经验为数值，狗币按分存，金币卡为面额）；limit 为榜单展示条数上限。
ALTER TABLE bbs_lottery_config ADD COLUMN big_win_threshold INTEGER NOT NULL DEFAULT 50;
ALTER TABLE bbs_lottery_config ADD COLUMN big_win_limit INTEGER NOT NULL DEFAULT 10;
