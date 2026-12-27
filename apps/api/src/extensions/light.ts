/**
 * light 简蓝主题插件：前台主题的**配置面**扩展。
 *
 * 主题的前台页面已在 apps/web 内置（无需插件注入 DOM），
 * 本插件只承担主题后台设置页承载的配置项，
 * 经契约⑦ bootstrap:contribute 随核心一次下发到 `ext.light`，前台据此渲染：
 *  - 发现页（disc_page）与轮播图（slides 文本配置）
 *  - 友情链接（links 文本配置）
 *  - 标签定义（idx_tag：后台集中定义 → 每帖 tags 文本；发帖选标签、列表/详情徽章、版块筛选）
 *  - 顶部导航/列表样式/摘要/最后回复/底栏/回顶/字体/暗色时段等主题设置
 *
 * 配置键（勿改名，与 ext:light:config 一一对应）：
 *  disc_page / slides / links / tags / dock_switch / show_all_reply / back_top / thread_list_style /
 *  thread_summary / thread_summary_pic / thread_summary_word / pre_next_thread / thread_forum_name /
 *  thread_last_reply / thread_rank_card / hot_favorite_card / hot_favorite_count /
 *  hot_favorite_days / body_font_style / user_bg_switch / user_bg_num / dark_mode_switch / dark_time_1 / dark_time_2
 */
import type { ExtSchema } from '@freeidx/shared';
import type { ExtensionApi, ExtensionModule } from '../core/extensions/registry';
import { loadExtConfig } from '../core/ext-store';
import { L } from '../core/i18n';
import type { D1b } from '../core/db';
import type { Cache } from '../core/cache';

export const LIGHT_EXT_ID = 'light';

export interface LightSlide {
  name: string;
  url: string;
  pic: string;
}
interface LightLink {
  name: string;
  url: string;
}
interface LightTag {
  name: string;
  style: string;
}

/** bootstrap ext.light 载荷（前台读此渲染，停用则整体消失零残留） */
interface LightPayload {
  enabled: true;
  /** 发现页开关 */
  discPage: boolean;
  /** 发现页轮播（每行 名称|链接|图片） */
  slides: LightSlide[];
  /** 友情链接（每行 名称|链接） */
  links: LightLink[];
  /** 标签定义（每行 名称|样式） */
  tags: LightTag[];
  /** 帖子页「上一篇/下一篇」双卡（出厂默认关） */
  preNextThread: boolean;
  /** 列表图片组张数 3/6/9（出厂 3） */
  summaryPic: number;
  /** 移动端底部导航栏 */
  dockSwitch: boolean;
  /** 楼层「查看所有回复」入口 */
  showAllReply: boolean;
  /** 右缘回到顶部 */
  backTop: boolean;
  /** 主题列表样式 1/2/3 */
  threadListStyle: 1 | 2 | 3;
  /** 列表摘要 */
  threadSummary: boolean;
  /** 列表摘要字数（默认 100；0 = 不显示摘要行） */
  summaryWord: number;
  /** 列表显示版块名 */
  threadForumName: boolean;
  /** 列表显示最后回复 */
  threadLastReply: boolean;
  /** 侧栏帖子排行卡 */
  threadRankCard: boolean;
  /** 侧栏「热门收藏」卡（出厂默认关） */
  hotFavoriteCard: boolean;
  /** 热门收藏条数（hot_favorite_count，默认 10） */
  hotFavoriteCount: number;
  /** 热门收藏统计窗口天数（默认 30） */
  hotFavoriteDays: number;
  /** 回复点赞开关（出厂默认开） */
  postLike: boolean;
  /** 帖子内「热门回复」卡（出厂默认开） */
  hotLikePost: boolean;
  /** 热门回复点赞阈值（hot_like_post_low_count，默认 10） */
  hotLikePostLowCount: number;
  /** 热门回复条数（hot_like_post_size，默认 5） */
  hotLikePostSize: number;
  /** 热门回复是否包含主贴（hot_like_isfirst，出厂默认否） */
  hotLikeIsFirst: boolean;
  /** 登录/注册页公告 */
  loginAnnouncement: string;
  /** 快捷回复上方公告 */
  commentAnnouncement: string;
  /** 发帖页公告 */
  postAnnouncement: string;
  /** 页脚一级文案（footer_one_content） */
  footerOneContent: string;
  /** 页脚二级文案（footer_two_content） */
  footerTwoContent: string;
  /** 页脚联系 QQ */
  footerContactQq: string;
  /** 页脚联系微信（微信号） */
  footerContactWx: string;
  /** 页脚联系邮箱 */
  footerContactEmail: string;
  /** 发现页标题（disc_page_title，默认「发现」） */
  discPageTitle: string;
  /** 楼层号显示（post_show_floors，出厂默认开） */
  postShowFloors: boolean;
  /** 回帖时间换行显示（post_show_time：0=用户名后同行，1=下方独立行） */
  postShowTime: boolean;
  /** 楼层操作区位置（post_func_position：0=头部行，1=正文下方） */
  postFuncPosition: 0 | 1;
  /** 帖内左侧悬浮工具栏（thread_left_switch，出厂默认开） */
  threadLeftSwitch: boolean;
  /** 帖子页顶部面包屑条（默认开以保留现有版式） */
  threadTopNav: boolean;
  /** 回帖成功后整页刷新（thread_reply_reload；0=AJAX 增量插入） */
  threadReplyReload: boolean;
  /** 列表标题字号 px（thread_subject_size，默认 14） */
  threadSubjectSize: number;
  /** 首页右栏用户信息卡（index_userinfo，出厂默认开） */
  indexUserinfo: boolean;
  /** 首页右栏站点数据卡（site_info_total，出厂默认开） */
  siteInfoTotal: boolean;
  /** 列表「新帖」角标（new_thread：当天发布显示 jb-pink 徽章） */
  newThread: boolean;
  /** 帖子页脚版权/许可信息（thread_footer_info） */
  threadFooterInfo: boolean;
  /** 帖子页脚信息内容（thread_footer_info_content） */
  threadFooterInfoContent: string;
  /** 登录/注册/找回页左栏背景图（login_page_banner，空=默认 login_bg.png） */
  loginPageBanner: string;
  /** 页脚 Logo（footer_icon_show，出厂默认开） */
  footerIconShow: boolean;
  /** 页脚版权行（theme_copyright_switch，出厂默认开） */
  themeCopyrightSwitch: boolean;
  /** 顶栏搜索框（默认开以保留现有版式） */
  navSearchForm: boolean;
  /** 顶栏金币/积分显示（默认开） */
  headerGoldCount: boolean;
  /** 楼层快捷 @ 提及（thread_quick_at） */
  threadQuickAt: boolean;
  /** 正文字体 0=默认 1=鸿蒙 2=得意黑 */
  bodyFontStyle: 0 | 1 | 2;
  /** 主页背景开关（开启后用户可选预设背景并应用到个人卡/主页） */
  userBgSwitch: boolean;
  /** 可选背景数量（默认 9：/theme-light/bgimg/bg-1..N.png） */
  userBgNum: number;
  /** 暗色模式（含按时段自动） */
  darkMode: boolean;
  /** 夜间起始小时（如 19） */
  darkTime1: number;
  /** 夜间结束小时（如 7） */
  darkTime2: number;
  /** 全站配色强制档：0=跟随访客（白/暗/自动由访客决定） 1=强制日间（白） 2=强制夜间（暗） */
  themeMode: 0 | 1 | 2;
  /** 顶栏语言切换按钮（多语言站才有意义） */
  langSwitch: boolean;
  /** 顶栏「发新帖」按钮 */
  headerCreateBtn: boolean;
  /** 顶栏通知铃铛（含未读红点） */
  headerNoticeIcon: boolean;
}

/** 标签样式白名单（对齐 idx_tag 的 badge-* 取值，缺省 primary） */
const TAG_STYLES = [
  'primary',
  'secondary',
  'success',
  'danger',
  'warning',
  'info',
  'dark',
  'light',
];

/** 多行文本 → 结构数组：每行按 | 切段（trim），空行与字段不足的行丢弃 */
function lines(text: unknown): string[][] {
  return String(text ?? '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => l.split('|').map((s) => s.trim()));
}

function parseSlides(config: Record<string, unknown>): LightSlide[] {
  const out: LightSlide[] = [];
  for (const p of lines(config.slides)) {
    const [name = '', url = '', pic = ''] = p;
    if (pic) out.push({ name, url, pic });
    if (out.length >= 8) break;
  }
  return out;
}

function parseLinks(config: Record<string, unknown>): LightLink[] {
  const out: LightLink[] = [];
  for (const p of lines(config.links)) {
    const [name = '', url = ''] = p;
    if (name && url) out.push({ name, url });
    if (out.length >= 20) break;
  }
  return out;
}

function parseTags(config: Record<string, unknown>): LightTag[] {
  const out: LightTag[] = [];
  for (const p of lines(config.tags)) {
    const name = (p[0] ?? '').slice(0, 12);
    if (!name) continue;
    const style = p[1];
    out.push({ name, style: style && TAG_STYLES.includes(style) ? style : 'primary' });
    if (out.length >= 30) break;
  }
  return out;
}

/** 开关语义：默认开（defaultOn），显式写入 0 才关 */
const on = (v: unknown, defaultOn: boolean): boolean =>
  v === undefined || v === '' ? defaultOn : Number(v) === 1;

/** 文本配置：去首尾空白（保留内部换行，供页脚/公告多行文案） */
const txt = (v: unknown): string => String(v ?? '').trim();

/** 配置 → 载荷（缺省即「出厂演示形态」：发现页/底栏/回顶/排行卡开，字体默认、暗色开） */
export function parseLightConfig(config: Record<string, unknown>): LightPayload {
  const styleN = Number(config.thread_list_style);
  const fontN = Number(config.body_font_style);
  const picN = Number(config.thread_summary_pic);
  const hour = (v: unknown, dft: number): number => {
    const n = Math.floor(Number(v));
    return Number.isFinite(n) && n >= 0 && n <= 23 ? n : dft;
  };
  return {
    enabled: true,
    discPage: on(config.disc_page, true),
    slides: parseSlides(config),
    links: parseLinks(config),
    tags: parseTags(config),
    preNextThread: on(config.pre_next_thread, false),
    summaryPic: picN === 6 || picN === 9 ? picN : 3,
    dockSwitch: on(config.dock_switch, true),
    showAllReply: on(config.show_all_reply, true),
    backTop: on(config.back_top, true),
    threadListStyle: styleN === 2 || styleN === 3 ? (styleN as 2 | 3) : 1,
    threadSummary: on(config.thread_summary, true),
    summaryWord:
      config.thread_summary_word === undefined || config.thread_summary_word === ''
        ? 100
        : Math.min(500, Math.max(0, Math.floor(Number(config.thread_summary_word)) || 0)),
    threadForumName: on(config.thread_forum_name, true),
    threadLastReply: on(config.thread_last_reply, true),
    threadRankCard: on(config.thread_rank_card, true),
    hotFavoriteCard: on(config.hot_favorite_card, false),
    hotFavoriteCount: Math.min(
      50,
      Math.max(1, Math.floor(Number(config.hot_favorite_count)) || 10),
    ),
    hotFavoriteDays: Math.min(365, Math.max(1, Math.floor(Number(config.hot_favorite_days)) || 30)),
    postLike: on(config.post_like_switch, true),
    hotLikePost: on(config.hot_like_post_switch, true),
    hotLikePostLowCount: Math.min(
      999,
      Math.max(1, Math.floor(Number(config.hot_like_post_low_count)) || 10),
    ),
    hotLikePostSize: Math.min(50, Math.max(1, Math.floor(Number(config.hot_like_post_size)) || 5)),
    hotLikeIsFirst: on(config.hot_like_isfirst, false),
    loginAnnouncement: txt(config.login_announcement),
    commentAnnouncement: txt(config.comment_announcement),
    postAnnouncement: txt(config.post_announcement),
    footerOneContent: txt(config.footer_one_content),
    footerTwoContent: txt(config.footer_two_content),
    footerContactQq: txt(config.footer_contact_qq),
    footerContactWx: txt(config.footer_contact_wx),
    footerContactEmail: txt(config.footer_contact_email),
    discPageTitle: txt(config.disc_page_title),
    postShowFloors: on(config.post_show_floors, true),
    postShowTime: on(config.post_show_time, false),
    postFuncPosition: Number(config.post_func_position) === 1 ? 1 : 0,
    threadLeftSwitch: on(config.thread_left_switch, true),
    threadTopNav: on(config.thread_top_nav, true),
    threadReplyReload: on(config.thread_reply_reload, false),
    threadSubjectSize: Math.min(
      24,
      Math.max(12, Math.floor(Number(config.thread_subject_size)) || 14),
    ),
    indexUserinfo: on(config.index_userinfo, true),
    siteInfoTotal: on(config.site_info_total, true),
    newThread: on(config.new_thread, false),
    threadFooterInfo: on(config.thread_footer_info, false),
    threadFooterInfoContent: txt(config.thread_footer_info_content),
    loginPageBanner: txt(config.login_page_banner),
    footerIconShow: on(config.footer_icon_show, true),
    themeCopyrightSwitch: on(config.theme_copyright_switch, true),
    navSearchForm: on(config.nav_search_form, true),
    headerGoldCount: on(config.header_gold_count, true),
    threadQuickAt: on(config.thread_quick_at, false),
    bodyFontStyle: fontN === 1 || fontN === 2 ? (fontN as 1 | 2) : 0,
    userBgSwitch: on(config.user_bg_switch, true),
    userBgNum: Math.min(20, Math.max(1, Math.floor(Number(config.user_bg_num)) || 9)),
    darkMode: on(config.dark_mode_switch, true),
    darkTime1: hour(config.dark_time_1, 19),
    darkTime2: hour(config.dark_time_2, 7),
    /* 全站配色：1/2 为站长强制档（忽略访客本地选择与自动时段），其余一律回落到「跟随访客」 */
    themeMode: ((): 0 | 1 | 2 => {
      const n = Number(config.theme_mode);
      return n === 1 ? 1 : n === 2 ? 2 : 0;
    })(),
    langSwitch: on(config.lang_switch, true),
    headerCreateBtn: on(config.header_create_btn, true),
    headerNoticeIcon: on(config.header_notice_icon, true),
  };
}

const LIGHT_SCHEMA: ExtSchema = {
  brief: L('简蓝主题设置：发现页/轮播图/友情链接/标签/移动底栏/回顶/列表样式/字体/暗色模式。', '簡藍主題設定：探索頁/輪播圖/友站連結/標籤/行動底欄/返回頂端/清單樣式/字型/深色模式。'),
  intro: L('简蓝主题的前台页面已内置；此处的设置等同于主题后台的设置页。全部留空即为出厂默认形态：发现页开、轮播与友链为空、列表样式 1、鸿蒙字体、暗色模式开（19 时—次日 7 时自动）。', '簡藍主題的前端頁面已內建；此處的設定等同於主題後台的設定頁。全部留空即為出廠預設狀態：探索頁開啟、輪播與友站連結為空、清單樣式 1、鴻蒙字型、深色模式開啟（19 時—隔天 7 時自動）。'),
  fields: [
    {
      key: 'disc_page',
      type: 'switch',
      label: L('发现页', '探索頁'),
      onValue: 1,
      offValue: 0,
      defaultOn: true,
      help: L('开启后顶栏出现「发现」入口，/discovery 展示轮播图、三列聚合与全部版块。', '開啟後頂欄會出現「探索」入口，/discovery 頁面展示輪播圖、三欄聚合與全部版塊。'),
    },
    {
      key: 'slides',
      type: 'textarea',
      rows: 4,
      label: L('发现页轮播图', '探索頁輪播圖'),
      placeholder: L('每行一条：名称|链接|图片地址', '每行一則：名稱|連結|圖片網址'),
      help: L('4 秒自动播放、高 18rem、cover 裁切；最多 8 条。', '4 秒自動播放、高度 18rem、cover 裁切；最多 8 則。'),
    },
    {
      key: 'links',
      type: 'textarea',
      rows: 4,
      label: L('友情链接', '友站連結'),
      placeholder: L('每行一条：名称|链接', '每行一則：名稱|連結'),
      help: L('渲染在顶栏导航尾部与页脚，最多 20 条。', '顯示於頂欄導覽尾端與頁腳，最多 20 則。'),
    },
    {
      key: 'tags',
      type: 'textarea',
      rows: 4,
      label: L('标签定义', '標籤定義'),
      placeholder: L('每行一条：名称|样式(primary/secondary/success/danger/warning/info/dark/light)', '每行一則：名稱|樣式(primary/secondary/success/danger/warning/info/dark/light)'),
      help: L('发帖时可选（每帖最多 4 个），列表/详情显示为徽章，版块页可按标签筛选。', '發帖時可選（每帖最多 4 個），清單/詳情頁顯示為徽章，版塊頁可依標籤篩選。'),
    },
    {
      key: 'thread_list_style',
      type: 'text',
      label: L('主题列表样式（1/2/3）', '主題清單樣式（1/2/3）'),
      placeholder: '1',
      help: L('1=头像+摘要+图片组（默认）；2=无头像，作者时间在标题上方；3=紧凑单行（版块名+作者+最后回复）。', '1=頭像+摘要+圖片組（預設）；2=無頭像，作者與時間在標題上方；3=緊湊單行（版塊名+作者+最後回復）。'),
    },
    {
      key: 'thread_summary',
      type: 'switch',
      label: L('列表显示摘要与图片组', '清單顯示摘要與圖片組'),
      onValue: 1,
      offValue: 0,
      defaultOn: true,
      help: L('关闭后列表仅剩标题与统计行。', '關閉後清單僅剩標題與統計行。'),
    },
    {
      key: 'thread_summary_word',
      type: 'text',
      label: L('列表摘要字数（0 = 不显示）', '清單摘要字數（0 = 不顯示）'),
      placeholder: '100',
      help: L('列表标题下首帖纯文本摘要的截断字数，缺省 100，最大 500；填 0 则不显示摘要行。', '清單標題下首帖純文字摘要的截斷字數，預設 100，最大 500；填 0 則不顯示摘要行。'),
    },
    {
      key: 'thread_summary_pic',
      type: 'text',
      label: L('列表图片组张数（3/6/9）', '清單圖片組張數（3/6/9）'),
      placeholder: '3',
      help: L('样式 1 列表在标题下渲染首帖图片缩略图，可选 3/6/9 张（缺省 3）。', '樣式 1 的清單會在標題下顯示首帖圖片縮圖，可選 3/6/9 張（預設 3）。'),
    },
    {
      key: 'pre_next_thread',
      type: 'switch',
      label: L('帖子页上一篇/下一篇', '帖子頁上一篇/下一篇'),
      onValue: 1,
      offValue: 0,
      defaultOn: false,
      help: L('开启后帖子楼层列表上方显示同版块上一篇/下一篇双卡。', '開啟後帖子樓層清單上方會顯示同版塊上一篇/下一篇雙卡片。'),
    },
    {
      key: 'thread_forum_name',
      type: 'switch',
      label: L('列表显示版块名', '清單顯示版塊名'),
      onValue: 1,
      offValue: 0,
      defaultOn: true,
      help: L('首页列表在时间后追加版块链接。', '首頁清單會在時間後追加版塊連結。'),
    },
    {
      key: 'thread_last_reply',
      type: 'switch',
      label: L('列表显示最后回复', '清單顯示最後回復'),
      onValue: 1,
      offValue: 0,
      defaultOn: true,
      help: L('列表右下角显示最后回复者头像/名字/时间。', '清單右下角顯示最後回復者的頭像/名稱/時間。'),
    },
    {
      key: 'thread_rank_card',
      type: 'switch',
      label: L('侧栏帖子排行卡', '側欄帖子排行卡'),
      onValue: 1,
      offValue: 0,
      defaultOn: true,
      help: L('首页侧栏「总排行/周排行」，版块页与帖子页「版块热门」。', '首頁側欄的「總排行/週排行」，版塊頁與帖子頁的「版塊熱門」。'),
    },
    {
      key: 'hot_favorite_card',
      type: 'switch',
      label: L('侧栏热门收藏卡', '側欄熱門收藏卡'),
      onValue: 1,
      offValue: 0,
      defaultOn: false,
      help: L('开启后首页侧栏显示「热门收藏」卡（主题 + 收藏数），出厂默认关。', '開啟後首頁側欄會顯示「熱門收藏」卡片（主題 + 收藏數），出廠預設為關閉。'),
    },
    {
      key: 'hot_favorite_count',
      type: 'text',
      label: L('热门收藏条数', '熱門收藏筆數'),
      placeholder: '10',
      help: L('取值 1—50，缺省 10。', '取值 1—50，預設 10。'),
    },
    {
      key: 'hot_favorite_days',
      type: 'text',
      label: L('热门收藏统计天数', '熱門收藏統計天數'),
      placeholder: '30',
      help: L('仅统计最近 N 天内的收藏，1—365，缺省 30。', '僅統計最近 N 天內的收藏，1—365，預設 30。'),
    },
    {
      key: 'post_like_switch',
      type: 'switch',
      label: L('回复点赞', '回復按讚'),
      onValue: 1,
      offValue: 0,
      defaultOn: true,
      help: L('开启后每个楼层出现点赞按钮与计数，登录用户可点赞/取消。', '開啟後每個樓層會出現按讚按鈕與計數，已登入的使用者可按讚/取消。'),
    },
    {
      key: 'hot_like_post_switch',
      type: 'switch',
      label: L('帖子内「热门回复」卡', '帖子內「熱門回復」卡'),
      onValue: 1,
      offValue: 0,
      defaultOn: true,
      help: L('帖子第 1 页回复列表上方显示「热门回复」卡（按点赞数排序）。', '帖子第 1 頁回復清單上方顯示「熱門回復」卡片（依按讚數排序）。'),
    },
    {
      key: 'hot_like_post_low_count',
      type: 'text',
      label: L('热门回复点赞阈值', '熱門回復按讚門檻'),
      placeholder: '10',
      help: L('点赞数达到该值的回复才进热门卡，缺省 10。', '按讚數達到該值的回復才會進入熱門卡，預設 10。'),
    },
    {
      key: 'hot_like_post_size',
      type: 'text',
      label: L('热门回复条数', '熱門回復筆數'),
      placeholder: '5',
      help: L('热门卡最多展示条数，缺省 5。', '熱門卡最多顯示的筆數，預設 5。'),
    },
    {
      key: 'hot_like_isfirst',
      type: 'switch',
      label: L('热门回复包含主贴', '熱門回復包含主帖'),
      onValue: 1,
      offValue: 0,
      defaultOn: false,
      help: L('开启后主贴也可进热门卡，缺省仅热门回复。', '開啟後主帖也可進入熱門卡，預設僅限熱門回復。'),
    },
    {
      key: 'dock_switch',
      type: 'switch',
      label: L('移动端底部导航栏', '行動端底部導覽列'),
      onValue: 1,
      offValue: 0,
      defaultOn: true,
      help: L('手机端底部固定五格导航（首页/发现/发帖/消息/我的）。', '手機端底部固定的五格導覽（首頁/探索/發帖/訊息/我的）。'),
    },
    {
      key: 'show_all_reply',
      type: 'switch',
      label: L('楼层「查看所有回复」', '樓層「查看所有回復」'),
      onValue: 1,
      offValue: 0,
      defaultOn: true,
      help: L('楼层头部出现「查看所有回复」入口，弹层列出直接回复该楼的全部回帖（每页 20）。出厂默认开（便于直接体验）。', '樓層頂部會出現「查看所有回復」入口，彈出層列出直接回復該樓的全部回帖（每頁 20）。出廠預設開啟（便於直接體驗）。'),
    },
    {
      key: 'back_top',
      type: 'switch',
      label: L('右缘回到顶部', '右緣回到頂端'),
      onValue: 1,
      offValue: 0,
      defaultOn: true,
      help: L('滚动后右缘出现半圆角按钮。', '捲動後右緣會出現半圓角按鈕。'),
    },
    {
      key: 'body_font_style',
      type: 'text',
      label: L('正文字体（0/1/2）', '內文字型（0/1/2）'),
      placeholder: '0',
      help: L('0=系统默认；1=HarmonyOS Sans（鸿蒙）；2=得意黑（SmileySans-Oblique）。', '0=系統預設；1=HarmonyOS Sans（鴻蒙）；2=得意黑（SmileySans-Oblique）。'),
    },
    {
      key: 'user_bg_switch',
      type: 'switch',
      label: L('主页背景设置', '主頁背景設定'),
      onValue: 1,
      offValue: 0,
      defaultOn: true,
      help: L('开启后用户中心「背景」页可为个人卡/主页选择预设背景。出厂默认开（便于直接体验）。', '開啟後，使用者中心的「背景」頁可為個人卡/主頁選擇預設背景。出廠預設開啟（便於直接體驗）。'),
    },
    {
      key: 'user_bg_num',
      type: 'text',
      label: L('可选背景数量（1-20）', '可選背景數量（1-20）'),
      placeholder: '9',
      help: L('预设背景图片数量，命为 bg-1.png…bg-N.png 置于 public/theme-light/bgimg/ 下，缺图回退默认 bg-0.webp。', '預設背景圖片的數量，命名為 bg-1.png…bg-N.png 並置於 public/theme-light/bgimg/ 目錄下，缺圖時退回預設的 bg-0.webp。'),
    },
    {
      key: 'login_announcement',
      type: 'textarea',
      rows: 3,
      label: L('登录/注册页公告', '登入/註冊頁公告'),
      placeholder: L('留空则不显示', '留空則不顯示'),
      help: L('登录、注册、找回密码页表单上方的提示文案。', '登入、註冊、忘記密碼表單上方的提示文字。'),
    },
    {
      key: 'comment_announcement',
      type: 'textarea',
      rows: 3,
      label: L('快捷回复上方公告', '快速回復上方公告'),
      placeholder: L('留空则不显示', '留空則不顯示'),
      help: L('帖子页快捷回复框上方的提示文案。', '帖子頁快速回復框上方的提示文字。'),
    },
    {
      key: 'post_announcement',
      type: 'textarea',
      rows: 3,
      label: L('发帖页公告', '發帖頁公告'),
      placeholder: L('留空则不显示', '留空則不顯示'),
      help: L('发帖/编辑页表单上方的提示文案。', '發帖/編輯頁表單上方的提示文字。'),
    },
    {
      key: 'footer_one_content',
      type: 'textarea',
      rows: 2,
      label: L('页脚一级文案', '頁腳主文案'),
      placeholder: L('留空则不显示', '留空則不顯示'),
      help: L('页脚 Logo 下方的一级说明文本。', '頁腳 Logo 下方的主要說明文字。'),
    },
    {
      key: 'footer_two_content',
      type: 'textarea',
      rows: 2,
      label: L('页脚二级文案', '頁腳副文案'),
      placeholder: L('留空则不显示', '留空則不顯示'),
      help: L('页脚一级文案下方的二级说明文本。', '頁腳主文案下方的次要說明文字。'),
    },
    {
      key: 'footer_contact_qq',
      type: 'text',
      label: L('页脚联系 QQ', '頁腳聯絡 QQ'),
      placeholder: L('留空则不显示', '留空則不顯示'),
      help: L('页脚 QQ 图标悬停显示的号码。', '頁腳 QQ 圖示懸停時顯示的號碼。'),
    },
    {
      key: 'footer_contact_wx',
      type: 'text',
      label: L('页脚联系微信', '頁腳聯絡微信'),
      placeholder: L('留空则不显示', '留空則不顯示'),
      help: L('页脚微信图标悬停显示的微信号。', '頁腳微信圖示懸停時顯示的微信帳號。'),
    },
    {
      key: 'footer_contact_email',
      type: 'text',
      label: L('页脚联系邮箱', '頁腳聯絡信箱'),
      placeholder: L('留空则不显示', '留空則不顯示'),
      help: L('页脚邮箱图标悬停显示的邮箱地址。', '頁腳信箱圖示懸停時顯示的電子信箱位址。'),
    },
    {
      key: 'disc_page_title',
      type: 'text',
      label: L('发现页标题', '探索頁標題'),
      placeholder: L('发现', '探索'),
      help: L('顶栏「发现」入口与发现页标题的显示名，缺省「发现」。', '頂欄「探索」入口與探索頁標題的顯示名稱，預設為「探索」。'),
    },
    {
      key: 'post_show_floors',
      type: 'switch',
      label: L('显示楼层号', '顯示樓層編號'),
      onValue: 1,
      offValue: 0,
      defaultOn: true,
      help: L('开启后每个楼层显示「N楼」徽章，关闭则隐藏。', '開啟後每個樓層會顯示「N樓」徽章，關閉則隱藏。'),
    },
    {
      key: 'post_show_time',
      type: 'switch',
      label: L('回帖时间换行', '回帖時間換行'),
      onValue: 1,
      offValue: 0,
      defaultOn: false,
      help: L('关闭（0）=时间与用户名同行；开启（1）=时间落到下一行独立显示。', '關閉（0）=時間與使用者名稱同行；開啟（1）=時間移到下一行獨立顯示。'),
    },
    {
      key: 'post_func_position',
      type: 'text',
      label: L('楼层操作区位置（0/1）', '樓層操作區位置（0/1）'),
      placeholder: '0',
      help: L('0=引用/编辑/删除在楼层头部行；1=移到正文下方。', '0=引用/編輯/刪除位於樓層頂部行；1=移到內文下方。'),
    },
    {
      key: 'thread_left_switch',
      type: 'switch',
      label: L('帖内左侧悬浮工具栏', '帖內左側浮動工具列'),
      onValue: 1,
      offValue: 0,
      defaultOn: true,
      help: L('帖子页左侧「回复/点赞/收藏」圆钮列，关闭后主列加宽。', '帖子頁左側的「回復/按讚/收藏」圓形按鈕欄，關閉後主欄會加寬。'),
    },
    {
      key: 'thread_top_nav',
      type: 'switch',
      label: L('帖子页顶部面包屑', '帖子頁頂部麵包屑'),
      onValue: 1,
      offValue: 0,
      defaultOn: true,
      help: L('帖子页顶部的面包屑导航条。', '帖子頁頂部的麵包屑導覽列。'),
    },
    {
      key: 'thread_reply_reload',
      type: 'switch',
      label: L('回帖后整页刷新', '回帖後整頁重新整理'),
      onValue: 1,
      offValue: 0,
      defaultOn: false,
      help: L('开启后回帖成功即整页刷新；关闭（默认）走增量插入。', '開啟後回帖成功即整頁重新整理；關閉（預設）則採用增量插入。'),
    },
    {
      key: 'thread_subject_size',
      type: 'text',
      label: L('列表标题字号（px）', '清單標題字型大小（px）'),
      placeholder: '14',
      help: L('列表主题标题字号，12—24，缺省 14。', '清單主題標題的字型大小，12—24，預設 14。'),
    },
    {
      key: 'index_userinfo',
      type: 'switch',
      label: L('首页右栏用户信息卡', '首頁右欄使用者資訊卡'),
      onValue: 1,
      offValue: 0,
      defaultOn: true,
      help: L('首页右栏的登录用户信息卡 / 游客引导卡。', '首頁右欄的登入使用者資訊卡 / 遊客引導卡。'),
    },
    {
      key: 'site_info_total',
      type: 'switch',
      label: L('首页右栏站点数据卡', '首頁右欄站點資料卡'),
      onValue: 1,
      offValue: 0,
      defaultOn: true,
      help: L('首页右栏的站点运行数据（主题/帖子/会员/在线）卡。', '首頁右欄的站點運行資料（主題/帖子/會員/在線）卡。'),
    },
    {
      key: 'new_thread',
      type: 'switch',
      label: L('列表「新帖」角标', '清單「新帖」角標'),
      onValue: 1,
      offValue: 0,
      defaultOn: false,
      help: L('当天发布的主题在列表标题旁显示「新帖」徽章。', '當天發布的主題會在清單標題旁顯示「新帖」徽章。'),
    },
    {
      key: 'thread_footer_info',
      type: 'switch',
      label: L('帖子页脚信息', '帖子頁尾資訊'),
      onValue: 1,
      offValue: 0,
      defaultOn: false,
      help: L('首帖附件下方显示一段版权/许可说明。', '首帖附件下方會顯示一段版權/授權說明。'),
    },
    {
      key: 'thread_footer_info_content',
      type: 'textarea',
      rows: 2,
      label: L('帖子页脚信息内容', '帖子頁尾資訊內容'),
      placeholder: L('留空则不显示', '留空則不顯示'),
      help: L('上面的说明文本（支持换行）。', '上方的說明文字（支援換行）。'),
    },
    {
      key: 'login_page_banner',
      type: 'text',
      label: L('登录页左栏背景图', '登入頁左欄背景圖'),
      placeholder: L('留空则用 login_bg.png', '留空則使用 login_bg.png'),
      help: L('登录/注册/找回页左侧背景图地址，留空回落内置 login_bg.png。', '登入/註冊/忘記密碼頁左側背景圖網址，留空則退回內建的 login_bg.png。'),
    },
    {
      key: 'footer_icon_show',
      type: 'switch',
      label: L('页脚显示 Logo', '頁腳顯示 Logo'),
      onValue: 1,
      offValue: 0,
      defaultOn: true,
      help: L('页脚左侧的站点 Logo / 字标。', '頁腳左側的站點 Logo / 字標。'),
    },
    {
      key: 'theme_copyright_switch',
      type: 'switch',
      label: L('页脚版权行', '頁腳版權行'),
      onValue: 1,
      offValue: 0,
      defaultOn: true,
      help: L('页脚底部的版权/运行信息行。', '頁腳底部的版權/運作資訊行。'),
    },
    {
      key: 'nav_search_form',
      type: 'switch',
      label: L('顶栏搜索框', '頂欄搜尋框'),
      onValue: 1,
      offValue: 0,
      defaultOn: true,
      help: L('顶栏的站内搜索框。', '頂欄的站內搜尋框。'),
    },
    {
      key: 'lang_switch',
      type: 'switch',
      label: L('顶栏语言切换', '頂欄語言切換'),
      onValue: 1,
      offValue: 0,
      defaultOn: true,
      help: L('顶栏的地球图标（切换界面语言）。单语言站可关闭；关闭后访客语言仍按浏览器自动匹配。', '頂欄的地球圖示（切換介面語言）。單語言站可關閉；關閉後訪客語言仍依瀏覽器自動匹配。'),
    },
    {
      key: 'header_create_btn',
      type: 'switch',
      label: L('顶栏「发新帖」按钮', '頂欄「發新帖」按鈕'),
      onValue: 1,
      offValue: 0,
      defaultOn: true,
      help: L('顶栏右侧的蓝色「发新帖」按钮。关闭后仍可从版块页或个人中心发帖。', '頂欄右側的藍色「發新帖」按鈕。關閉後仍可從版塊頁或個人中心發帖。'),
    },
    {
      key: 'header_notice_icon',
      type: 'switch',
      label: L('顶栏通知铃铛', '頂欄通知鈴鐺'),
      onValue: 1,
      offValue: 0,
      defaultOn: true,
      help: L('顶栏右侧的通知铃铛（含未读数红点）。关闭后通知仍可在个人中心查看。', '頂欄右側的通知鈴鐺（含未讀數紅點）。關閉後通知仍可在個人中心查看。'),
    },
    {
      key: 'header_gold_count',
      type: 'switch',
      label: L('顶栏金币/积分显示', '頂欄金幣/積分顯示'),
      onValue: 1,
      offValue: 0,
      defaultOn: true,
      help: L('顶栏用户下拉中的金币/积分行与「我的积分」入口。', '頂欄使用者下拉選單中的金幣/積分列與「我的積分」入口。'),
    },
    {
      key: 'thread_quick_at',
      type: 'switch',
      label: L('楼层快捷 @ 提及', '樓層快速 @ 提及'),
      onValue: 1,
      offValue: 0,
      defaultOn: false,
      help: L('楼层操作区出现 @ 钮，点击把「@用户名 」插入快捷回复框。', '樓層操作區會出現 @ 按鈕，點選後將「@使用者名稱 」插入快速回復框。'),
    },
    {
      key: 'theme_mode',
      type: 'select',
      label: L('全站配色', '全站配色'),
      options: [
        {
          value: '0',
          label: L('跟随访客（白色/暗色由访客自选）', '跟隨訪客（白色/暗色由訪客自選）'),
        },
        {
          value: '1',
          label: L('全站固定白色', '全站固定白色'),
        },
        {
          value: '2',
          label: L('全站固定暗色', '全站固定暗色'),
        },
      ],
      initialValue: '0',
      help: L('固定为白色或暗色后，所有人访问都按此显示，忽略访客本地选择与自动时段，顶栏也不再出现切换按钮。首帧即按该配色渲染，不会先白后黑。', '固定為白色或暗色後，所有人訪問都依此顯示，忽略訪客本機選擇與自動時段，頂欄也不再出現切換按鈕。首幀即依該配色渲染，不會先白後黑。'),
    },
    {
      key: 'dark_mode_switch',
      type: 'switch',
      label: L('暗色模式', '深色模式'),
      onValue: 1,
      offValue: 0,
      defaultOn: true,
      help: L('顶栏出现日间/夜间/自动三态切换按钮，自动档按时段切换。', '頂欄會出現日間/夜間/自動三態切換按鈕，自動模式會依時段切換。'),
    },
    {
      key: 'dark_time_1',
      type: 'text',
      label: L('夜间开始（小时）', '夜間開始（小時）'),
      placeholder: '19',
      help: L('自动档进入夜间的整点小时，如 19 表示 19:00 起切暗色。', '自動模式進入夜間的整點時段，例如 19 表示自 19:00 起切換為深色。'),
    },
    {
      key: 'dark_time_2',
      type: 'text',
      label: L('夜间结束（小时）', '夜間結束（小時）'),
      placeholder: '7',
      help: L('自动档退出夜间的整点小时，如 7 表示 07:00 起切回亮色。', '自動模式結束夜間的整點時段，例如 7 表示自 07:00 起切回淺色。'),
    },
  ],
};

export const lightPlugin: ExtensionModule = {
  manifest: {
    id: LIGHT_EXT_ID,
    name: {
      'zh-cn': '简蓝主题',
      'zh-tw': '簡藍主題',
    },
    version: '1.0.0',
    installed: 1,
    enable: 1, // 出厂启用：前台主题即简蓝主题，停用后轮播/友链/标签/底栏等配置面整体消失
    capabilities: { theme: 'light', config: Object.keys(LIGHT_SCHEMA.fields) },
    // 简蓝已作为内置主题 themes/light 在「主题管理」统一呈现；插件中心不再重复列出，
    // 但其配置表单仍托管在 /admin/extensions/light（主题管理卡片「设置」跳转至此）。
    hiddenInCatalog: true,
  },
  schema: LIGHT_SCHEMA,
  setup(api: ExtensionApi) {
    // 契约 ⑦：主题配置随核心 bootstrap 一次下发（无敏感项，可随游客边缘缓存共享）
    api.contributeBootstrap(async (ext) => {
      const ctx = api.ctx;
      if (!ctx) return;
      const { db, cache } = ctx as { db: D1b; cache: Cache };
      const config = await loadExtConfig(cache, db, LIGHT_EXT_ID);
      ext['light'] = parseLightConfig(config);
    });
  },
};
