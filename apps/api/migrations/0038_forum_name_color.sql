/**
 * 0038_forum_name_color：版块名颜色（逐版块可配，后台「版块」列表里选色）。
 *
 * name_color：存 #RRGGBB（统一小写），空串 = 未配置 → 前台沿用主题默认文字色。
 *
 * 只影响「名称的展示颜色」：版块栏（首页/版块页左侧导航）、版块页标题、
 * 列表里的版块标签、发现页版块网格。不参与排序、权限、SEO 取词。
 * 服务端读写都过 normForumColor 白名单（shared/forum-color），非法值落空串，
 * 避免任意字符串流进前端 style。
 */
ALTER TABLE bbs_forum ADD COLUMN name_color TEXT NOT NULL DEFAULT '';
