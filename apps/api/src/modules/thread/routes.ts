/**
 * 主题只读接口（T1-4）：
 *  GET /api/threads?fid&page&digest&orderby&before_{col}   首页聚合（fid=0）
 *  GET /api/forums/:fid/threads?page&orderby&digest&before_{col}
 *  GET /api/search?q&page   站内标题搜索（LIKE 简版）
 *  GET /api/threads/:tid?page&keyword
 * DoD：列表页零 user 二次查询（thread 反规范化列）、单请求 ≤50 查询、
 *      置顶合并/权限过滤在列表侧统一完成；浏览量 waitUntil 攒批 +1。
 */
import { Hono } from 'hono';
import type { Context } from 'hono';
import { Code, GroupId, PageSize, normalizeContentLang, normForumNameI18n, normNameI18n, type AttachItem, type FavoriterItem, type PostItem, type PostReplyItem, type SearchUserHit, type ThreadListItem, type ThreadDetail, type ThreadDetailMe, type ThreadContentData } from '@freeidx/shared';
import { AppError, ok } from '../../middleware/envelope';
import type { D1b, Stmt } from '../../core/db';
import type { Cache } from '../../core/cache';
import { ensureUsersTopBadges, type BadgeView } from '../../core/badge';
import { lightPlugin } from '../../extensions/light';
import {
  THREAD_LIST_COLS,
  THREAD_LIST_COLS_T,
  THREAD_DETAIL_COLS,
  POST_PAGE_COLS,
  T,
  P,
} from '../../core/db/columns';
import { cursorCond, shallowOffset } from '../../core/db/paginate';
import {
  canDeletePost,
  canUpdatePost,
  forumAccessMod,
  forumAccessUser,
  forumListAccessFilter,
  threadListAccessFilter,
  threadListVipVisibleFilter,
} from '../../core/access';
import type { AccessCtx } from '../../core/access';
import { loadForumlist, loadGrouplist, loadSetting, loadViewer, makeAccessCtx } from '../../core/loaders';
import { canSeeUnapproved, hasSeeCheck } from '../../core/check';
import { hasPayBlock, needsPurchase } from './paid';
import { isVipThread, vipThreadAccess } from './vip';
import { loadExtConfig } from '../../core/ext-store';
import { isEnabled, loadExtensionsState } from '../../core/extensions/registry';
import { IDX_EXT_ID, IDX_MANIFEST } from '../../extensions/legacy-extensions';
import { applyHideVisibility, core, highlight, intParam, orderCol, totalPageOf, avatarAutoOf, redactHideBlocks, redactPaidBlocks, redactPaidPlain, readJson, type ReadEnv } from '../shared';
import { escapeHtml } from '../../core/notice';
import { createTipCore, loadTipConfig } from './tip';
import { acceptBountyCore, cancelBountyCore, fetchThreadBountyMap, loadBountyConfig, loadBountyView } from './bounty';

interface ThreadRow {
  tid: number;
  fid: number;
  top: number;
  digest: number;
  closed: number;
  uid: number;
  username: string;
  avatar: number;
  subject: string;
  posts: number;
  views: number;
  images: number;
  files: number;
  lastpid: number;
  lastuid: number;
  lastusername: string;
  create_date: number;
  last_date: number;
  /** 审核位（tt_check）：非 1 仅作者与 see_check 组可见 */
  ok: number;
  /** 付费位（tt_credits）：content_buy>0 即收费帖（type 1经验 2金币 3人民币[单位分]） */
  content_buy: number;
  content_buy_type: number;
  /** 标签（简蓝主题，逗号分隔的标签名，可空串） */
  tags?: string;
  /** 列表图片组（thread_summary_pic，首帖图片地址 ≤9 张逗号分隔，可空串） */
  image_urls?: string;
  /** 列表摘要（thread_summary_word，首帖纯文本 ≤300 字，可空串） */
  summary?: string;
  /** 内容语言（zh/en/ja/ko/ru/th/de/fr/es/other；空串 = 未指定，不参与语言过滤） */
  lang?: string;
  /** 测试标签：0=无 1=已测可用 2=测试不可用 */
  test_status?: number;
  /** 回复奖励金币：0=普通帖 >0=奖励帖 */
  reply_gold?: number;
  /** VIP 专属帖：1=仅 VIP 组可进（作者/管理/超版豁免） */
  vip_only?: number;
}

interface ThreadDetailRow extends ThreadRow {
  firstpid: number;
  mods: number;
  userip: number;
}

interface PostRow {
  pid: number;
  tid: number;
  uid: number;
  isfirst: number;
  create_date: number;
  userip: number;
  images: number;
  files: number;
  doctype: number;
  quotepid: number;
  message: string;
  message_fmt: string;
  /** 审核位（tt_check）：非 1 仅作者与 see_check 组可见 */
  ok: number;
}

interface AttachRow {
  aid: number;
  pid: number;
  uid: number;
  orgfilename: string;
  filesize: number;
  isimage: number;
  width: number;
  height: number;
  downloads: number;
  create_date: number;
  reply_hide: number;
}

const now = () => Math.floor(Date.now() / 1000);

/** 作者 V 头衔 + 预设头像：
 *  列表按页批量一次 IN 查询随行下发；预设经语义解析（avatar=0 且非 '0' 才生效） */
interface AuthorExtras {
  uv: string;
  avatarAuto: string;
  badge: BadgeView | null;
  gid: number;
}

async function fetchUserExtrasMap(db: D1b, uids: number[]): Promise<Map<number, AuthorExtras>> {
  const uniq = [...new Set(uids.map(Number).filter((u) => u > 0))];
  if (!uniq.length) return new Map();
  // 作者 V 头衔/预设头像/经验/组 gid 一次 IN 查出；徽章批量复用 credits，避免再发一次 bbs_user 补查
  const r = await db
    .prepare<{ uid: number; v: string; avatar: number; avatar_auto: string; credits: number; gid: number }>(
      `SELECT uid,v,avatar,avatar_auto,credits,gid FROM bbs_user WHERE uid IN (${uniq.map(() => '?').join(',')})`,
    )
    .bind(...uniq)
    .all();
  const creditMap = new Map(r.results.map((u) => [Number(u.uid), Number(u.credits) || 0]));
  const badgeMap = await ensureUsersTopBadges(
    db,
    uniq.map((uid) => ({ uid, credits: creditMap.get(uid) ?? 0 })),
  );
  return new Map(
    r.results.map((u) => [
      Number(u.uid),
      {
        uv: String(u.v ?? '0'),
        avatarAuto: avatarAutoOf(Number(u.avatar), u.avatar_auto),
        badge: badgeMap.get(Number(u.uid)) ?? null,
        gid: Number(u.gid ?? 0),
      },
    ]),
  );
}

/**
 * 游客内容闸（2027-01 站长要求）：
 * 游客在列表页仍能看到主题标题（利于导流），但不得进入主题详情 / 正文 / 楼层回复 /
 * 热门回复 / 搜索 / 版块页 —— 因为部分帖子无需回复即可见正文，标题可以外泄，正文不行。
 * 想恢复「游客可读全文」只改这一个常量即可（刻意不做后台开关：这是内容策略，不是运营参数）。
 */
const GUEST_CONTENT_LOCKED = true;

/** 游客命中内容闸统一抛 NOT_LOGIN（-1 是既有约定码，前端据此弹登录框而不是报错页） */
function lockGuest(
  viewer: { uid: number },
  t: (k: 'guest.threadLoginRequired' | 'guest.forumLoginRequired' | 'guest.searchLoginRequired') => string,
  key: 'thread' | 'forum' | 'search',
): void {
  if (!GUEST_CONTENT_LOCKED || Number(viewer.uid) > 0) return;
  throw new AppError(
    Code.NOT_LOGIN,
    key === 'forum'
      ? t('guest.forumLoginRequired')
      : key === 'search'
        ? t('guest.searchLoginRequired')
        : t('guest.threadLoginRequired'),
  );
}

/** 仅激活者随行下发字段（uv 认证头衔 / avatar_auto 预设头像 / badge 最高徽章 / gid 仅 VIP 下发），未激活不占带宽 */
function attachAuthorExtras<T extends ThreadListItem>(item: T, extra?: Partial<AuthorExtras>): T {
  if (!extra) return item;
  return {
    ...item,
    ...(extra.uv !== '0' ? { uv: extra.uv } : {}),
    ...(extra.avatarAuto ? { avatar_auto: extra.avatarAuto } : {}),
    ...(extra.badge ? { badge: extra.badge } : {}),
    ...(extra.gid === GroupId.VIP ? { gid: extra.gid } : {}),
  };
}

function toThreadItem(r: ThreadRow): ThreadListItem {
  /* 读取侧第二道墙：摘要列是写时定稿的纯文本，升级前写入的付费帖可能把 [ttPay] 段留在里面，
     这里再脱一次敏（详见 shared.redactPaidPlain） */
  const summary = redactPaidPlain(String(r.summary ?? ''));
  return {
    tid: r.tid,
    fid: r.fid,
    top: r.top as ThreadListItem['top'],
    digest: r.digest as ThreadListItem['digest'],
    closed: r.closed as ThreadListItem['closed'],
    uid: r.uid,
    username: r.username,
    avatar: r.avatar,
    subject: r.subject,
    posts: r.posts,
    views: r.views,
    images: r.images,
    files: r.files,
    lastpid: r.lastpid,
    lastuid: r.lastuid,
    lastusername: r.lastusername,
    createDate: r.create_date,
    lastDate: r.last_date,
    ok: Number(r.ok),
    /** tt_credits：列表标题后购物车图标（>0 金色）；详情页图标按 purchased 上色 */
    contentBuy: Number(r.content_buy),
    contentBuyType: Number(r.content_buy_type),
    /** 简蓝主题标签（逗号分隔；空串不下发，前端据此零残留） */
    ...(r.tags ? { tags: String(r.tags) } : {}),
    /** 列表图片组（逗号分隔；空串不下发） */
    ...(r.image_urls ? { imageUrls: String(r.image_urls) } : {}),
    /** 列表摘要（首帖纯文本；空串不下发） */
    ...(summary ? { summary } : {}),
    /** 内容语言（空串不下发，前端据此零残留） */
    ...(r.lang ? { lang: String(r.lang) } : {}),
    /** 测试标签（0=无，不下发；1/2 下发前端徽章） */
    ...(Number(r.test_status) > 0 ? { testStatus: Number(r.test_status) } : {}),
    /** 回复奖励金币（0=普通帖，不下发；>0 下发奖励帖标识） */
    ...(Number(r.reply_gold) > 0 ? { replyGold: Number(r.reply_gold) } : {}),
    /** VIP 专属帖（1=仅 VIP 组可进；作者/管理/超版豁免） */
    ...(Number(r.vip_only) > 0 ? { vipOnly: true } : {}),
  };
}

/** 可读版块 fid 集合（首页聚合用；accesson 双与由 forumAccessUser 完成） */
function readableFids(ctx: AccessCtx, forumlist: Record<number, { fid: number }>): number[] {
  return Object.keys(forumlist)
    .map(Number)
    .filter((fid) => forumAccessUser(ctx, fid, 'allowread'));
}

async function queryThreadPage(
  db: D1b,
  opts: {
    fids: number[];
    /** 首页聚合专用：可读版块 fid 集合；传入后 SQL 额外放行这些版块之外的上锁版块里 vip_only=1 的帖 */
    readableFids?: number[];
    col: 'tid' | 'lastpid';
    digest: boolean;
    before?: number;
    size: number;
    page?: number;
    tag?: string;
    lang?: string;
    /** 访问者 uid + 审核位：用于把 ok 可见性下推到 SQL，避免取满 size 条后再过滤导致分页空洞 */
    viewerUid: number;
    seeCheck: boolean;
  },
): Promise<ThreadRow[]> {
  if (!opts.fids.length) return [];
  const allPh = opts.fids.map(() => '?').join(',');
  /* 版块范围：版块页严格 fid IN (...)；首页聚合在全部版块上，仅放行可读版块 + 上锁版块的 VIP 专属帖标题 */
  const scopeCond = opts.readableFids
    ? `fid IN (${allPh}) AND (fid IN (${opts.readableFids.map(() => '?').join(',')}) OR vip_only = 1)`
    : `fid IN (${allPh})`;
  const scopeParams: Array<number> = opts.readableFids
    ? [...opts.fids, ...opts.readableFids]
    : [...opts.fids];
  /* 标签筛选：反规范化列精确匹配，',tag,' 子串命中（tags 为空串时天然不命中） */
  const tagCond = opts.tag ? ` AND instr(','||tags||',', ?) > 0` : '';
  const tagParams = opts.tag ? [`,${opts.tag},`] : [];
  /* 内容语言筛选：命中该语言；**未标注语言的存量/无法识别的帖子一律参与**（否则新发的纯数字标题帖
     在任一语言页签下都不可见 —— 「发了帖前台看不到」的现场） */
  const langCond = opts.lang ? " AND (lang = ? OR lang IS NULL OR lang = '')" : '';
  const langParams = opts.lang ? [opts.lang] : [];
  /*
   * ok 可见性下推（与 canSeeUnapproved 同口径）：
   *  - 审核位：可见待审/被拒（ok<>-2），回收站仍只在回收站入口展示；
   *  - 普通访问者：仅 ok=1，外加作者本人可看到自己未过审/被拒的内容（uid=0 的游客不会命中）。
   * 不下推时，待审/回收站行会占满 LIMIT 配额并在 JS 层被剔除，造成「本页条数不足、
   * nextCursor 指向不可见行、下一页漏帖/重复」。
   */
  const okCond = opts.seeCheck ? ' AND ok <> -2' : ' AND (ok = 1 OR (uid = ? AND ok <> -2))';
  const okParams = opts.seeCheck ? [] : [opts.viewerUid];
  // 编号分页器（?page=N）走浅层 OFFSET，与主题详情同一语义；游标 before_ 优先（无限滚动）。
  if (opts.before == null && (opts.page ?? 1) > 1) {
    const off = shallowOffset(opts.page!, opts.size);
    const sql =
      `SELECT ${THREAD_LIST_COLS} FROM ${T} WHERE ${scopeCond}${okCond} ` +
      (opts.digest ? 'AND digest > 0 ' : '') +
      tagCond +
      langCond +
      ` ORDER BY ${opts.col} DESC ${off.sql}`;
    const r = await db
      .prepare<ThreadRow>(sql)
      .bind(...scopeParams, ...okParams, ...tagParams, ...langParams, ...off.params)
      .all();
    return r.results;
  }
  const cur = cursorCond({ column: opts.col, size: opts.size, before: opts.before, desc: true });
  const sql =
    `SELECT ${THREAD_LIST_COLS} FROM ${T} WHERE ${scopeCond}${okCond} ${cur.where}` +
    (opts.digest ? ' AND digest > 0' : '') +
    tagCond +
    langCond +
    ` ${cur.order} LIMIT ?`;
  const r = await db
    .prepare<ThreadRow>(sql)
    .bind(...scopeParams, ...okParams, ...cur.params, ...tagParams, ...langParams, opts.size)
    .all();
  return r.results;
}

/**
 * 置顶合并（§D.2）：首页并全站置顶（top=3）与各版块置顶（top∈1..2）；版块页并本版块全部置顶（含 top=3）。
 * 口径与前端置顶徽章一致——徽章对 top∈{1,2,3} 一律显示「置顶」，列表排序必须同样前置，
 * 否则本版置顶在「最新」页只有徽章、顺序不变（用户视角=置顶无效）。
 * 排序：级别优先（3 在 1/2 之前）→ 同级按置顶时间倒序（0034 的 top_at，后置顶的靠前）
 * → 存量行 top_at=0 时回落到 tid DESC，与升级前一致。
 */
async function queryTopThreads(
  db: D1b,
  fid: number,
  readable: Set<number>,
  lang: string | undefined,
  viewerUid: number,
  seeCheck: boolean,
): Promise<ThreadRow[]> {
  /* 首页（fid=0）= 只放全站置顶（top=3）：各级本版置顶都往首页塞的话，
     版块一多首页顶部就全是置顶帖，正常新帖被挤到看不见。
     版块页 = 本版块置顶（top>=1）+ 全站置顶（top=3，来自任意版块）。 */
  const cond = fid === 0 ? 'tt.top = 3' : '(tt.fid = ? OR tt.top = 3) AND tt.top >= 1';
  const params: Array<number | string> = fid === 0 ? [] : [fid];
  /* 参数次序必须与 SQL 占位符次序（cond → okCond → langCond）严格一致，
     否则语言筛选下 t.uid 会绑到语言串、t.lang 会绑到 uid，置顶块直接查空 */
  const okCond = seeCheck ? ' AND t.ok <> -2' : ' AND (t.ok = 1 OR (t.uid = ? AND t.ok <> -2))';
  if (!seeCheck) params.push(viewerUid);
  const langCond = lang ? " AND (t.lang = ? OR t.lang IS NULL OR t.lang = '')" : '';
  if (lang) params.push(lang);
  const r = await db
    .prepare<ThreadRow>(
      `SELECT ${THREAD_LIST_COLS_T} FROM bbs_thread_top tt JOIN ${T} t ON t.tid = tt.tid
       WHERE ${cond}${okCond}${langCond}
       ORDER BY tt.top DESC, tt.top_at DESC, t.tid DESC LIMIT 30`,
    )
    .bind(...params)
    .all();
  return r.results.filter((t) =>
    fid !== 0 ? readable.has(t.fid) : readable.has(t.fid) || Number(t.vip_only) > 0,
  );
}

/** 首页/版块页共用：置顶合并 + 游标翻页 + 权限过滤（同一条列表查询路径） */
async function threadListHandler(c: Context<ReadEnv>, fid: number) {
    const t = c.get('t');
    const { db, cache } = core(c);
    const digest = c.req.query('digest') === '1';
    const page = Math.max(1, intParam(c.req.query('page'), 1));

    const [forumlist, grouplist, viewer, setting] = await Promise.all([
      loadForumlist(cache, db),
      loadGrouplist(cache, db),
      loadViewer(cache, db, c),
      loadSetting(cache, db),
    ]);
    const ctx = makeAccessCtx(viewer, forumlist, grouplist);
    /* 游客内容闸：版块页整页需登录（首页/发现页的标题列表仍对游客开放） */
    if (fid > 0) lockGuest(viewer, t, 'forum');
    // 审核可见性需要在 SQL 之前确定（ok 条件下推，避免分页空洞）
    const seeCheck = hasSeeCheck(grouplist[viewer.gid]);
    const col =
      fid > 0
        ? orderCol(c.req.query('orderby'), forumlist[fid]?.orderby ?? 0)
        : orderCol(c.req.query('orderby'), Number(setting.forumOrderby) || 0);
    const before = intParam(c.req.query('before_' + col)) || undefined;
    const size = PageSize.THREAD_LIST;
    const readable = readableFids(ctx, forumlist);
    /* 标签筛选：?tag=标签名 —— 仅按名精确匹配，长度与字符做基础归一 */
    const tag = (c.req.query('tag') ?? '').trim().slice(0, 12) || undefined;
    /* 内容语言筛选：站点开关未开启时忽略参数（存量行为零变化）；?lang=all / 非法值 = 不过滤 */
    const lang = Number(setting.contentLang) > 0 ? normalizeContentLang(c.req.query('lang')) || undefined : undefined;

    const allFids = Object.keys(forumlist).map(Number);
    const tasks: Promise<ThreadRow[]>[] = [];
    if (fid > 0) {
      if (!forumlist[fid]) throw new AppError(Code.NOT_FOUND, t('common.forumNotFound'));
      if (!readable.includes(fid)) throw new AppError(Code.NO_PERMISSION, t('common.groupPermDenied'));
      tasks.push(queryThreadPage(db, { fids: [fid], col, digest, before, size, page, tag, lang, viewerUid: viewer.uid, seeCheck }));
    } else {
      /* 首页聚合：全部版块参与，SQL 层仅放行可读版块 + 上锁版块的 VIP 专属帖标题 */
      tasks.push(queryThreadPage(db, { fids: allFids, readableFids: readable, col, digest, before, size, page, tag, lang, viewerUid: viewer.uid, seeCheck }));
    }
    if (page === 1 && !digest) tasks.push(queryTopThreads(db, fid, new Set(readable), lang, viewer.uid, seeCheck));
    const results = await Promise.all(tasks);
    const normal = results[0] ?? [];
    const tops = results[1] ?? [];

    const merged = [...tops, ...normal.filter((t) => !tops.some((x) => x.tid === t.tid))];
    // 作者 V 头衔 + 预设头像按页批量一次补查（随行下发，仅激活者带字段）
    const extras = await fetchUserExtrasMap(db, merged.map((t) => Number(t.uid)));
    // 悬赏摘要按页批量一次补查（v22 列表印章；无悬赏的帖不挂 bounty 字段）
    const bountyMap = await fetchThreadBountyMap(db, merged.map((t) => Number(t.tid)));
    // 兜底二次过滤（SQL 已下推 ok 条件；这里防 forumlist/权限判定与 SQL 口径漂移）
    const canSee = (t: ThreadRow) =>
      canSeeUnapproved(Number(t.ok), { seeCheck, isAuthor: Number(t.uid) === viewer.uid });
    /* 首页放行上锁版块 VIP 帖标题；版块页仍严格按版块可读性过滤 */
    const accessFilter = fid === 0 ? threadListVipVisibleFilter : threadListAccessFilter;
    /* 游客只下发标题与元信息：摘要（首帖纯文本）与图片组属于正文的一部分，一律不下发 ——
       否则「不能点进帖子」形同虚设，列表里躺着 300 字首帖正文。 */
    const titleOnly = GUEST_CONTENT_LOCKED && Number(viewer.uid) <= 0;
    const list = accessFilter(ctx, merged)
      .filter(canSee)
      .map((t) => {
        const item = attachAuthorExtras(toThreadItem(t), extras.get(Number(t.uid)));
        if (titleOnly) {
          delete item.summary;
          delete item.imageUrls;
        }
        const bounty = bountyMap.get(Number(t.tid));
        return bounty ? { ...item, bounty } : item;
      });
    // 游标必须取「本页最后一条可见的普通主题」：原实现取过滤前的 normal 末行，
    // 若该行是待审/回收内容，下一页会以它为 before 而重复/跳过。
    const normalVisible = accessFilter(ctx, normal).filter(canSee);
    const total =
      fid > 0 ? forumlist[fid]?.threads ?? 0 : readable.reduce((s, f) => s + (forumlist[f]?.threads ?? 0), 0);
    return ok(c, 'ok', {
      data: {
        list,
        page,
        size,
        totalPage: totalPageOf(total, size),
        nextCursor: normalVisible.at(-1)?.[col] ?? undefined,
        // 游标列名（tid | lastpid，随 orderby/setting 变）：前端须据此拼 before_<cursorCol>，否则深翻失效
        cursorCol: col,
        ...(fid > 0 && forumlist[fid]
          ? {
              forum: {
                fid: forumlist[fid].fid,
                name: forumlist[fid].name,
                /* 版块名多语言（0027）：整份 map 下发，前端按当前界面语言取词 */
                nameI18n: normForumNameI18n(forumlist[fid].name_i18n),
                brief: forumlist[fid].brief,
                /* 简介 / 公告多语言（0028）：整份 map 下发，前端按当前界面语言取词 */
                briefI18n: normNameI18n(forumlist[fid].brief_i18n),
                moduids: forumlist[fid].moduids,
                icon: forumlist[fid].icon,
                iconUrl: forumlist[fid].icon_url,
                announcement: forumlist[fid].announcement,
                announcementI18n: normNameI18n(forumlist[fid].announcement_i18n),
                threads: forumlist[fid].threads,
                todayposts: forumlist[fid].todayposts,
                todaythreads: forumlist[fid].todaythreads,
              },
            }
          : {}),
      },
    });
}

/** LIKE 通配转义（%/_/\ 前置反斜杠），配合查询端 ESCAPE '\' 使用 */
const likeOf = (s: string): string => `%${s.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;

/** light 主题扩展启用判定：热门回复端点随主题插件启停（停用即前后端一致零残留） */
async function lightOn(cache: Cache, db: D1b): Promise<boolean> {
  const st = await loadExtensionsState(cache, db);
  return isEnabled(lightPlugin.manifest, st);
}

/** 搜索正文摘要：去标签 + 压缩空白 + 120 字截断（前端再按关键词高亮） */
function searchSnippet(raw: string | null | undefined): string | undefined {
  const text = String(raw ?? '')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return undefined;
  const chars = [...text];
  return chars.length > 120 ? `${chars.slice(0, 120).join('')}…` : text;
}

export function threadRoutes(): Hono<ReadEnv> {
  const app = new Hono<ReadEnv>();

  app.get('/api/threads', (c) => threadListHandler(c, intParam(c.req.query('fid'), 0)));

  app.get('/api/forums/:fid/threads', (c) => threadListHandler(c, intParam(c.req.param('fid'))));

  /**
   * GET /api/forums/briefs —— 版块简介多语言（0028）的**按需**下发。
   *
   * 为什么单独拆出来：bootstrap 是全站首屏硬依赖，实测 73KB 里 38.7KB 是 28 个版块 × 10 语言的
   * brief_i18n（gzip 后 15.5KB，占整包 gzip 的 66%），而它的唯一消费方只有「发现页 · 全部版块」网格。
   * 拆出后 bootstrap 的 gzip 从 23.5KB 降到 10.1KB；本端点只在发现页被打开时才请求，
   * 且走边缘缓存（API_TTL 300s）——命中后就是 1 个 RTT、零 D1。
   *
   * 口径：
   *  - 只返回**当前访问者可见**的版块（与 bootstrap 同一 forumListAccessFilter），
   *    私密版块的简介不得经此端点泄漏；
   *  - `brief_i18n` 为空的版块不下发（前端回退单值 brief），避免下发一堆空对象。
   */
  app.get('/api/forums/briefs', async (c) => {
    const { db, cache } = core(c);
    const [forumlist, grouplist, viewer] = await Promise.all([
      loadForumlist(cache, db),
      loadGrouplist(cache, db),
      loadViewer(cache, db, c),
    ]);
    const visible = forumListAccessFilter(forumlist, viewer.gid, grouplist);
    const list = Object.values(visible)
      .map((f) => ({ fid: f.fid, briefI18n: normNameI18n(f.brief_i18n) }))
      .filter((f) => Object.keys(f.briefI18n).length > 0);
    return ok(c, 'ok', { data: { list } });
  });

  /**
   * 站内搜索（页头搜索框落点，idx_search）：range=thread（默认，仅标题）| all（标题+正文）| user（用户名）。
   * 限当前用户组可读版块、浅分页；关键词高亮由前台按 keyword 包裹（后端不注入 HTML）。
   */
  app.get('/api/search', async (c) => {
    const t = c.get('t');
    const { db, cache } = core(c);
    const q = (c.req.query('q') ?? '').trim().slice(0, 64);
    const rangeRaw = c.req.query('range');
    const range = rangeRaw === 'all' || rangeRaw === 'user' ? rangeRaw : 'thread';
    const page = Math.max(1, intParam(c.req.query('page'), 1));
    const size = PageSize.USER_THREAD_LIST;

    const [forumlist, grouplist, viewer, setting] = await Promise.all([
      loadForumlist(cache, db),
      loadGrouplist(cache, db),
      loadViewer(cache, db, c),
      loadSetting(cache, db),
    ]);
    const ctx = makeAccessCtx(viewer, forumlist, grouplist);
    /* 游客内容闸：搜索命中带正文摘要（120 字），等于绕过详情页读正文 */
    lockGuest(viewer, t, 'search');
    const readable = readableFids(ctx, forumlist);
    /* 内容语言筛选：与列表同一口径（站点未开启时忽略参数；all/非法值 = 不过滤） */
    const lang = Number(setting.contentLang) > 0 ? normalizeContentLang(c.req.query('lang')) || undefined : undefined;
    const empty = { keyword: q, range, list: [] as ThreadListItem[], users: [] as SearchUserHit[], page, size, total: 0, totalPage: 1 };
    if (!q) return ok(c, 'ok', { data: empty });
    const like = likeOf(q);
    // 多关键词（空白分隔，≤4 个）AND 匹配；标题/正文范围共用
    const termLikes = q.split(/\s+/).filter(Boolean).slice(0, 4).map(likeOf);

    // range=user：按用户名模糊匹配（idx_search 的「用户」范围；公开字段零敏感）
    if (range === 'user') {
      const off = shallowOffset(page, size);
      const [cnt, r] = await Promise.all([
        db
          .prepare<{ c: number }>("SELECT COUNT(*) AS c FROM bbs_user WHERE username LIKE ? ESCAPE '\\'")
          .bind(like)
          .first<{ c: number }>(),
        db
          .prepare<{ uid: number; username: string; avatar: number; avatar_auto: string | null }>(
            "SELECT uid,username,avatar,avatar_auto FROM bbs_user WHERE username LIKE ? ESCAPE '\\' ORDER BY uid DESC " + off.sql,
          )
          .bind(like, ...off.params)
          .all(),
      ]);
      const total = Number(cnt?.c ?? 0);
      const users: SearchUserHit[] = r.results.map((u) => {
        const auto = avatarAutoOf(Number(u.avatar), u.avatar_auto);
        return {
          uid: Number(u.uid),
          username: String(u.username),
          avatar: Number(u.avatar),
          ...(auto ? { avatar_auto: auto } : {}),
        };
      });
      return ok(c, 'ok', { data: { ...empty, users, total, totalPage: totalPageOf(total, size) } });
    }

    if (!readable.length) return ok(c, 'ok', { data: empty });
    const seeCheck = hasSeeCheck(grouplist[viewer.gid]);
    // 多关键词 AND：range=all 每词可命中标题或任意楼层正文；range=thread 仅标题
    const conds: string[] = [];
    const matchParams: string[] = [];
    for (const lk of termLikes) {
      if (range === 'all') {
        // 楼层正文匹配须过审（p.ok=1）：待审/回收楼层正文不得被搜索命中（审核可见性口径与主题级 canSeeUnapproved 对齐）
        conds.push(
          `(subject LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM ${P} p WHERE p.tid = ${T}.tid AND p.ok = 1 AND p.message LIKE ? ESCAPE '\\'))`,
        );
        matchParams.push(lk, lk);
      } else {
        conds.push(`subject LIKE ? ESCAPE '\\'`);
        matchParams.push(lk);
      }
    }
    const match = conds.length ? `(${conds.join(' AND ')})` : '1=0';
    const langCond = lang ? " AND (lang = ? OR lang IS NULL OR lang = '')" : '';
    const langParams = lang ? [lang] : [];
    // ok 可见性下推（与列表同口径）：COUNT 与取数必须一致，否则 totalPage 与实际可翻页数不符
    const okCond = seeCheck ? ` AND ${T}.ok <> -2` : ` AND (${T}.ok = 1 OR (${T}.uid = ? AND ${T}.ok <> -2))`;
    const okParams = seeCheck ? [] : [viewer.uid];
    const where = `WHERE ${match} AND fid IN (${readable.map(() => '?').join(',')})${okCond}${langCond}`;
    const cnt = await db
      .prepare<{ c: number }>(`SELECT COUNT(*) AS c FROM ${T} ${where}`)
      .bind(...matchParams, ...okParams, ...readable, ...langParams)
      .first<{ c: number }>();
    const total = Number(cnt?.c ?? 0);
    const off = shallowOffset(page, size);
    // range=all 追加命中正文摘要（相关子查询取首个命中楼层的 message_fmt，随行下发，前端高亮；仅取已过审楼层）
    const snippetSql =
      range === 'all' && termLikes.length
        ? `, (SELECT p.message_fmt FROM ${P} p WHERE p.tid = ${T}.tid AND p.ok = 1 AND p.message LIKE ? ESCAPE '\\' ORDER BY p.pid ASC LIMIT 1) AS snippet_raw`
        : '';
    const r = await db
      .prepare<ThreadRow & { snippet_raw?: string | null }>(
        `SELECT ${THREAD_LIST_COLS}${snippetSql} FROM ${T} ${where} ORDER BY tid DESC ${off.sql}`,
      )
      .bind(...(snippetSql ? [termLikes[0]] : []), ...matchParams, ...okParams, ...readable, ...langParams, ...off.params)
      .all();

    // 作者 V 头衔 + 预设头像按页批量一次补查（随行下发，仅激活者带字段）
    const extras = await fetchUserExtrasMap(db, r.results.map((t) => Number(t.uid)));
    // 悬赏摘要按页批量一次补查（v22 搜索结果列表印章）
    const bountyMap = await fetchThreadBountyMap(db, r.results.map((t) => Number(t.tid)));
    /* VIP 专属帖对无权者：只按标题命中，既不给正文摘要，也不让正文里的词成为「这帖存在」的证据 */
    const vipLocked = (t: ThreadRow): boolean =>
      isVipThread(t) && !vipThreadAccess(t as unknown as { uid: number }, viewer);
    return ok(c, 'ok', {
      data: {
        keyword: q,
        range,
        list: threadListAccessFilter(ctx, r.results)
          .filter((t) => canSeeUnapproved(Number(t.ok), { seeCheck, isAuthor: Number(t.uid) === viewer.uid }))
          /* 搜索旁路：命中的首个楼层可能整段都在 [ttPay]/[hide] 里 —— 标题也不含关键词时，
             这条结果公布的信息就是「付费/隐藏段落里出现过这个词」，属于内容预言机。
             宁可少给一条结果，也不把受限正文的词汇暴露出去（脱敏后仍命中才保留）。 */
          .filter((t) => {
            if (range !== 'all') return true;
            /* 多词搜索是 AND 语义：每个词都能在「标题」或「脱敏后正文」里找到才算合法命中 */
            const terms = q
              .split(/\s+/)
              .filter(Boolean)
              .slice(0, 4)
              .map((x) => x.toLowerCase());
            if (!terms.length) return true;
            const subject = String(t.subject ?? '').toLowerCase();
            // VIP 专属帖对无权者：只有标题命中才算合法结果（正文摘要与「正文里出现过这个词」都不给）
            if (vipLocked(t)) return terms.every((term) => subject.includes(term));
            if (terms.every((term) => subject.includes(term))) return true;
            const clean = redactHideBlocks(
              redactPaidBlocks(String((t as ThreadRow & { snippet_raw?: string | null }).snippet_raw ?? '')),
            ).toLowerCase();
            return terms.every((term) => clean.includes(term));
          })
          .map((t) => {
            const item = attachAuthorExtras(toThreadItem(t), extras.get(Number(t.uid)));
            const bounty = bountyMap.get(Number(t.tid));
            const withBounty = bounty ? { ...item, bounty } : item;
            // 摘要可能命中付费段：搜索场景一律剥离段内正文（爬虫/游客均可读）；VIP 帖对无权者连摘要都不给
            const snippet = vipLocked(t)
              ? ''
              : searchSnippet(redactHideBlocks(redactPaidBlocks((t as ThreadRow & { snippet_raw?: string | null }).snippet_raw ?? '')));
            return snippet ? { ...withBounty, snippet } : withBounty;
          }),
        users: [] as SearchUserHit[],
        page,
        size,
        total,
        totalPage: totalPageOf(total, size),
      },
    });
  });

  app.get('/api/threads/:tid', async (c) => {
    const t = c.get('t');
    const { db, cache } = core(c);
    const tid = intParam(c.req.param('tid'));
    const page = Math.max(1, intParam(c.req.query('page'), 1));
    const keyword = c.req.query('keyword') ?? '';
    const size = PageSize.POST_PAGE;

    const [forumlist, grouplist, viewer, setting] = await Promise.all([
      loadForumlist(cache, db),
      loadGrouplist(cache, db),
      loadViewer(cache, db, c),
      loadSetting(cache, db),
    ]);
    const ctx = makeAccessCtx(viewer, forumlist, grouplist);
    /* 游客内容闸：主题详情（含楼层与首帖正文）必须登录后才可读 */
    lockGuest(viewer, t, 'thread');

    /**
     * 读路径批量化（§6.4「聚合接口一律 DB.batch」）：原实现是 8 轮**串行** D1 往返
     * （thread → like/fav → posts → post_like → 首帖正文 → paylist → attach → quoted → users → 上下篇），
     * 冷路径实测 0.6–0.8s（每轮约 50–80ms）。改成 3~4 批：
     *   ① 主题本体 + 点赞/收藏计数（互不依赖）
     *   ② 楼层（pids 是后续批次与 IN 列表的输入，无法再合并）
     *   ③ 楼层点赞 + 附件 + 引用 + 上下篇 + 本页作者 + 首帖正文（能合并的都进来）
     *   ④ 仅当引用作者不在本页作者里、或付费帖需要查购买记录时才发
     * 权限口径、ok 下推、付费墙判定与改动前逐条一致（见各处注释）。
     * `D1b.batch()` 计 1 次子请求（`test/db.budget.test.ts` 有断言），因此子请求数从 ~8 降到 ~4。
     */
    const rowsAt = (rs: { results?: unknown[] }[], i: number): Array<Record<string, unknown>> =>
      (rs[i]?.results ?? []) as Array<Record<string, unknown>>;
    const rowAt = (rs: { results?: unknown[] }[], i: number): Record<string, unknown> | null =>
      ((rs[i]?.results ?? [])[0] as Record<string, unknown> | undefined) ?? null;

    /* 批 ①：主题本体 + 点赞/收藏计数 + 本页楼层（公共副本不查个人点赞/收藏态，归 /me 端点）。
       楼层查询只依赖 tid 与访问者审核态，不依赖主题行的结果，因此可以同批取回：
       代价是「主题不存在/无权限」时白读一次楼层（少见的异常路径），换来正常路径少一整轮往返。 */
    const off = shallowOffset(page, size);
    // ok 可见性下推：OFFSET 分页若先取后滤会错位漏楼层（本页少几条、下一页跳过被滤行）；
    // 口径与 canSeeUnapproved 一致：审核员看非回收站，普通访问者看 ok=1 + 自己的未过审内容。
    const seeCheckAhead = hasSeeCheck(grouplist[viewer.gid]);
    const postOkCond = seeCheckAhead ? ' AND ok <> -2' : ' AND (ok = 1 OR (uid = ? AND ok <> -2))';
    const postOkParams = seeCheckAhead ? [] : [viewer.uid];
    const aStmts: Stmt[] = [
      db.prepare(`SELECT ${THREAD_DETAIL_COLS} FROM ${T} WHERE tid = ?`).bind(tid) as unknown as Stmt,
      db.prepare('SELECT COUNT(*) AS c FROM bbs_like WHERE tid = ?').bind(tid) as unknown as Stmt,
      db.prepare('SELECT COUNT(*) AS c FROM bbs_favorite WHERE tid = ?').bind(tid) as unknown as Stmt,
      db
        .prepare<PostRow>(`SELECT ${POST_PAGE_COLS} FROM ${P} WHERE tid = ?${postOkCond} ORDER BY pid ASC ${off.sql}`)
        .bind(tid, ...postOkParams, ...off.params) as unknown as Stmt,
    ];
    const aRes = await db.batch(aStmts);
    const thread = rowAt(aRes, 0) as ThreadDetailRow | null;
    if (!thread) throw new AppError(Code.NOT_FOUND, t('common.threadNotFoundOrDeleted'));
    const forum = forumlist[thread.fid];
    if (!forum) throw new AppError(Code.NOT_FOUND, t('common.forumNotFound'));
    const forumAllowed = forumAccessUser(ctx, thread.fid, 'allowread');
    const vipAllowed = isVipThread(thread) && vipThreadAccess(thread, viewer);
    if (!forumAllowed && !vipAllowed)
      throw new AppError(Code.NO_PERMISSION, isVipThread(thread) ? t('thread.vipRequired') : t('common.groupPermDenied'));
    // 审核可见性（ok!=1 且非 see_check 组且非作者 → 拒绝访问）
    const seeCheck = seeCheckAhead;
    if (!canSeeUnapproved(Number(thread.ok), { seeCheck, isAuthor: Number(thread.uid) === viewer.uid })) {
      throw new AppError(
        Code.NO_PERMISSION,
        Number(thread.ok) === -2
          ? t('thread.recycleDenied')
          : Number(thread.ok) === -1
            ? t('thread.rejectedDenied')
            : t('thread.pendingDenied'),
      );
    }

    // 点赞/收藏计数（公共副本；个人已赞/已藏态归 /me）
    const likeCnt = rowAt(aRes, 1);
    const favCnt = rowAt(aRes, 2);

    // 兜底二次过滤（防 SQL 与权限口径漂移）
    const posts = (rowsAt(aRes, 3) as unknown as PostRow[]).filter((p) =>
      canSeeUnapproved(Number(p.ok), { seeCheck, isAuthor: Number(p.uid) === viewer.uid }),
    );
    const pids = posts.map((p) => p.pid);

    /* 批 ③：楼层点赞 + 附件 + 引用 + 首帖正文 + 上下篇 + 本页作者。
       全部只依赖 pids / quotePids / tid / fid，一次往返取完（原来这里是 5 轮串行）。
       口径与改动前逐条一致：点赞按 pid 批量、附件按 pid 批量、引用只取 ok=1、上下篇 ok=1 下推。 */
    const quotePids = [...new Set(posts.map((p) => p.quotepid).filter((q) => q > 0))];
    const pageUids = [...new Set([Number(thread.uid), ...posts.map((p) => Number(p.uid))])];
    const inList = pids.map(() => '?').join(',');
    const cStmts: Stmt[] = [];
    const cKind: string[] = [];
    const pushC = (kind: string, stmt: unknown): void => {
      cKind.push(kind);
      cStmts.push(stmt as Stmt);
    };
    if (pids.length) {
      pushC(
        'likeCnt',
        db.prepare(`SELECT pid, COUNT(*) AS c FROM bbs_post_like WHERE pid IN (${inList}) GROUP BY pid`).bind(...pids),
      );
      pushC(
        'attach',
        // 刻意不取 filename（R2 key）：详情不下发对象 key，防 `/files/attach/*` 匿名直取绕过付费/权限校验
        db
          .prepare(
            `SELECT aid,pid,uid,orgfilename,filesize,isimage,width,height,downloads,create_date,reply_hide FROM bbs_attach WHERE pid IN (${inList}) ORDER BY aid ASC`,
          )
          .bind(...pids),
      );
    }
    if (pageUids.length)
      pushC(
        'users',
        // 主题作者（th 头部头像用）+ 本页回帖作者一次 IN，同查询带出 V 头衔与预设头像（§7 禁 N+1）
        db
          .prepare(
            `SELECT uid,username,avatar,v,avatar_auto,credits,gid FROM bbs_user WHERE uid IN (${pageUids.map(() => '?').join(',')})`,
          )
          .bind(...pageUids),
      );
    if (quotePids.length)
      pushC(
        'quoted',
        // 引用摘要同样受审核态与付费墙约束：不取未过审楼层正文，摘要剥掉 [ttPay] 付费段，
        // 防止通过 quotepid 引用把待审/付费内容写进摘要下发给无权用户。
        db
          .prepare(
            `SELECT pid,uid,message_fmt FROM ${P} WHERE ok = 1 AND pid IN (${quotePids.map(() => '?').join(',')})`,
          )
          .bind(...quotePids),
      );
    pushC(
      'neighbors',
      // ok=1 必须下推：否则软删（-2）/待审（0）主题的 tid+subject 会作为「上一篇/下一篇」下发给任意访问者
      db
        .prepare(
          `SELECT tid,subject FROM (SELECT tid,subject FROM ${T} WHERE fid = ? AND ok = 1 AND tid < ? ORDER BY tid DESC LIMIT 1)
           UNION ALL
           SELECT tid,subject FROM (SELECT tid,subject FROM ${T} WHERE fid = ? AND ok = 1 AND tid > ? ORDER BY tid ASC LIMIT 1)`,
        )
        .bind(thread.fid, tid, thread.fid, tid),
    );
    const cRes = await db.batch(cStmts);
    const takeC = (kind: string): Array<Record<string, unknown>> => {
      const i = cKind.indexOf(kind);
      return i < 0 ? [] : rowsAt(cRes, i);
    };

    const postLikeCount = new Map<number, number>();
    for (const r of takeC('likeCnt')) postLikeCount.set(Number(r.pid), Number(r.c));

    const attachesByPid = new Map<number, AttachItem[]>();
    for (const a of takeC('attach') as unknown as AttachRow[]) {
      const item: AttachItem = {
        aid: a.aid,
        tid: thread.tid,
        pid: a.pid,
        orgfilename: a.orgfilename,
        filesize: a.filesize,
        isimage: a.isimage,
        width: a.width,
        height: a.height,
        downloads: a.downloads,
        createDate: a.create_date,
        ...(Number(a.reply_hide) === 1 ? { replyHide: true } : {}),
      };
      const list = attachesByPid.get(a.pid) ?? [];
      list.push(item);
      attachesByPid.set(a.pid, list);
    }

    const quotedRows = takeC('quoted') as unknown as Array<{ pid: number; uid: number; message_fmt: string }>;
    const neighborRows = takeC('neighbors') as unknown as Array<{ tid: number; subject: string }>;

    /* 批 ④：引用作者补齐（付费/回复/已购个人态归 /me、/content） */
    const usersMap = new Map<number, { username: string; avatar: number; uv: string; avatarAuto: string; credits: number; gid: number }>();
    const addUsers = (rows: Array<Record<string, unknown>>): void => {
      for (const u of rows) {
        usersMap.set(Number(u.uid), {
          username: String(u.username ?? ''),
          avatar: Number(u.avatar ?? 0),
          uv: String(u.v ?? '0'),
          avatarAuto: avatarAutoOf(Number(u.avatar), u.avatar_auto as string | null | undefined),
          credits: Number(u.credits ?? 0),
          gid: Number(u.gid ?? 0),
        });
      }
    };
    addUsers(takeC('users'));

    /* 批 ④：引用作者补齐（只补不在本页的那几个）。
       付费/回复可见/已购等个人态判定归 /me、/content 端点，公共副本不查。 */
    const dStmts: Stmt[] = [];
    const missingQuoteUids = [...new Set(quotedRows.map((q) => Number(q.uid)))].filter(
      (u) => u > 0 && !usersMap.has(u),
    );
    if (missingQuoteUids.length)
      dStmts.push(
        db
          .prepare(
            `SELECT uid,username,avatar,v,avatar_auto,gid FROM bbs_user WHERE uid IN (${missingQuoteUids.map(() => '?').join(',')})`,
          )
          .bind(...missingQuoteUids) as unknown as Stmt,
      );
    if (dStmts.length) addUsers(rowsAt(await db.batch(dStmts), 0));
    /* 楼层 + 首帖作者最高徽章（一次批量补授/查询，所有人可见） */
    const detailBadgeMap = await ensureUsersTopBadges(
      db,
      pageUids.map((uid) => ({ uid, credits: usersMap.get(uid)?.credits ?? 0 })),
    );
    /* 管理员金币奖励公开记录（按 tid 倒序，JOIN 发放人资料；旧库未迁移时 best-effort 降级为空） */
    let rewardRows: Array<{
      reward_id: number; tid: number; uid: number; gold: number; note: string; create_date: number;
      username: string; avatar: number; avatar_auto: number; biz_key: string; fee: number;
    }> = [];
    try {
      const rewardRes = await db
        .prepare(
          `SELECT r.reward_id, r.tid, r.uid, r.gold, r.note, r.create_date, r.biz_key, r.fee,
                  u.username, u.avatar, u.avatar_auto
             FROM bbs_thread_reward r
             LEFT JOIN bbs_user u ON u.uid = r.uid
            WHERE r.tid = ?
            ORDER BY r.reward_id DESC`,
        )
        .bind(tid)
        .all();
      rewardRows = rewardRes.results as typeof rewardRows;
    } catch {
      rewardRows = [];
    }
    const rewards = rewardRows.map((r) => ({
      rewardId: Number(r.reward_id),
      tid: Number(r.tid),
      uid: Number(r.uid),
      username: String(r.username ?? 'admin'),
      avatar: Number(r.avatar ?? 0),
      ...(Number(r.avatar_auto ?? 0) > 0 ? { avatarAuto: Number(r.avatar_auto) } : {}),
      gold: Number(r.gold ?? 0),
      note: String(r.note ?? ''),
      createDate: Number(r.create_date ?? 0),
      // 普通用户打赏记录带 bizKey（管理员奖励为空串）；fee 为平台抽成（仅后台/审计用，前台可不展示）
      bizKey: String(r.biz_key ?? ''),
      fee: Number(r.fee ?? 0),
    }));
    const postsOut = posts.map((p) => {
      const author = usersMap.get(p.uid);
      const quote = quotedRows.find((q) => q.pid === p.quotepid);
      const allAttaches = attachesByPid.get(p.pid) ?? [];
      /* 公共缓存副本按游客最严口径：replyHide 附件一律不下发，只回锁定计数；
         个人可编辑/可删/已赞位归 /me 端点，公共副本固定 false。 */
      const vipOnlyThread = isVipThread(thread);
      const visibleAttaches = vipOnlyThread ? [] : allAttaches.filter((x) => !x.replyHide);
      const lockedAttachCount = vipOnlyThread ? 0 : allAttaches.filter((x) => x.replyHide).length;
      return {
        pid: p.pid,
        tid: p.tid,
        uid: p.uid,
        username: p.isfirst ? thread.username : (author?.username ?? ''),
        avatar: p.isfirst ? thread.avatar : (author?.avatar ?? 0),
        /** 作者 V 头衔（'0'=未认证；仅认证作者下发） */
        ...((author?.uv ?? '0') !== '0' ? { v: author!.uv } : {}),
        /** 作者预设头像路径（仅生效者下发） */
        ...(author?.avatarAuto ? { avatar_auto: author.avatarAuto } : {}),
        /** 作者用户组 gid（仅 VIP 下发，前台金色身份高亮） */
        ...(author?.gid === GroupId.VIP ? { gid: author.gid } : {}),
        /** 作者最高徽章（所有人可见，无徽章不下发） */
        ...(detailBadgeMap.get(p.uid) ? { badge: detailBadgeMap.get(p.uid) } : {}),
        isfirst: p.isfirst,
        doctype: p.doctype,
        quotepid: p.quotepid,
        // 公共副本不下发原文 message（编辑权归 /me 判定）
        // 正文强制游客裁剪：付费段保留空标记、回复可见段按未回复脱敏；完整正文由 /content 解锁后二次拉取
        // VIP 专属帖：公共副本整体剥离楼层正文，身份墙由 /me 判定，未准入不返正文壳
        messageFmt: vipOnlyThread
          ? ''
          : highlight(
              applyHideVisibility(redactPaidBlocks(p.message_fmt ?? '', true), false),
              keyword,
            ),
        images: p.images,
        files: p.files,
        createDate: p.create_date,
        ok: Number(p.ok),
        allowupdate: false,
        allowdelete: false,
        likes: postLikeCount.get(p.pid) ?? 0,
        liked: false,
        attaches: visibleAttaches,
        ...(lockedAttachCount > 0 ? { lockedAttachCount } : {}),
        ...(quote
          ? {
              quoted: {
                pid: quote.pid,
                username: usersMap.get(quote.uid)?.username ?? '',
                messageSnippet: vipOnlyThread
                  ? ''
                  : redactHideBlocks(redactPaidBlocks(String(quote.message_fmt ?? ''))).replace(/<[^>]*>/g, '').slice(0, 80),
              },
            }
          : {}),
      };
    });

    /* 「上一篇/下一篇」（thread_postlist_before 位）：同版块按 tid 邻接各取一条，
       已在批 ③ 里用 UNION ALL 单语句取回（是否渲染由前台按 light.preNextThread 开关决定） */
    const prevRow = neighborRows.find((r) => Number(r.tid) < tid) ?? null;
    const nextRow = neighborRows.find((r) => Number(r.tid) > tid) ?? null;

    // 浏览量异步自增（waitUntil 不占响应路径；受 update_views_on 开关控制）
    if (page === 1 && setting.updateViewsOn) {
      // 虚拟点击：插件启用时增量 = ceil(倍数)；未启用/未配置/倍数 ≤0 按 1
      let step = 1;
      const extState = await loadExtensionsState(cache, db);
      if (isEnabled(IDX_MANIFEST, extState)) {
        const cfg = await loadExtConfig(cache, db, IDX_EXT_ID);
        const beishu = Number(cfg.beishu);
        if (Number.isFinite(beishu) && beishu > 0) step = Math.max(1, Math.ceil(beishu));
      }
      const p = db
        .prepare(`UPDATE ${T} SET views = views + ? WHERE tid = ?`)
        .bind(step, tid)
        .run()
        .catch(() => undefined); // 浏览量统计失败不影响读路径（best-effort）
      let deferred = false;
      try {
        const ex = (c as unknown as { executionCtx: { waitUntil?: (pr: Promise<unknown>) => void } }).executionCtx;
        if (ex.waitUntil) {
          ex.waitUntil(p);
          deferred = true;
        }
      } catch {
        // 非 Workers 运行环境（本地 node 测试）无 ExecutionContext，直接旁路丢弃
      }
      if (!deferred) void p;
    }

    // 金币打赏公开配置（脱敏：仅开关/限额/抽成比例，供前台渲染打赏入口与弹窗）
    const tipCfg = await loadTipConfig(cache, db);
    // 悬赏帖公开态（金额/状态/采纳楼层等）；canAccept/canCancel 是权限态，归 /me，公共副本固定 false
    const bountyView = await loadBountyView(db, cache, tid, viewer, ctx, forum, Math.floor(Date.now() / 1000));
    const bounty = bountyView
      ? { ...bountyView, canAccept: false, canCancel: false }
      : null;
    const detail: ThreadDetail = {
      // 主题作者 V 头衔 + 预设头像随行下发（同 usersMap 一次 IN 查询的结果）
      thread: (() => {
        const item = attachAuthorExtras(toThreadItem(thread), usersMap.get(Number(thread.uid)));
        const badge = detailBadgeMap.get(Number(thread.uid));
        return badge ? { ...item, badge } : item;
      })(),
      forum: { fid: forum.fid, name: forum.name, moduids: forum.moduids, nameI18n: normForumNameI18n(forum.name_i18n) },
      posts: { list: postsOut as ThreadDetail['posts']['list'], page, totalPage: totalPageOf(thread.posts + 1, size) },
      // 公共缓存副本：版务/编辑/回复权限归 /me，公共副本固定 false
      perms: {
        allowpost: false,
        allowupdate: false,
        allowdelete: false,
        allowmod: false,
        seeCheck: false,
      },
      likes: Number(likeCnt?.c ?? 0),
      liked: false,
      favorites: Number(favCnt?.c ?? 0),
      favorited: false,
      /** 公共副本付费/回复可见位固定 false，真实值由 /me 合并；完整正文由 /content 解锁后拉取 */
      purchased: false,
      hiddenVisible: false,
      /** 上一篇/下一篇（同版块 tid 邻接；无则 null） */
      prev: prevRow ? { tid: prevRow.tid, subject: prevRow.subject } : null,
      next: nextRow ? { tid: nextRow.tid, subject: nextRow.subject } : null,
      rewards,
      tip: { enabled: tipCfg.enabled, min: tipCfg.min, max: tipCfg.max, feeRate: tipCfg.feeRate },
      bounty,
    };
    return ok(c, 'ok', { data: detail });
  });

  /**
   * GET /api/posts/:pid/replies：某楼层（pid）的全部直接回复（quotepid=pid，按时间升序、每页 20）。
   *  head 为该楼层本身。限可读版块；审核位过滤同帖内口径。
   */
  app.get('/api/posts/:pid/replies', async (c) => {
    const t = c.get('t');
    const { db, cache } = core(c);
    const pid = intParam(c.req.param('pid'));
    const page = Math.max(1, intParam(c.req.query('page'), 1));
    const size = PageSize.POST_PAGE;
    const [forumlist, grouplist, viewer] = await Promise.all([
      loadForumlist(cache, db),
      loadGrouplist(cache, db),
      loadViewer(cache, db, c),
    ]);
    const ctx = makeAccessCtx(viewer, forumlist, grouplist);
    /* 游客内容闸：楼层内联回复列表是正文的一部分 */
    lockGuest(viewer, t, 'thread');
    const head = await db
      .prepare<{ pid: number; uid: number; create_date: number; message_fmt: string; fid: number; pok: number; tok: number; tuid: number }>(
        `SELECT p.pid,p.uid,p.create_date,p.message_fmt,p.ok AS pok,t.fid AS fid,t.ok AS tok,t.uid AS tuid FROM ${P} p INNER JOIN ${T} t ON t.tid = p.tid WHERE p.pid = ?`,
      )
      .bind(pid)
      .first<{ pid: number; uid: number; create_date: number; message_fmt: string; fid: number; pok: number; tok: number; tuid: number }>();
    if (!head) throw new AppError(Code.NOT_FOUND, t('common.postNotFound'));
    if (!forumAccessUser(ctx, Number(head.fid), 'allowread')) throw new AppError(Code.NO_PERMISSION, t('common.groupPermDenied'));
    const seeCheck = hasSeeCheck(grouplist[viewer.gid]);
    // head 楼层与所属主题均须过审（或访问者为版务/作者）：否则待审/回收站内容可借本端点 head 字段泄露
    // （口径与帖内楼层列表的 canSeeUnapproved 一致；主题不可见时整端点 404）。
    const threadVisible = canSeeUnapproved(Number(head.tok), { seeCheck, isAuthor: Number(head.tuid) === viewer.uid });
    if (!threadVisible || !canSeeUnapproved(Number(head.pok), { seeCheck, isAuthor: Number(head.uid) === viewer.uid })) {
      throw new AppError(Code.NOT_FOUND, t('common.postNotFound'));
    }
    const off = shallowOffset(page, size);
    const [cnt, r] = await Promise.all([
      db.prepare<{ c: number }>(`SELECT COUNT(*) AS c FROM ${P} WHERE quotepid = ?`).bind(pid).first<{ c: number }>(),
      db
        .prepare<{ pid: number; uid: number; create_date: number; message_fmt: string; ok: number }>(
          `SELECT pid,uid,create_date,message_fmt,ok FROM ${P} WHERE quotepid = ? ORDER BY create_date ASC ${off.sql}`,
        )
        .bind(pid, ...off.params)
        .all(),
    ]);
    const total = Number(cnt?.c ?? 0);
    const rows = r.results.filter(
      (x) => canSeeUnapproved(Number(x.ok), { seeCheck, isAuthor: Number(x.uid) === viewer.uid }) && threadVisible,
    );
    const uids = [...new Set([Number(head.uid), ...rows.map((x) => Number(x.uid))])];
    const usersMap = new Map<number, { username: string; avatar: number; avatarAuto: string; credits: number; gid: number }>();
    if (uids.length) {
      const users = await db
        .prepare<{ uid: number; username: string; avatar: number; avatar_auto: string; credits: number; gid: number }>(
          `SELECT uid,username,avatar,avatar_auto,credits,gid FROM bbs_user WHERE uid IN (${uids.map(() => '?').join(',')})`,
        )
        .bind(...uids)
        .all();
      for (const u of users.results) {
        usersMap.set(Number(u.uid), {
          username: u.username,
          avatar: Number(u.avatar),
          avatarAuto: avatarAutoOf(Number(u.avatar), u.avatar_auto),
          credits: Number(u.credits) || 0,
          gid: Number(u.gid ?? 0),
        });
      }
    }
    const hotBadgeMap = await ensureUsersTopBadges(
      db,
      uids.map((uid) => ({ uid, credits: usersMap.get(uid)?.credits ?? 0 })),
    );
    const toItem = (pidV: number, uid: number, createDate: number, messageFmt: string): PostReplyItem => {
      const u = usersMap.get(uid);
      return {
        pid: pidV,
        uid,
        username: u?.username ?? '',
        avatar: u?.avatar ?? 0,
        ...(u?.gid === GroupId.VIP ? { gid: u.gid } : {}),
        ...(u?.avatarAuto ? { avatar_auto: u.avatarAuto } : {}),
        ...(hotBadgeMap.get(uid) ? { badge: hotBadgeMap.get(uid) } : {}),
        createDate,
        messageFmt,
      };
    };
    return ok(c, 'ok', {
      data: {
        head: toItem(Number(head.pid), Number(head.uid), Number(head.create_date), String(head.message_fmt ?? '')),
        list: rows.map((x) => toItem(Number(x.pid), Number(x.uid), Number(x.create_date), String(x.message_fmt ?? ''))),
        page,
        size,
        total,
        totalPage: totalPageOf(total, size),
      },
    });
  });

  /** GET /api/threads/:tid/favoriters：收藏者列表（按收藏时间倒序，≤50 人） */
  app.get('/api/threads/:tid/favoriters', async (c) => {
    const t = c.get('t');
    const { db, cache } = core(c);
    const tid = intParam(c.req.param('tid'));
    // 可见性口径与收藏 toggle / 其它读路径一致：无权版块与未过审/回收站主题的收藏者不可查，
    // 否则可借本端点探测不可见主题存在性、并泄露私密版块主题的收藏者社交关系。
    const [forumlist, grouplist, viewer] = await Promise.all([
      loadForumlist(cache, db),
      loadGrouplist(cache, db),
      loadViewer(cache, db, c),
    ]);
    const ctx = makeAccessCtx(viewer, forumlist, grouplist);
    const th = await db
      .prepare<{ fid: number; ok: number; uid: number }>(`SELECT fid,ok,uid FROM ${T} WHERE tid = ?`)
      .bind(tid)
      .first<{ fid: number; ok: number; uid: number }>();
    if (!th) throw new AppError(Code.NOT_FOUND, t('common.threadNotFoundOrDeleted'));
    if (!forumAccessUser(ctx, Number(th.fid), 'allowread')) throw new AppError(Code.NO_PERMISSION, t('common.groupPermDenied'));
    const seeCheck = hasSeeCheck(grouplist[viewer.gid]);
    if (!canSeeUnapproved(Number(th.ok), { seeCheck, isAuthor: Number(th.uid) === viewer.uid })) {
      throw new AppError(Code.NOT_FOUND, t('common.threadNotFoundOrDeleted'));
    }
    const [r, cnt] = await Promise.all([
      db
        .prepare<{ uid: number; username: string; avatar: number }>(
          'SELECT u.uid,u.username,u.avatar FROM bbs_favorite f JOIN bbs_user u ON u.uid = f.uid WHERE f.tid = ? ORDER BY f.create_date DESC LIMIT 50',
        )
        .bind(tid)
        .all(),
      db.prepare<{ c: number }>('SELECT COUNT(*) AS c FROM bbs_favorite WHERE tid = ?').bind(tid).first<{ c: number }>(),
    ]);
    const list: FavoriterItem[] = r.results.map((u) => ({ uid: u.uid, username: u.username, avatar: u.avatar }));
    return ok(c, 'ok', { data: { list, total: Number(cnt?.c ?? 0) } });
  });

  /**
   * GET /api/threads/:tid/me（#155 拆分）：当前访问者在本帖的身份态。
   *
   * 公共详情副本按游客最严口径进边缘缓存；偏好/权限/购买态只在此端点按真实 viewer
   * 实时计算，登录轨不缓存。判定口径与详情 handler 逐条对齐（版块可读、审核可见、付费墙、
   * 回复可见、版务权限），避免两处口径漂移造成付费段泄露。
   */
  app.get('/api/threads/:tid/me', async (c) => {
    const t = c.get('t');
    const { db, cache } = core(c);
    const tid = intParam(c.req.param('tid'));
    const [forumlist, grouplist, viewer] = await Promise.all([
      loadForumlist(cache, db),
      loadGrouplist(cache, db),
      loadViewer(cache, db, c),
    ]);
    const ctx = makeAccessCtx(viewer, forumlist, grouplist);
    const seeCheckPre = hasSeeCheck(grouplist[viewer.gid]);
    const preOkCond = seeCheckPre ? ' AND ok <> -2' : ' AND (ok = 1 OR (uid = ? AND ok <> -2))';
    const preOkParams = seeCheckPre ? [] : [viewer.uid];
    /* 批 ①：主题本体 + 全部楼层（只看 pid/uid/isfirst/ok/正文首帖）一次取回。
       楼层查询不依赖主题行结果，同批可省一整轮往返；无权限时白读一次楼层，属少见异常路径。 */
    const [threadRowRes, postsRes] = await db.batch([
      db.prepare<ThreadDetailRow>(`SELECT ${THREAD_DETAIL_COLS} FROM ${T} WHERE tid = ?`).bind(tid) as unknown as Stmt,
      db
        .prepare<PostRow>(`SELECT pid,uid,isfirst,ok,message_fmt FROM ${P} WHERE tid = ?${preOkCond}`)
        .bind(tid, ...preOkParams) as unknown as Stmt,
    ]);
    const thread = ((threadRowRes?.results ?? [])[0] ?? null) as ThreadDetailRow | null;
    if (!thread) throw new AppError(Code.NOT_FOUND, t('common.threadNotFoundOrDeleted'));
    const forum = forumlist[thread.fid];
    if (!forum) throw new AppError(Code.NOT_FOUND, t('common.forumNotFound'));
    const forumAllowed = forumAccessUser(ctx, Number(thread.fid), 'allowread');
    if (!forumAllowed && !(isVipThread(thread) && vipThreadAccess(thread, viewer)))
      throw new AppError(Code.NO_PERMISSION, t('common.groupPermDenied'));
    const seeCheck = hasSeeCheck(grouplist[viewer.gid]);
    if (!canSeeUnapproved(Number(thread.ok), { seeCheck, isAuthor: Number(thread.uid) === viewer.uid }))
      throw new AppError(Code.NOT_FOUND, t('common.threadNotFoundOrDeleted'));
    /* VIP 身份墙：正文接口对无权者直接 403，而不是 200 + 空正文。
       200 的语义是「请求成功、这就是全部内容」，脚本/代理分不清「被锁」与「帖子本来就空」；
       403 明确表示「资源存在但你没权限」，配合 robots 与 noindex 才是一套完整口径。 */
    if (isVipThread(thread) && !vipThreadAccess(thread, viewer))
      throw new AppError(Code.NO_PERMISSION, t('thread.vipRequired'), {}, 403);

    const isAuthor = viewer.uid > 0 && Number(thread.uid) === viewer.uid;
    const posts = ((postsRes?.results ?? []) as unknown as PostRow[]).filter((p) =>
      canSeeUnapproved(Number(p.ok), { seeCheck, isAuthor: Number(p.uid) === viewer.uid }),
    );
    const pids = posts.map((p) => Number(p.pid));
    const firstPost = posts.find((p) => p.isfirst === 1);

    /* 批 ②：附件计数 + 个人态（点赞/收藏/回复/楼层点赞）一次取回。
       attachCount 只关心首帖附件数，因此按 pid 单点 COUNT，不必把整帖附件拉回。
       needPaid 依赖附件计数，故付费记录（仅付费帖才需要）单独补一条，最多 3 轮往返（原来 5~6 轮）。 */
    const payBlock = firstPost ? hasPayBlock(String(firstPost.message_fmt ?? '')) : false;
    const bStmts: Stmt[] = [];
    const bKind: string[] = [];
    const pushB = (kind: string, stmt: unknown): void => {
      bKind.push(kind);
      bStmts.push(stmt as Stmt);
    };
    if (firstPost)
      pushB(
        'attachCnt',
        db.prepare('SELECT COUNT(*) AS c FROM bbs_attach WHERE pid = ?').bind(Number(firstPost.pid)),
      );
    if (viewer.uid > 0) {
      pushB('like', db.prepare('SELECT 1 AS x FROM bbs_like WHERE uid = ? AND tid = ?').bind(viewer.uid, tid));
      pushB('fav', db.prepare('SELECT 1 AS x FROM bbs_favorite WHERE uid = ? AND tid = ?').bind(viewer.uid, tid));
      pushB(
        'replied',
        db.prepare(`SELECT 1 AS x FROM ${P} WHERE tid = ? AND uid = ? AND ok = 1 LIMIT 1`).bind(tid, viewer.uid),
      );
      if (pids.length)
        pushB(
          'mineLikes',
          db
            .prepare(`SELECT pid FROM bbs_post_like WHERE uid = ? AND pid IN (${pids.map(() => '?').join(',')})`)
            .bind(viewer.uid, ...pids),
        );
    }
    const bRes = bStmts.length ? await db.batch(bStmts) : [];
    const takeB = (kind: string): Array<Record<string, unknown>> => {
      const k = bKind.indexOf(kind);
      return k < 0 ? [] : ((bRes[k]?.results ?? []) as Array<Record<string, unknown>>);
    };

    const threadFiles = Number((thread as unknown as { files?: number }).files ?? 0);
    const threadImages = Number((thread as unknown as { images?: number }).images ?? 0);
    const attachCount = Math.max(Number(takeB('attachCnt')[0]?.c ?? 0), threadFiles + threadImages);
    const needPaid = needsPurchase({ contentBuy: thread.content_buy, hasPayBlock: payBlock, attachCount });

    /* 个人态：游客（uid=0）不查个人行，各偏好位默认 false */
    let liked = false;
    let favorited = false;
    let replied = false;
    let purchased = true;
    const likedPids = new Set<number>();
    if (viewer.uid > 0) {
      liked = takeB('like').length > 0;
      favorited = takeB('fav').length > 0;
      replied = takeB('replied').length > 0;
      for (const r of takeB('mineLikes')) likedPids.add(Number(r.pid));
      if (needPaid) {
        const paidRow = await db
          .prepare('SELECT 1 AS x FROM bbs_paylist WHERE tid = ? AND uid = ? AND type = 1')
          .bind(tid, viewer.uid)
          .first<{ x: number } | null>();
        purchased = viewer.gid === 1 || viewer.gid === 2 || !!paidRow || isAuthor;
      }
    }

    const hiddenVisible = viewer.uid > 0 && (isAuthor || replied);
    const bounty = await loadBountyView(db, cache, tid, viewer, ctx, forum, Math.floor(Date.now() / 1000));

    const me: ThreadDetailMe = {
      liked,
      favorited,
      purchased,
      hiddenVisible,
      replied,
      isAuthor,
      perms: {
        allowpost:
          forumAccessUser(ctx, Number(thread.fid), 'allowpost') &&
          (!Number(thread.closed) || forumAccessMod(ctx, Number(thread.fid), 'allowtop')),
        allowupdate: canUpdatePost(ctx, Number(thread.fid), Number(thread.uid)),
        allowdelete: canDeletePost(ctx, Number(thread.fid), Number(thread.uid)),
        allowmod: forumAccessMod(ctx, Number(thread.fid), 'allowtop'),
        seeCheck,
      },
      likedPids: [...likedPids],
      canEditPids: posts.filter((p) => canUpdatePost(ctx, Number(thread.fid), Number(p.uid))).map((p) => Number(p.pid)),
      canDeletePids: posts.filter((p) => canDeletePost(ctx, Number(thread.fid), Number(p.uid))).map((p) => Number(p.pid)),
      bounty: bounty ? { canAccept: bounty.canAccept, canCancel: bounty.canCancel } : null,
    };
    return ok(c, 'ok', { data: me });
  });

  /**
   * GET /api/threads/:tid/content?page=（#155 拆分）：解锁后返回本页完整楼层正文。
   *
   * 服务端独立重判购买态 / 回复可见，不信赖前端标志；未解锁直接拒绝，绝不下发付费段。
   * 付费墙口径与详情、附件下载闸门一致（paid.ts 的 needsPurchase + 作者/管理员/超版豁免）。
   */
  app.get('/api/threads/:tid/content', async (c) => {
    const t = c.get('t');
    const { db, cache } = core(c);
    const tid = intParam(c.req.param('tid'));
    const page = Math.max(1, intParam(c.req.query('page'), 1));
    const [forumlist, grouplist, viewer] = await Promise.all([
      loadForumlist(cache, db),
      loadGrouplist(cache, db),
      loadViewer(cache, db, c),
    ]);
    const ctx = makeAccessCtx(viewer, forumlist, grouplist);
    /* 游客内容闸：正文单独成接口，只拦详情等于没拦 */
    lockGuest(viewer, t, 'thread');
    const thread = await db
      .prepare<ThreadDetailRow>(`SELECT ${THREAD_DETAIL_COLS} FROM ${T} WHERE tid = ?`)
      .bind(tid)
      .first<ThreadDetailRow>();
    if (!thread) throw new AppError(Code.NOT_FOUND, t('common.threadNotFoundOrDeleted'));
    const forum = forumlist[thread.fid];
    if (!forum) throw new AppError(Code.NOT_FOUND, t('common.forumNotFound'));
    const forumAllowed = forumAccessUser(ctx, Number(thread.fid), 'allowread');
    if (!forumAllowed && !(isVipThread(thread) && vipThreadAccess(thread, viewer)))
      throw new AppError(Code.NO_PERMISSION, t('common.groupPermDenied'));
    const seeCheck = hasSeeCheck(grouplist[viewer.gid]);
    if (!canSeeUnapproved(Number(thread.ok), { seeCheck, isAuthor: Number(thread.uid) === viewer.uid }))
      throw new AppError(Code.NOT_FOUND, t('common.threadNotFoundOrDeleted'));
    if (isVipThread(thread) && !vipThreadAccess(thread, viewer))
      throw new AppError(Code.NO_PERMISSION, t('thread.vipRequired'));

    const isAuthor = viewer.uid > 0 && Number(thread.uid) === viewer.uid;
    const postOkCond = seeCheck ? ' AND ok <> -2' : ' AND (ok = 1 OR (uid = ? AND ok <> -2))';
    const postOkParams = seeCheck ? [] : [viewer.uid];
    const off = shallowOffset(page, PageSize.POST_PAGE);
    const postsR = await db
      .prepare<PostRow>(`SELECT pid,uid,isfirst,ok,message,message_fmt FROM ${P} WHERE tid = ?${postOkCond} ORDER BY pid ASC ${off.sql}`)
      .bind(tid, ...postOkParams, ...off.params)
      .all();
    const posts = postsR.results.filter((p) =>
      canSeeUnapproved(Number(p.ok), { seeCheck, isAuthor: Number(p.uid) === viewer.uid }),
    );

    /* 主题级付费载体：首帖正文（本页可能不含首帖 → 按 tid+isfirst 补查）+ 主题累计附件数 */
    const firstInPage = posts.find((p) => p.isfirst === 1);
    const firstRow = firstInPage
      ? firstInPage
      : await db
          .prepare<PostRow>(`SELECT message_fmt FROM ${P} WHERE tid = ? AND isfirst = 1`)
          .bind(tid)
          .first<PostRow>();
    const payBlock = hasPayBlock(String(firstRow?.message_fmt ?? ''));
    const threadFiles = Number((thread as unknown as { files?: number }).files ?? 0);
    const threadImages = Number((thread as unknown as { images?: number }).images ?? 0);
    const needPaid = needsPurchase({ contentBuy: thread.content_buy, hasPayBlock: payBlock, attachCount: threadFiles + threadImages });

    /* 独立重判：作者 / 管理员(gid1) / 超版(gid2) 豁免，其余须有 type=1 购买记录 */
    let replied = false;
    let purchased = true;
    if (needPaid) {
      const staff = isAuthor || viewer.gid === 1 || viewer.gid === 2;
      if (viewer.uid <= 0) throw new AppError(Code.NOT_LOGIN, t('attach.loginForDownload'));
      if (!staff) {
        const paidRow = await db
          .prepare('SELECT 1 AS x FROM bbs_paylist WHERE tid = ? AND uid = ? AND type = 1')
          .bind(tid, viewer.uid)
          .first<{ x: number } | null>();
        purchased = !!paidRow;
        if (!purchased) throw new AppError(Code.NO_PERMISSION, t('attach.buyRequired'));
      }
    }
    if (viewer.uid > 0) {
      const repliedRow = await db
        .prepare(`SELECT 1 AS x FROM ${P} WHERE tid = ? AND uid = ? AND ok = 1 LIMIT 1`)
        .bind(tid, viewer.uid)
        .first<{ x: number } | null>();
      replied = !!repliedRow;
    }
    const hiddenVisible = viewer.uid > 0 && (isAuthor || replied);

    /* 解锁后本页完整附件（含回复可见件）：公共副本按游客剥离 replyHide，这里随正文二次回传 */
    const contentPids = posts.map((p) => Number(p.pid));
    const attachByPid = new Map<number, AttachItem[]>();
    if (contentPids.length) {
      const aRows = await db
        .prepare<AttachRow>(
          `SELECT aid,pid,uid,orgfilename,filesize,isimage,width,height,downloads,create_date,reply_hide FROM bbs_attach WHERE pid IN (${contentPids.map(() => '?').join(',')}) ORDER BY aid ASC`,
        )
        .bind(...contentPids)
        .all();
      for (const a of aRows.results as AttachRow[]) {
        const item: AttachItem = {
          aid: a.aid,
          tid: thread.tid,
          pid: a.pid,
          orgfilename: a.orgfilename,
          filesize: a.filesize,
          isimage: a.isimage,
          width: a.width,
          height: a.height,
          downloads: a.downloads,
          createDate: a.create_date,
          ...(Number(a.reply_hide) === 1 ? { replyHide: true } : {}),
        };
        const list = attachByPid.get(Number(a.pid)) ?? [];
        list.push(item);
        attachByPid.set(Number(a.pid), list);
      }
    }

    const list: ThreadContentData['list'] = posts.map((p) => {
      const editable = canUpdatePost(ctx, Number(thread.fid), Number(p.uid));
      return {
        pid: Number(p.pid),
        messageFmt: applyHideVisibility(String(p.message_fmt ?? ''), hiddenVisible),
        // 仅可编辑者回传原文 message（编辑回显初值）；其余楼层不下发原文
        ...(editable ? { message: String(p.message ?? '') } : {}),
        attaches: attachByPid.get(Number(p.pid)) ?? [],
      };
    });
    return ok(c, 'ok', { data: { list } satisfies ThreadContentData });
  });

  /** POST /api/threads/:tid/like：点赞/取消赞 toggle（登录态，bbs_like 唯一键防重） */
  /**
   * POST /api/threads/:tid/tip —— 普通用户金币打赏（v20）
   * body: { amount: number; nonce: string }；幂等由 bbs_thread_reward.biz_key 部分唯一索引兜底。
   * 权限：登录 + 版块 allowread + 主题审核可见（与点赞同口径）；不能打赏自己（core 内校验）。
   */
  app.post('/api/threads/:tid/tip', async (c) => {
    const t = c.get('t');
    const { db, cache } = core(c);
    const viewer = await loadViewer(cache, db, c);
    if (viewer.uid <= 0) throw new AppError(Code.NOT_LOGIN, t('common.pleaseLogin'));
    const tid = intParam(c.req.param('tid'));
    const b = await readJson<{ amount?: unknown; nonce?: unknown }>(c);
    const amount = Math.trunc(Number(b.amount));
    const nonce = String(b.nonce ?? '').trim();

    const [forumlist, grouplist] = await Promise.all([loadForumlist(cache, db), loadGrouplist(cache, db)]);
    const ctx = makeAccessCtx(viewer, forumlist, grouplist);
    const th = await db
      .prepare<{ fid: number; ok: number; uid: number; subject: string }>(
        `SELECT fid,ok,uid,subject FROM ${T} WHERE tid = ?`,
      )
      .bind(tid)
      .first<{ fid: number; ok: number; uid: number; subject: string }>();
    if (!th) throw new AppError(Code.NOT_FOUND, t('common.threadNotFoundOrDeleted'));
    if (!forumAccessUser(ctx, Number(th.fid), 'allowread')) {
      throw new AppError(Code.NO_PERMISSION, t('common.groupPermDenied'));
    }
    const seeCheck = hasSeeCheck(grouplist[viewer.gid]);
    if (!canSeeUnapproved(Number(th.ok), { seeCheck, isAuthor: Number(th.uid) === viewer.uid })) {
      throw new AppError(Code.NOT_FOUND, t('common.threadNotFoundOrDeleted'));
    }

    // 作者通知 HTML：用户输入一律 escapeHtml，主题链接为站内相对路径
    const topic = `<a href="/thread/${tid}">${escapeHtml(String(th.subject ?? ''))}</a>`;
    const noticeHtml = t('tip.noticeToAuthor', {
      name: escapeHtml(viewer.username),
      amount: String(amount),
      topic,
    });

    const result = await createTipCore({ db, cache, t, viewer, tid, amount, nonce, noticeHtml });
    return ok(c, result.duplicated ? t('tip.duplicated') : t('tip.done'), { data: result });
  });

  /**
   * GET /api/bounty/config：悬赏公开配置（脱敏，供发帖表单渲染金额输入与有效期提示）。
   * 仅下发开关/限额/有效期；抽成比例属于结算侧，不在发帖表单暴露。
   */
  app.get('/api/bounty/config', async (c) => {
    const { db, cache } = core(c);
    const cfg = await loadBountyConfig(cache, db);
    return ok(c, 'ok', {
      data: { enabled: cfg.enabled, min: cfg.min, max: cfg.max, expireDays: cfg.expireDays },
    });
  });

  /**
   * POST /api/threads/:tid/bounty/accept：楼主或版主采纳最佳回复（status 0→1 抢锁 + 资金结算）。
   * body: { pid }。楼主本人永远不能采纳自己的回复；版主代采纳受后台开关约束。
   */
  app.post('/api/threads/:tid/bounty/accept', async (c) => {
    const t = c.get('t');
    const { db, cache } = core(c);
    const viewer = await loadViewer(cache, db, c);
    if (viewer.uid <= 0) throw new AppError(Code.NOT_LOGIN, t('common.pleaseLogin'));
    const tid = intParam(c.req.param('tid'));
    const b = await readJson<{ pid?: unknown }>(c);
    const pid = intParam(String(b.pid ?? 0));
    if (!pid) throw new AppError(Code.VALIDATION_ERROR, t('bounty.pidRequired'));

    const [forumlist, grouplist] = await Promise.all([loadForumlist(cache, db), loadGrouplist(cache, db)]);
    const ctx = makeAccessCtx(viewer, forumlist, grouplist);
    const th = await db
      .prepare<{ fid: number; ok: number; uid: number; subject: string }>(
        `SELECT fid,ok,uid,subject FROM ${T} WHERE tid = ?`,
      )
      .bind(tid)
      .first<{ fid: number; ok: number; uid: number; subject: string }>();
    if (!th) throw new AppError(Code.NOT_FOUND, t('common.threadNotFoundOrDeleted'));
    if (!forumAccessUser(ctx, Number(th.fid), 'allowread')) throw new AppError(Code.NO_PERMISSION, t('common.groupPermDenied'));
    const seeCheck = hasSeeCheck(grouplist[viewer.gid]);
    if (!canSeeUnapproved(Number(th.ok), { seeCheck, isAuthor: Number(th.uid) === viewer.uid })) {
      throw new AppError(Code.NOT_FOUND, t('common.threadNotFoundOrDeleted'));
    }
    const isOwner = Number(viewer.uid) === Number(th.uid);
    const isStaff = !isOwner && forumAccessMod(ctx, Number(th.fid), 'allowtop');
    if (!isOwner && !isStaff) throw new AppError(Code.NO_PERMISSION, t('bounty.acceptForbidden'));

    const result = await acceptBountyCore(db, cache, {
      tid,
      pid,
      operator: { uid: viewer.uid, gid: viewer.gid },
      isStaff,
      subject: String(th.subject ?? ''),
      t,
    });
    return ok(c, result.duplicated ? t('bounty.alreadySettled') : t('bounty.accepted'), { data: result });
  });

  /**
   * POST /api/threads/:tid/bounty/cancel：楼主或版主取消进行中的悬赏（status 0→3，全额退款）。
   * 已采纳/已退款的悬赏幂等返回，不重复放款。
   */
  app.post('/api/threads/:tid/bounty/cancel', async (c) => {
    const t = c.get('t');
    const { db, cache } = core(c);
    const viewer = await loadViewer(cache, db, c);
    if (viewer.uid <= 0) throw new AppError(Code.NOT_LOGIN, t('common.pleaseLogin'));
    const tid = intParam(c.req.param('tid'));

    const [forumlist, grouplist] = await Promise.all([loadForumlist(cache, db), loadGrouplist(cache, db)]);
    const ctx = makeAccessCtx(viewer, forumlist, grouplist);
    const th = await db
      .prepare<{ fid: number; ok: number; uid: number }>(`SELECT fid,ok,uid FROM ${T} WHERE tid = ?`)
      .bind(tid)
      .first<{ fid: number; ok: number; uid: number }>();
    if (!th) throw new AppError(Code.NOT_FOUND, t('common.threadNotFoundOrDeleted'));
    if (!forumAccessUser(ctx, Number(th.fid), 'allowread')) throw new AppError(Code.NO_PERMISSION, t('common.groupPermDenied'));
    const seeCheck = hasSeeCheck(grouplist[viewer.gid]);
    if (!canSeeUnapproved(Number(th.ok), { seeCheck, isAuthor: Number(th.uid) === viewer.uid })) {
      throw new AppError(Code.NOT_FOUND, t('common.threadNotFoundOrDeleted'));
    }
    const isOwner = Number(viewer.uid) === Number(th.uid);
    const isStaff = !isOwner && forumAccessMod(ctx, Number(th.fid), 'allowtop');
    if (!isOwner && !isStaff) throw new AppError(Code.NO_PERMISSION, t('bounty.cancelForbidden'));

    const result = await cancelBountyCore(db, cache, { tid, operatorUid: viewer.uid, isStaff, t });
    return ok(c, result.duplicated ? t('bounty.alreadySettled') : t('bounty.cancelled'), { data: result });
  });

  app.post('/api/threads/:tid/like', async (c) => {
    const t = c.get('t');
    const { db, cache } = core(c);
    const viewer = await loadViewer(cache, db, c);
    if (viewer.uid <= 0) throw new AppError(Code.NOT_LOGIN, t('common.pleaseLogin'));
    const tid = intParam(c.req.param('tid'));
    // 可见性口径与收藏 toggle 一致（防借点赞成功与否反查探测不可见主题）
    const [forumlist, grouplist] = await Promise.all([loadForumlist(cache, db), loadGrouplist(cache, db)]);
    const ctx = makeAccessCtx(viewer, forumlist, grouplist);
    const th = await db
      .prepare<{ fid: number; ok: number; uid: number }>(`SELECT fid,ok,uid FROM ${T} WHERE tid = ?`)
      .bind(tid)
      .first<{ fid: number; ok: number; uid: number }>();
    if (!th) throw new AppError(Code.NOT_FOUND, t('common.threadNotFoundOrDeleted'));
    if (!forumAccessUser(ctx, Number(th.fid), 'allowread')) throw new AppError(Code.NO_PERMISSION, t('common.groupPermDenied'));
    const seeCheck = hasSeeCheck(grouplist[viewer.gid]);
    if (!canSeeUnapproved(Number(th.ok), { seeCheck, isAuthor: Number(th.uid) === viewer.uid })) {
      throw new AppError(Code.NOT_FOUND, t('common.threadNotFoundOrDeleted'));
    }
    let existing = await db
      .prepare<{ uid: number }>('SELECT uid FROM bbs_like WHERE uid = ? AND tid = ?')
      .bind(viewer.uid, tid)
      .first<{ uid: number }>();
    if (existing) {
      await db.batch([db.prepare('DELETE FROM bbs_like WHERE uid = ? AND tid = ?').bind(viewer.uid, tid) as unknown as Stmt]);
    } else {
      try {
        await db.prepare('INSERT INTO bbs_like (uid, tid, create_date) VALUES (?, ?, ?)').bind(viewer.uid, tid, now()).run();
      } catch (e) {
        // 并发双击：两请求都查到「未赞」，第二个 INSERT 撞唯一键 —— 此刻库中确实已有一条赞。
        // 必须保持 existing=null 按「已点赞」返回；置为非空会谎称已取消 + liked:false，前端状态与 DB 相反。
        const msg = e instanceof Error ? e.message : String(e);
        if (!/UNIQUE constraint failed/i.test(msg)) throw e;
        existing = null;
      }
    }
    const cnt = await db
      .prepare<{ c: number }>('SELECT COUNT(*) AS c FROM bbs_like WHERE tid = ?')
      .bind(tid)
      .first<{ c: number }>();
    return ok(c, existing ? t('thread.likeCancelled') : t('thread.liked'), { data: { likes: Number(cnt?.c ?? 0), liked: !existing } });
  });

  /**
   * POST /api/posts/:pid/like：楼层点赞/取消赞 toggle（bbs_post_like 唯一键防重）。
   *  和主题点赞（bbs_like）独立；返回该楼层最新点赞数与当前访问者态。
   *  可见性口径同帖内楼层列表：版块 allowread + 主题/楼层审核位（版务与作者可见待审）。
   */
  app.post('/api/posts/:pid/like', async (c) => {
    const t = c.get('t');
    const { db, cache } = core(c);
    const viewer = await loadViewer(cache, db, c);
    if (viewer.uid <= 0) throw new AppError(Code.NOT_LOGIN, t('common.pleaseLogin'));
    if (!(await lightOn(cache, db))) throw new AppError(Code.NOT_FOUND, t('light.featureDisabled'));
    const pid = intParam(c.req.param('pid'));
    const [forumlist, grouplist] = await Promise.all([loadForumlist(cache, db), loadGrouplist(cache, db)]);
    const ctx = makeAccessCtx(viewer, forumlist, grouplist);
    const post = await db
      .prepare<{ pid: number; tid: number; pok: number; puid: number; fid: number; tok: number; tuid: number }>(
        `SELECT p.pid,p.tid,p.ok AS pok,p.uid,t.fid,t.ok AS tok,t.uid AS tuid FROM ${P} p INNER JOIN ${T} t ON t.tid = p.tid WHERE p.pid = ?`,
      )
      .bind(pid)
      .first<{ pid: number; tid: number; pok: number; puid: number; fid: number; tok: number; tuid: number }>();
    if (!post) throw new AppError(Code.NOT_FOUND, t('common.postNotFound'));
    if (!forumAccessUser(ctx, Number(post.fid), 'allowread')) throw new AppError(Code.NO_PERMISSION, t('common.groupPermDenied'));
    const seeCheck = hasSeeCheck(grouplist[viewer.gid]);
    const threadVisible = canSeeUnapproved(Number(post.tok), { seeCheck, isAuthor: Number(post.tuid) === viewer.uid });
    const postVisible = canSeeUnapproved(Number(post.pok), { seeCheck, isAuthor: Number(post.puid) === viewer.uid });
    if (!threadVisible || !postVisible) throw new AppError(Code.NOT_FOUND, t('common.postNotFound'));
    let existing = await db
      .prepare<{ uid: number }>('SELECT uid FROM bbs_post_like WHERE uid = ? AND pid = ?')
      .bind(viewer.uid, pid)
      .first<{ uid: number }>();
    if (existing) {
      await db.batch([db.prepare('DELETE FROM bbs_post_like WHERE uid = ? AND pid = ?').bind(viewer.uid, pid) as unknown as Stmt]);
    } else {
      try {
        await db
          .prepare('INSERT INTO bbs_post_like (uid,pid,tid,create_date) VALUES (?,?,?,?)')
          .bind(viewer.uid, pid, Number(post.tid), now())
          .run();
      } catch (e) {
        // 并发双击撞唯一约束 → 库中已点赞，按「已点赞」幂等成功（同主题点赞口径，不得倒置为取消）
        const msg = e instanceof Error ? e.message : String(e);
        if (!/UNIQUE constraint failed/i.test(msg)) throw e;
        existing = null;
      }
    }
    const cnt = await db
      .prepare<{ c: number }>('SELECT COUNT(*) AS c FROM bbs_post_like WHERE pid = ?')
      .bind(pid)
      .first<{ c: number }>();
    return ok(c, existing ? t('thread.likeCancelled') : t('thread.liked'), { data: { likes: Number(cnt?.c ?? 0), liked: !existing } });
  });


  /**
   * GET /api/threads/:tid/hot-posts?limit=&threshold=&includeFirst=
   *  帖子内「热门回复」卡：同帖点赞数 ≥ 阈值的回复，按点赞数倒序取 N 条；
   *  默认剔除主贴（hot_like_isfirst=0），第 1 页展示；版块可读性与审核位过滤同帖内口径。
   */
  app.get('/api/threads/:tid/hot-posts', async (c) => {
    const t = c.get('t');
    const { db, cache } = core(c);
    if (!(await lightOn(cache, db))) throw new AppError(Code.NOT_FOUND, t('light.featureDisabled'));
    const tid = intParam(c.req.param('tid'));
    const limit = Math.min(50, Math.max(1, intParam(c.req.query('limit'), 5)));
    const threshold = Math.min(999, Math.max(1, intParam(c.req.query('threshold'), 10)));
    const includeFirst = c.req.query('includeFirst') === '1';
    const [forumlist, grouplist, viewer] = await Promise.all([
      loadForumlist(cache, db),
      loadGrouplist(cache, db),
      loadViewer(cache, db, c),
    ]);
    const ctx = makeAccessCtx(viewer, forumlist, grouplist);
    /* 游客内容闸：热门回复是正文的一部分 */
    lockGuest(viewer, t, 'thread');
    const th = await db
      .prepare<{ fid: number; ok: number; uid: number; content_buy: number }>('SELECT fid,ok,uid,content_buy FROM bbs_thread WHERE tid = ?')
      .bind(tid)
      .first<{ fid: number; ok: number; uid: number; content_buy: number }>();
    if (!th) throw new AppError(Code.NOT_FOUND, t('common.threadNotFoundOrDeleted'));
    if (!forumAccessUser(ctx, Number(th.fid), 'allowread')) throw new AppError(Code.NO_PERMISSION, t('common.groupPermDenied'));
    const seeCheck = hasSeeCheck(grouplist[viewer.gid]);
    // 主题级审核可见性：主题已入回收站/待审但楼层 ok=1 时，热门回复不得成为绕行读入口（与详情/点赞同口径）
    if (!canSeeUnapproved(Number(th.ok), { seeCheck, isAuthor: Number(th.uid) === viewer.uid })) {
      throw new AppError(Code.NOT_FOUND, t('common.threadNotFoundOrDeleted'));
    }
    const r = await db
      .prepare<{
        pid: number;
        uid: number;
        isfirst: number;
        doctype: number;
        quotepid: number;
        images: number;
        files: number;
        message_fmt: string | null;
        create_date: number;
        ok: number;
        likes: number;
      }>(
        `SELECT p.pid,p.uid,p.isfirst,p.doctype,p.quotepid,p.images,p.files,p.message_fmt,p.create_date,p.ok,COUNT(pl.uid) AS likes
         FROM ${P} p JOIN bbs_post_like pl ON pl.pid = p.pid
         WHERE p.tid = ?${includeFirst ? '' : ' AND p.isfirst = 0'}
         GROUP BY p.pid HAVING likes >= ?
         ORDER BY likes DESC, p.create_date DESC LIMIT ?`,
      )
      .bind(tid, threshold, limit)
      .all();
    const rows = r.results.filter((x) =>
      canSeeUnapproved(Number(x.ok), { seeCheck, isAuthor: Number(x.uid) === viewer.uid }),
    );
    // 付费墙：includeFirst=1 会把首帖带进热门回复列表，必须与详情页同口径校验购买态，
    // 否则未购游客可用 ?includeFirst=1&threshold=1 直读 [ttPay] 段全文（该接口还被匿名边缘缓存）。
    let firstVisible = true;
    const firstRow = rows.find((x) => Number(x.isfirst) === 1);
    if (firstRow && Number(th.content_buy) > 0 && hasPayBlock(firstRow.message_fmt)) {
      const paid =
        viewer.uid > 0
          ? await db
              .prepare<{ x: number }>('SELECT 1 AS x FROM bbs_paylist WHERE tid = ? AND uid = ? AND type = 1')
              .bind(tid, viewer.uid)
              .first<{ x: number }>()
          : null;
      // 管理员（gid=1）豁免，与详情页 purchased、附件闸门同口径
      firstVisible = viewer.gid === 1 || viewer.gid === 2 || Boolean(paid) || (viewer.uid > 0 && Number(th.uid) === viewer.uid);
    }
    const uids = [...new Set(rows.map((x) => Number(x.uid)))];
    // 当前访问者已赞集合（登录态；一次 IN 批量）
    const likedPids = new Set<number>();
    if (viewer.uid > 0 && rows.length) {
      const pids = rows.map((x) => Number(x.pid));
      const mine = await db
        .prepare<{ pid: number }>(`SELECT pid FROM bbs_post_like WHERE uid = ? AND pid IN (${pids.map(() => '?').join(',')})`)
        .bind(viewer.uid, ...pids)
        .all();
      for (const m of mine.results) likedPids.add(Number(m.pid));
    }
    const uMap = new Map<number, { username: string; avatar: number; uv: string; avatarAuto: string; gid: number }>();
    if (uids.length) {
      const us = await db
        .prepare<{ uid: number; username: string; avatar: number; v: string; avatar_auto: string; gid: number }>(
          `SELECT uid,username,avatar,v,avatar_auto,gid FROM bbs_user WHERE uid IN (${uids.map(() => '?').join(',')})`,
        )
        .bind(...uids)
        .all();
      for (const u of us.results) {
        uMap.set(Number(u.uid), {
          username: String(u.username),
          avatar: Number(u.avatar),
          uv: String(u.v ?? '0'),
          avatarAuto: avatarAutoOf(Number(u.avatar), u.avatar_auto),
          gid: Number(u.gid ?? 0),
        });
      }
    }
    /* 回复可见：热门回复卡同样可能带 [hide] 段，口径与详情一致（作者/已回复者可见） */
    const hotHiddenVisible =
      viewer.uid > 0 &&
      (Number(th.uid) === viewer.uid ||
        Boolean(
          await db
            .prepare<{ x: number }>(`SELECT 1 AS x FROM ${P} WHERE tid = ? AND uid = ? AND ok = 1 LIMIT 1`)
            .bind(tid, viewer.uid)
            .first<{ x: number }>(),
        ));
    const list: PostItem[] = rows.map((x) => {
      const u = uMap.get(Number(x.uid));
      return {
        pid: Number(x.pid),
        tid,
        uid: Number(x.uid),
        username: u?.username ?? '',
        avatar: u?.avatar ?? 0,
        ...((u?.uv ?? '0') !== '0' ? { v: u!.uv } : {}),
        ...(u?.avatarAuto ? { avatar_auto: u.avatarAuto } : {}),
        ...(u?.gid === GroupId.VIP ? { gid: u.gid } : {}),
        isfirst: Number(x.isfirst) as PostItem['isfirst'],
        doctype: Number(x.doctype) as PostItem['doctype'],
        quotepid: Number(x.quotepid),
        messageFmt: redactHideBlocks(
          Number(x.isfirst) === 1 && !firstVisible
            ? redactPaidBlocks(String(x.message_fmt ?? ''), true)
            : String(x.message_fmt ?? ''),
          hotHiddenVisible ? false : true,
        ),
        images: Number(x.images),
        files: Number(x.files),
        createDate: Number(x.create_date),
        ok: Number(x.ok),
        allowupdate: false,
        allowdelete: false,
        likes: Number(x.likes),
        liked: likedPids.has(Number(x.pid)),
      };
    });
    return ok(c, 'ok', { data: { list, threshold, limit } });
  });

  /**
   * GET /api/threads/hot-favorites?days=&limit=：热门收藏（窗口内收藏数倒序）
   * 统计窗口内（默认 30 天）按收藏数倒序；仅已过审主题；版块可读性按统一口径过滤。
   */
  app.get('/api/threads/hot-favorites', async (c) => {
    const { db, cache } = core(c);
    const [forumlist, grouplist, viewer] = await Promise.all([
      loadForumlist(cache, db),
      loadGrouplist(cache, db),
      loadViewer(cache, db, c),
    ]);
    const ctx = makeAccessCtx(viewer, forumlist, grouplist);
    const days = Math.min(365, Math.max(1, intParam(c.req.query('days'), 30)));
    const limit = Math.min(50, Math.max(1, intParam(c.req.query('limit'), 10)));
    const since = now() - days * 86400;
    const r = await db
      .prepare<{ tid: number; subject: string; fid: number; top: number; favorites: number }>(
        `SELECT t.tid, t.subject, t.fid, t.top, COUNT(*) AS favorites
         FROM bbs_favorite f INNER JOIN ${T} t ON t.tid = f.tid
         WHERE t.ok = 1 AND f.create_date >= ?
         GROUP BY t.tid ORDER BY favorites DESC, t.tid DESC LIMIT ?`,
      )
      .bind(since, limit * 2)
      .all();
    const list = threadListAccessFilter(ctx, r.results)
      .slice(0, limit)
      .map((x) => ({ tid: Number(x.tid), subject: String(x.subject ?? ''), favorites: Number(x.favorites ?? 0) }));
    return ok(c, 'ok', { data: { list, days, limit } });
  });

  /**
   * GET /api/posts/latest：最新评论（发现页「互动评论」列：
   * post_find(isfirst=0, quotepid=0, create_date desc, 10) —— 最新 10 条顶层回帖，
   * 下发作者头像/昵称 + 去标签正文摘要（25 字）+ 时间；版块可读性与审核位按统一口径过滤。
   */
  app.get('/api/posts/latest', async (c) => {
    const { db, cache } = core(c);
    const [forumlist, grouplist, viewer] = await Promise.all([
      loadForumlist(cache, db),
      loadGrouplist(cache, db),
      loadViewer(cache, db, c),
    ]);
    const ctx = makeAccessCtx(viewer, forumlist, grouplist);
    const r = await db
      .prepare<{ pid: number; tid: number; uid: number; message_fmt: string; create_date: number; fid: number; top: number }>(
        `SELECT p.pid,p.tid,p.uid,p.message_fmt,p.create_date,t.fid,t.top
         FROM ${P} p INNER JOIN ${T} t ON t.tid = p.tid
         WHERE p.isfirst = 0 AND p.quotepid = 0 AND p.ok = 1 AND t.ok = 1
         ORDER BY p.pid DESC LIMIT 20`,
      )
      .all();
    const rows = threadListAccessFilter(ctx, r.results).slice(0, 10);
    const uids = [...new Set(rows.map((x) => Number(x.uid)))];
    const users = new Map<number, { username: string; avatar: number }>();
    if (uids.length) {
      const us = await db
        .prepare<{ uid: number; username: string; avatar: number }>(
          `SELECT uid,username,avatar FROM bbs_user WHERE uid IN (${uids.map(() => '?').join(',')})`,
        )
        .bind(...uids)
        .all();
      for (const u of us.results) users.set(Number(u.uid), { username: u.username, avatar: Number(u.avatar) });
    }
    /* 游客内容闸：最新回复的 25 字摘要同样是正文，游客只保留作者与时间 */
    const titleOnly = GUEST_CONTENT_LOCKED && Number(viewer.uid) <= 0;
    const list = rows.map((x) => {
      // 去标签 + 压缩空白 + 25 字截断
      const text = String(x.message_fmt ?? '')
        .replace(/<[^>]*>/g, '')
        .replace(/&nbsp;/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      const chars = [...text];
      return {
        pid: Number(x.pid),
        tid: Number(x.tid),
        uid: Number(x.uid),
        username: users.get(Number(x.uid))?.username ?? '',
        avatar: users.get(Number(x.uid))?.avatar ?? 0,
        text: titleOnly ? '' : chars.length > 25 ? `${chars.slice(0, 25).join('')}…` : text,
        createDate: Number(x.create_date),
      };
    });
    return ok(c, 'ok', { data: { list, size: list.length } });
  });

  return app;
}
