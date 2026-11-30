-- 用户自定义称号（后台管理员给用户挂的短标签，如「资源组」「VIP」「元老」）。
--
-- 与 v（认证头衔）区分：
--   * v 是 V 认证体系（用户申请/后台审批，头像旁 V 标），取值 '0'/数字；
--   * title 是纯展示文案，由管理员在后台用户编辑页直接填写，空串表示不显示。
-- 公开接口（bootstrap me / GET /api/users/:uid）下发，任何访客可见；
-- 因此这里只放 12 字以内的短语，不承载隐私信息。
ALTER TABLE bbs_user ADD COLUMN title TEXT NOT NULL DEFAULT '';
