/**
 * 0039_forum_show_locked：无权限时是否仍显示版块入口（逐版块开关）。
 *
 * show_locked 默认 0 = 历史行为（没有 allowread 的版块在导航里完全不出现）；
 * 置 1 = bootstrap 额外下发该版块的「入口占位」（只有 fid/名称/图标/颜色，不含简介、
 * 公告、主题数、今日帖），前台导航里照常可见；点进去由版块页接口返回 NO_PERMISSION，
 * 前端渲染「仅会员可见」提示页 —— 即「看得到、进不去」，而不是「整块消失」。
 *
 * 只影响导航展示，不改变任何读权限判定：帖子列表、详情、搜索、SEO 仍按 allowread 过滤。
 */
ALTER TABLE bbs_forum ADD COLUMN show_locked INTEGER NOT NULL DEFAULT 0;
