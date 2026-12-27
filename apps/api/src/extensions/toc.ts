/**
 * toc 文章目录插件：帖子详情页「右栏作者卡下方」显示首帖的标题目录（h1~h6 可筛层级），
 * 点击平滑滚动到对应标题，滚动时自动高亮当前小节（scroll-spy）。出厂 installed=1、enable=0。
 *
 * 数据面零请求零查询：标题直接从**已渲染的首帖 DOM**（#thread-first-post）里读取，
 * 本插件只经契约⑦ `bootstrap:contribute` 下发展示参数（启用标记 / 层级范围 / 最少条数 / 标题等），
 * 因此不新增接口、不新增表、不占 D1 预算；插件停用或关站时前台整块不渲染。
 *
 * 注意：核心 sanitize 会剥离正文中的 `id` 属性（属性白名单不含 id），故锚点由前端扫描时临时写入，
 * 不依赖帖子作者手写锚点。
 */
import type { ExtSchema } from '@freeidx/shared';
import { RunLevel } from '@freeidx/shared';
import type { ExtensionApi, ExtensionModule } from '../core/extensions/registry';
import { loadSetting } from '../core/loaders';
import { loadExtConfig } from '../core/ext-store';
import type { D1b } from '../core/db';
import type { Cache } from '../core/cache';
import { L } from '../core/i18n';

export const TOC_EXT_ID = 'toc';

/** 解析后的运行态配置（前端按同名字段消费 bootstrap，勿改名） */
export interface TocConfig {
  /** 区块标题（空串 = 前台用多语言默认「文章目录」） */
  title: string;
  /** 起始标题层级（1~3，含） */
  minLevel: number;
  /** 截止标题层级（3~6，含），解析时保证 ≥ minLevel */
  maxLevel: number;
  /** 少于该条数不显示（避免只有一两个标题也占一栏） */
  minCount: number;
  /** 滚动时自动高亮当前小节 */
  scrollSync: boolean;
  /** 目录项前显示序号（默认显示圆点） */
  showIndex: boolean;
}

const TOC_SCHEMA: ExtSchema = {
  brief: L('在帖子右栏显示首帖的标题目录，点击跳转、滚动高亮；层级范围、最少条数、是否自动高亮均可配置。', '在帖子右欄顯示首帖的標題目錄，點擊跳轉、滾動高亮；層級範圍、最少條數、是否自動高亮均可設定。'),
  intro: L('启用后，首帖中的标题（h1~h6，按下方层级范围筛选）会出现在右栏「文章目录」里。标题取自已渲染的正文，不额外请求接口；正文没有足够的标题时整块不显示。目录卡只在桌面端右栏出现（窄屏右栏本身隐藏）。', '啟用後，首帖中的標題（h1~h6，按下方層級範圍篩選）會出現在右欄「文章目錄」裡。標題取自已渲染的正文，不額外請求介面；正文沒有足夠的標題時整塊不顯示。目錄卡只在桌面端右欄出現（窄屏右欄本身隱藏）。'),
  fields: [
    {
      key: 'title',
      type: 'text',
      label: L('区块标题', '區塊標題'),
      placeholder: L('留空使用默认「文章目录」', '留空使用預設「文章目錄」'),
      help: L('自定义右栏目录的标题，最长 40 字；留空时按访客界面语言显示「文章目录」。', '自訂右欄目錄的標題，最長 40 字；留空時按訪客介面語言顯示「文章目錄」。'),
    },
    {
      key: 'minLevel',
      type: 'select',
      label: L('起始层级', '起始層級'),
      options: [
        { value: 1, label: L('H1', 'H1') },
        { value: 2, label: L('H2（推荐）', 'H2（推薦）') },
        { value: 3, label: L('H3', 'H3') },
      ],
      initialValue: 2,
      help: L('从第几级标题开始收录。多数帖子用 H2 作为章节标题，H1 常被当作大标题，故默认从 H2 开始。', '從第幾級標題開始收錄。多數帖子用 H2 作為章節標題，H1 常被當作大標題，故預設從 H2 開始。'),
    },
    {
      key: 'maxLevel',
      type: 'select',
      label: L('截止层级', '截止層級'),
      options: [
        { value: 3, label: L('H3', 'H3') },
        { value: 4, label: L('H4（推荐）', 'H4（推薦）') },
        { value: 5, label: L('H5', 'H5') },
        { value: 6, label: L('H6', 'H6') },
      ],
      initialValue: 4,
      help: L('收录到第几级标题为止（含）；若小于起始层级，按起始层级处理。层级越深目录越长。', '收錄到第幾級標題為止（含）；若小於起始層級，按起始層級處理。層級越深目錄越長。'),
    },
    {
      key: 'minCount',
      type: 'select',
      label: L('最少条数', '最少條數'),
      options: [
        { value: 1, label: L('1 条', '1 條') },
        { value: 2, label: L('2 条（推荐）', '2 條（推薦）') },
        { value: 3, label: L('3 条', '3 條') },
        { value: 4, label: L('4 条', '4 條') },
      ],
      initialValue: 2,
      help: L('标题数量少于该值时整块不显示，避免只有一两个标题也占一栏。', '標題數量少於該值時整塊不顯示，避免只有一兩個標題也佔一欄。'),
    },
    {
      key: 'scrollSync',
      type: 'switch',
      label: L('滚动自动高亮', '滾動自動高亮'),
      onValue: 1,
      offValue: 0,
      defaultOn: true,
      help: L('开启后阅读到哪个章节就高亮哪一条；关闭则只有点击时短暂定位，不跟随滚动。', '開啟後閱讀到哪個章節就高亮哪一條；關閉則只有點擊時短暫定位，不跟隨滾動。'),
    },
    {
      key: 'showIndex',
      type: 'switch',
      label: L('显示序号', '顯示序號'),
      onValue: 1,
      offValue: 0,
      defaultOn: false,
      help: L('开启后目录项前显示 1、2、3… 序号；关闭则显示圆点（与竖线组成时间轴样式）。', '開啟後目錄項前顯示 1、2、3… 序號；關閉則顯示圓點（與豎線組成時間軸樣式）。'),
    },
  ],
};

const clampInt = (v: unknown, dflt: number, min: number, max: number): number => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.min(max, Math.max(min, Math.floor(n))) : dflt;
};

/** 后台配置 → 运行态（非法值一律回落默认，配置写错也不会让右栏报错） */
export function parseTocConfig(config: Record<string, unknown>): TocConfig {
  const minLevel = clampInt(config.minLevel, 2, 1, 3);
  const maxLevel = Math.max(minLevel, clampInt(config.maxLevel, 4, 3, 6));
  return {
    title: String(config.title ?? '').trim().slice(0, 40),
    minLevel,
    maxLevel,
    minCount: clampInt(config.minCount, 2, 1, 6),
    scrollSync: config.scrollSync === undefined || config.scrollSync === '' ? true : config.scrollSync === 1 || config.scrollSync === true || config.scrollSync === '1' || config.scrollSync === 'true',
    showIndex: config.showIndex === 1 || config.showIndex === true || config.showIndex === '1' || config.showIndex === 'true',
  };
}

/** 读目录配置（ext:toc:config，三层缓存读穿） */
export function loadTocConfig(cache: Cache, db: D1b): Promise<TocConfig> {
  return loadExtConfig(cache, db, TOC_EXT_ID).then(parseTocConfig);
}

/** 前台下发视图（bootstrap 用） */
export interface TocPublicConfig extends TocConfig {
  enabled: true;
}

export function publicTocConfig(cfg: TocConfig): TocPublicConfig {
  return { enabled: true, ...cfg };
}

export const tocPlugin: ExtensionModule = {
  manifest: {
    id: TOC_EXT_ID,
    name: L('文章目录', '文章目錄'),
    version: '1.0.0',
    installed: 1,
    enable: 0, // 出厂停用：后台「插件中心」启用后生效（与 ads/checkin/related 一致）
    capabilities: { positions: ['sidebar'], source: 'thread_first_post', levels: [1, 6] },
  },
  schema: TOC_SCHEMA,
  setup(api: ExtensionApi) {
    // 契约 ⑦：启用标记 + 展示参数随核心 bootstrap 一次下发（游客与登录用户同值，可共享边缘缓存）
    api.contributeBootstrap(async (ext) => {
      const ctx = api.ctx;
      if (!ctx) return;
      const { db, cache } = ctx as { db: D1b; cache: Cache };
      // runlevel 关站短路：关站时目录区块自动收起
      const setting = await loadSetting(cache, db);
      if (setting.runlevel <= RunLevel.CLOSED_SITE) return;
      ext['toc'] = publicTocConfig(await loadTocConfig(cache, db));
    });
  },
};
