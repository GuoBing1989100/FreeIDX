/**
 * related 相关帖子插件：帖子详情页「帖子下方、评论区上方」展示一批相关主题，
 * 展示方式（卡片/文字）可配可切、数量可调、筛选规则可任意组合，出厂 installed=1、enable=0。
 *
 * 筛选规则（后台 `rules` 多选，任意组合，命中任一即算相关；都不选 = 全站范围）：
 *  - forum  同版块：fid 相同
 *  - tags   同标签：当前主题 tags（≤4）任一命中（反规范化列 `tags`，零 JOIN）
 *  - author 同作者：uid 相同
 * 命中强度用于排序（同标签 3 > 同版块 2 > 同作者 1），
 * `fallback=1` 时相关项不足由全站内容按排序时间补齐（不开启则只出命中项）。
 *
 * 数据面：单条 SQL（评分表达式下推 + ok 审核位与可读版块下推），零 N+1、无新表、无迁移。
 * 配置存 ext:related:config（后台「插件中心」表单）；启用标记与展示参数经契约⑦随 bootstrap 下发，
 * 列表数据由 GET /api/related-threads?tid=（modules/plugins/routes.ts，isEnabled 门控）提供。
 */
import type { ExtSchema } from '@freeidx/shared';
import { RunLevel } from '@freeidx/shared';
import type { ExtensionApi, ExtensionModule } from '../core/extensions/registry';
import { loadSetting } from '../core/loaders';
import { loadExtConfig } from '../core/ext-store';
import type { D1b } from '../core/db';
import type { Cache } from '../core/cache';
import { L } from '../core/i18n';

export const RELATED_EXT_ID = 'related';

/** 相关度规则标识（后台 checks 落库值为字符串，逗号分隔） */
export const RELATED_RULES = ['forum', 'tags', 'author'] as const;
export type RelatedRule = (typeof RELATED_RULES)[number];

/** 排序口径：最后回复 / 最新发布 / 回复最多 / 浏览最多 */
const RELATED_ORDERS = ['lastpid', 'tid', 'posts', 'views'] as const;
type RelatedOrder = (typeof RELATED_ORDERS)[number];

/** 解析后的运行态配置（前端也按同名字段消费 bootstrap，勿改名） */
export interface RelatedConfig {
  /** 展示方式：card = 卡片栅格，text = 紧凑文字列表 */
  mode: 'card' | 'text';
  /** 前台是否允许访客在卡片/文字间切换（关闭则固定为 mode） */
  allowSwitch: boolean;
  /** 展示数量（1~20） */
  limit: number;
  /** 生效的筛选规则（空数组 = 全站范围，不做相关性过滤） */
  rules: RelatedRule[];
  /** 命中项不足时是否用全站内容按排序补齐 */
  fallback: boolean;
  /** 时间窗口天数（按最后活跃 last_date；0 = 不限） */
  days: number;
  /** 排序口径 */
  orderby: RelatedOrder;
  /** 卡片/文字项是否展示作者·回复·浏览元信息 */
  showMeta: boolean;
  /** 是否排除付费主题（content_buy > 0） */
  excludePaid: boolean;
  /** 自定义标题（空串 = 前台用多语言默认「相关帖子」） */
  title: string;
}

const RELATED_SCHEMA: ExtSchema = {
  brief: L('在帖子下方、评论区上方展示相关帖子，展示方式（卡片/文字）可切换、数量可调，筛选规则（同版块/同标签/同作者）可任意组合。', '在帖子下方、評論區上方展示相關帖子，展示方式（卡片/文字）可切換、數量可調，篩選規則（同版塊/同標籤/同作者）可任意組合。'),
  intro: L('启用后帖子详情页会在「主贴下方、评论区上方」出现相关帖子区块。筛选规则可多选并任意组合：勾选的规则之间是「或」关系（命中任意一条即算相关），并按相关度排序（同标签 > 同版块 > 同作者）；一条都不勾 = 全站范围。数量不足时可开启「全站补齐」。没有任何可展示内容时整块不渲染。', '啟用後帖子詳情頁會在「主帖下方、評論區上方」出現相關帖子區塊。篩選規則可多選並任意組合：勾選的規則之間是「或」關係（命中任一即算相關），並按相關度排序（同標籤 > 同版塊 > 同作者）；一條都不勾 = 全站範圍。數量不足時可開啟「全站補齊」。沒有任何可展示內容時整塊不渲染。'),
  fields: [
    {
      key: 'mode',
      type: 'select',
      label: L('默认展示方式', '預設展示方式'),
      options: [
        { value: 'card', label: L('卡片', '卡片') },
        { value: 'text', label: L('文字', '文字') },
      ],
      initialValue: 'card',
      help: L('前台默认用卡片栅格还是紧凑文字列表；开启下方「允许前台切换」后访客可自行切换。', '前台預設用卡片柵格還是緊湊文字列表；開啟下方「允許前台切換」後訪客可自行切換。'),
    },
    {
      key: 'allowSwitch',
      type: 'switch',
      label: L('允许前台切换展示方式', '允許前台切換展示方式'),
      onValue: 1,
      offValue: 0,
      defaultOn: true,
      help: L('开启后区块右上角出现「卡片/文字」切换按钮，访客的选择记在浏览器本地；关闭则固定为默认展示方式。', '開啟後區塊右上角出現「卡片/文字」切換按鈕，訪客的選擇記在瀏覽器本地；關閉則固定為預設展示方式。'),
    },
    {
      key: 'limit',
      type: 'text',
      label: L('展示数量', '展示數量'),
      placeholder: L('如 5（1~20，默认 5）', '如 5（1~20，預設 5）'),
      help: L('区块最多展示的相关帖子条数，超出范围按 1 或 20 处理；留空用默认 5。', '區塊最多展示的相關帖子條數，超出範圍按 1 或 20 處理；留空用預設 5。'),
    },
    {
      key: 'rules',
      type: 'checks',
      label: L('筛选规则（可多选组合）', '篩選規則（可多選組合）'),
      options: [
        { value: 'forum', label: L('同版块', '同版塊') },
        { value: 'tags', label: L('同标签', '同標籤') },
        { value: 'author', label: L('同作者', '同作者') },
      ],
      separator: ',',
      initialValue: 'forum,tags',
      help: L('勾选多条即「或」组合：命中任意一条就算相关，排序按同标签 > 同版块 > 同作者。一条都不勾 = 全站范围（按下方排序口径取内容）。', '勾選多條即「或」組合：命中任一條就算相關，排序按同標籤 > 同版塊 > 同作者。一條都不勾 = 全站範圍（按下方排序口徑取內容）。'),
    },
    {
      key: 'fallback',
      type: 'switch',
      label: L('数量不足时全站补齐', '數量不足時全站補齊'),
      onValue: 1,
      offValue: 0,
      defaultOn: true,
      help: L('开启：相关帖子不足设定数量时，用全站内容（按下方排序口径）补齐；关闭：只展示真正命中规则的帖子，不足就少展示。', '開啟：相關帖子不足設定數量時，用全站內容（按下方排序口徑）補齊；關閉：只展示真正命中規則的帖子，不足就少展示。'),
    },
    {
      key: 'days',
      type: 'text',
      label: L('时间窗口（天）', '時間視窗（天）'),
      placeholder: L('如 365，0=不限', '如 365，0=不限'),
      help: L('只取最近 N 天内有活动的主题（按最后回复时间）；留空用默认 365，填 0 表示不限时间。', '只取最近 N 天內有活動的主題（按最後回覆時間）；留空用預設 365，填 0 表示不限時間。'),
    },
    {
      key: 'orderby',
      type: 'select',
      label: L('排序方式', '排序方式'),
      options: [
        { value: 'lastpid', label: L('最后回复', '最後回覆') },
        { value: 'tid', label: L('最新发布', '最新發布') },
        { value: 'posts', label: L('回复最多', '回覆最多') },
        { value: 'views', label: L('浏览最多', '瀏覽最多') },
      ],
      initialValue: 'lastpid',
      help: L('在相关度（同标签 > 同版块 > 同作者）之后按此口径排序；全站补齐的内容同样按它排序。', '在相關度（同標籤 > 同版塊 > 同作者）之後按此口徑排序；全站補齊的內容同樣按它排序。'),
    },
    {
      key: 'showMeta',
      type: 'switch',
      label: L('显示元信息', '顯示元資訊'),
      onValue: 1,
      offValue: 0,
      defaultOn: true,
      help: L('开启后每项显示作者、回复数与浏览数；关闭只保留标题，版面更紧凑。', '開啟後每項顯示作者、回覆數與瀏覽數；關閉只保留標題，版面更緊湊。'),
    },
    {
      key: 'excludePaid',
      type: 'switch',
      label: L('排除付费主题', '排除付費主題'),
      onValue: 1,
      offValue: 0,
      defaultOn: false,
      help: L('开启后 content_buy > 0 的付费主题不出现在相关列表里（避免把付费内容变成免费入口）。', '開啟後 content_buy > 0 的付費主題不出現在相關列表裡（避免把付費內容變成免費入口）。'),
    },
    {
      key: 'title',
      type: 'text',
      label: L('区块标题', '區塊標題'),
      placeholder: L('留空使用默认「相关帖子」', '留空使用預設「相關帖子」'),
      help: L('自定义区块标题，最长 40 字；留空时前台按访客界面语言显示「相关帖子」。', '自訂區塊標題，最長 40 字；留空時前台按訪客介面語言顯示「相關帖子」。'),
    },
  ],
};

/** 布尔位解析：缺省/空串按 fallback，仅明确的真值算 1 */
function boolOf(v: unknown, fallback: boolean): boolean {
  if (v === undefined || v === null || v === '') return fallback;
  return v === 1 || v === true || v === '1' || v === 'true' || v === 'on';
}

/** 后台配置 → 运行态（非法值一律回落默认，绝不因配置写错让区块 500） */
export function parseRelatedConfig(config: Record<string, unknown>): RelatedConfig {
  const limitRaw = Number(config.limit);
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(20, Math.floor(limitRaw)) : 5;
  const daysRaw = Number(config.days);
  const days = config.days === undefined || config.days === '' || !Number.isFinite(daysRaw) ? 365 : Math.max(0, Math.min(3650, Math.floor(daysRaw)));
  const rules = String(config.rules ?? 'forum,tags')
    .split(',')
    .map((s) => s.trim())
    .filter((s): s is RelatedRule => (RELATED_RULES as readonly string[]).includes(s));
  // 显式留空（空串）= 全站范围，与「未配置」的默认值区分开
  const picked = config.rules === '' ? [] : [...new Set(rules)];
  const orderRaw = String(config.orderby ?? 'lastpid');
  const orderby = (RELATED_ORDERS as readonly string[]).includes(orderRaw) ? (orderRaw as RelatedOrder) : 'lastpid';
  return {
    mode: config.mode === 'text' ? 'text' : 'card',
    allowSwitch: boolOf(config.allowSwitch, true),
    limit,
    rules: picked,
    fallback: boolOf(config.fallback, true),
    days,
    orderby,
    showMeta: boolOf(config.showMeta, true),
    excludePaid: boolOf(config.excludePaid, false),
    title: String(config.title ?? '').trim().slice(0, 40),
  };
}

/** 读相关帖子配置（ext:related:config，三层缓存读穿） */
export function loadRelatedConfig(cache: Cache, db: D1b): Promise<RelatedConfig> {
  return loadExtConfig(cache, db, RELATED_EXT_ID).then(parseRelatedConfig);
}

/** 前台下发视图（bootstrap 用；与列表接口字段口径一致，仅去掉查询侧字段） */
export interface RelatedPublicConfig {
  enabled: true;
  mode: 'card' | 'text';
  allowSwitch: boolean;
  limit: number;
  showMeta: boolean;
  title: string;
}

export function publicRelatedConfig(cfg: RelatedConfig): RelatedPublicConfig {
  return { enabled: true, mode: cfg.mode, allowSwitch: cfg.allowSwitch, limit: cfg.limit, showMeta: cfg.showMeta, title: cfg.title };
}

/** 相关列表行（显式投影，绝不触碰 post 正文列） */
interface RelatedRow {
  tid: number;
  fid: number;
  uid: number;
  username: string;
  subject: string;
  posts: number;
  views: number;
  create_date: number;
  last_date: number;
  content_buy: number;
  tags: string;
}

export interface RelatedItem {
  tid: number;
  fid: number;
  subject: string;
  username: string;
  posts: number;
  views: number;
  createDate: number;
  lastDate: number;
  /** 命中的相关度来源（tags/forum/author；全站补齐为空数组），前端可据此展示徽标 */
  reasons: RelatedRule[];
}

export interface RelatedQueryOpts {
  tid: number;
  fid: number;
  uid: number;
  /** 当前主题标签（已按 ≤4 截断） */
  tags: string[];
  /** 当前访问者组可读的版块 fid 集合（权限下推） */
  readableFids: number[];
  viewerUid: number;
  seeCheck: boolean;
  cfg: RelatedConfig;
}

/**
 * 相关主题查询：单条 SQL 完成「可读版块 + 审核可见性 + 时间窗 + 付费过滤 + 规则 OR + 相关度排序」。
 * 评分表达式与匹配条件共用同一批参数（先 SELECT 后 WHERE，故 selectParams / whereParams 分开绑定）。
 */
export async function queryRelatedThreads(db: D1b, opts: RelatedQueryOpts): Promise<RelatedItem[]> {
  const { cfg } = opts;
  if (!opts.readableFids.length || cfg.limit <= 0) return [];
  const selectParams: unknown[] = [];
  const scoreParts: string[] = [];
  const matchParts: string[] = [];
  const whereParams: unknown[] = [];

  // 评分与匹配条件必须同一口径：命中同标签 3 分、同版块 2 分、同作者 1 分
  if (cfg.rules.includes('tags') && opts.tags.length) {
    for (const tag of opts.tags) {
      scoreParts.push(`(CASE WHEN instr(','||tags||',', ?) > 0 THEN 3 ELSE 0 END)`);
      selectParams.push(`,${tag},`);
      matchParts.push(`instr(','||tags||',', ?) > 0`);
      whereParams.push(`,${tag},`);
    }
  }
  if (cfg.rules.includes('forum') && opts.fid > 0) {
    scoreParts.push(`(CASE WHEN fid = ? THEN 2 ELSE 0 END)`);
    selectParams.push(opts.fid);
    matchParts.push('fid = ?');
    whereParams.push(opts.fid);
  }
  if (cfg.rules.includes('author') && opts.uid > 0) {
    scoreParts.push(`(CASE WHEN uid = ? THEN 1 ELSE 0 END)`);
    selectParams.push(opts.uid);
    matchParts.push('uid = ?');
    whereParams.push(opts.uid);
  }

  const score = scoreParts.length ? `(${scoreParts.join(' + ')})` : '0';
  const ph = opts.readableFids.map(() => '?').join(',');
  const okCond = opts.seeCheck ? ' AND ok <> -2' : ' AND (ok = 1 OR (uid = ? AND ok <> -2))';
  const okParams: unknown[] = opts.seeCheck ? [] : [opts.viewerUid];
  const daysCond = cfg.days > 0 ? ' AND last_date >= ?' : '';
  const daysParams: unknown[] = cfg.days > 0 ? [Math.floor(Date.now() / 1000) - cfg.days * 86400] : [];
  const paidCond = cfg.excludePaid ? ' AND content_buy <= 0' : '';
  // 配了规则却一条可判定条件都建不出来（如只勾「同标签」但本帖无标签）：不补齐时直接空，
  // 否则会把「全站内容」当成命中项展示，与「只展示真正命中规则的帖子」语义冲突。
  if (!cfg.fallback && cfg.rules.length > 0 && matchParts.length === 0) return [];
  // fallback=1：不按规则过滤，仅靠 score 把命中项排在前面（score=0 的全站内容在后补齐）
  const match = !cfg.fallback && matchParts.length ? ` AND (${matchParts.join(' OR ')})` : '';
  const order = cfg.orderby;
  const sql =
    `SELECT tid,fid,uid,username,subject,posts,views,create_date,last_date,content_buy,tags,${score} AS score` +
    ` FROM bbs_thread WHERE tid <> ? AND fid IN (${ph})${okCond}${daysCond}${paidCond}${match}` +
    ` ORDER BY score DESC, ${order} DESC, tid DESC LIMIT ?`;
  const bindParams = [
    ...selectParams,
    opts.tid,
    ...opts.readableFids,
    ...okParams,
    ...daysParams,
    ...(match ? whereParams : []),
    cfg.limit,
  ];
  const r = await db.prepare<RelatedRow & { score: number }>(sql).bind(...bindParams).all();

  const rules = cfg.rules;
  return r.results.map((row) => {
    const tags = String(row.tags ?? '');
    const reasons: RelatedRule[] = [];
    if (rules.includes('tags') && opts.tags.some((tag) => tags.split(',').includes(tag))) reasons.push('tags');
    if (rules.includes('forum') && Number(row.fid) === opts.fid) reasons.push('forum');
    if (rules.includes('author') && Number(row.uid) === opts.uid) reasons.push('author');
    return {
      tid: Number(row.tid),
      fid: Number(row.fid),
      subject: String(row.subject),
      username: String(row.username),
      posts: Number(row.posts),
      views: Number(row.views),
      createDate: Number(row.create_date),
      lastDate: Number(row.last_date),
      reasons,
    };
  });
}

export const relatedPlugin: ExtensionModule = {
  manifest: {
    id: RELATED_EXT_ID,
    name: L('相关帖子', '相關帖子'),
    version: '1.0.0',
    installed: 1,
    enable: 0, // 出厂停用：后台「插件中心」启用后生效（与 ads/checkin 一致）
    capabilities: { positions: ['thread_bottom'], layouts: ['card', 'text'], rules: [...RELATED_RULES] },
  },
  schema: RELATED_SCHEMA,
  setup(api: ExtensionApi) {
    // 契约 ⑦：启用标记 + 展示参数随核心 bootstrap 一次下发（与访客无关，可随游客边缘缓存共享）
    api.contributeBootstrap(async (ext) => {
      const ctx = api.ctx;
      if (!ctx) return;
      const { db, cache } = ctx as { db: D1b; cache: Cache };
      // runlevel 关站短路（§17.4）：关站时区块自动收起
      const setting = await loadSetting(cache, db);
      if (setting.runlevel <= RunLevel.CLOSED_SITE) return;
      ext['related'] = publicRelatedConfig(await loadRelatedConfig(cache, db));
    });
  },
};
