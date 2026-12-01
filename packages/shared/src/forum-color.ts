/**
 * 版块名颜色（0038_forum_name_color）：
 * 后台逐版块配一个 #RRGGBB，前台版块栏 / 版块页标题 / 列表里的版块标签统一用它上色。
 *
 * 白名单只认 6 位十六进制：这个值会直接进 `style.color`，宁可丢弃也不让任意字符串
 * 流进样式（CSS 注入面）。空串 = 未配置，各主题用自己的默认文字色。
 */
export const FORUM_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

/** 任意输入 → 规范化的 #rrggbb（小写）；空/非法 → ''（= 不配置） */
export function normForumColor(raw: unknown): string {
  const v = String(raw ?? '').trim().toLowerCase();
  return FORUM_COLOR_RE.test(v) ? v : '';
}
