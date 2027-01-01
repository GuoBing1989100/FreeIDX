-- FreeIDX 0055_email_block — 一次性邮箱拦截统计
-- 后台「一次性邮箱」设置页的数据源：按 UTC 日 + 域名 + 命中规则聚合拦截次数，
-- 站长看「今天拦了哪些域名、被名单还是关键词拦的」，据此补黑名单。
-- 写路径一条原子 UPSERT（hits = hits + 1），并发下不丢计数；一天最多几十行。
CREATE TABLE bbs_email_block (
  ymd TEXT NOT NULL DEFAULT '',
  domain TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL DEFAULT '',
  hits INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (ymd, domain, reason)
);

CREATE INDEX idx_email_block_ymd ON bbs_email_block(ymd);
