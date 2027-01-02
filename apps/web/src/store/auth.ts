/** useAuth：bootstrap 一次拉取（setting/forumlist/grouplist/me），Zustand 全局态（§10.3） */
import { create } from 'zustand';
import {
  md5Hex,
  type AnnouncementItem,
  type BadgeProgress,
  type BadgeView,
  type MedalProgress,
  type ForumNode,
  type GroupRow,
  type NavItem,
  type SiteSetting,
  type UserBrief,
} from '@freeidx/shared';
import { bootstrap, login, logout, onSessionExpired, register, type LoginResult, type RegisterResult } from '../lib/api';
import { queryClient } from '../lib/query-client';

/**
 * 版块树快照（localStorage）：首帧直接渲染左侧「版块导航」与顶栏版块入口，不必等 bootstrap。
 *
 * 为什么需要：左栏数据没有独立请求，只吃 bootstrap 的 forumlist。而 bootstrap 是全站最贵的接口
 * （登录用户 8~10 次 D1，且响应含 me → 不吃边缘缓存），实测是左栏「空白卡 → 突然出现」的唯一原因。
 * 版块树是站点公开结构（游客同样可见、变更极低频），把它同步持久化后：
 *   首帧（同步读 localStorage，0 RTT）→ 左栏已是完整导航；bootstrap 回来后覆盖为新值。
 * 只存 forumlist/grouplist（公开结构），**不存 me/setting**（私域数据不落盘）。
 * TTL 7 天：超过后按无快照处理，避免长期未访问的用户看到远古版块表。
 */
const NAV_SNAPSHOT_KEY = 'freeidx:nav-snapshot';
const NAV_SNAPSHOT_TTL = 7 * 86400;

interface NavSnapshot {
  /** v2 起带上 setting.nav：顶栏导航配置也在 setting 里，不存快照的话首帧只能拿到版块树，
   *  于是刷新时顶栏会先渲染「一级版块列表」、bootstrap 回来再跳成后台配置的导航（用户看到的"版面错误"） */
  v: 1 | 2;
  ts: number;
  forumlist: ForumNode[];
  grouplist: GroupRow[];
  /** 后台「导航栏设置」的原始项（未过滤 on/sort，判断口径与 setting.nav 完全一致）；缺省 = 老快照 */
  nav?: NavItem[];
}

function readNavSnapshot(): NavSnapshot | null {
  try {
    const raw = localStorage.getItem(NAV_SNAPSHOT_KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as NavSnapshot;
    if ((s?.v !== 1 && s?.v !== 2) || !Array.isArray(s.forumlist) || !Array.isArray(s.grouplist)) return null;
    const age = Math.floor(Date.now() / 1000) - Number(s.ts ?? 0);
    if (!Number.isFinite(age) || age < 0 || age > NAV_SNAPSHOT_TTL) return null;
    return s;
  } catch {
    // 隐私模式 / 配额 / 坏 JSON：当作无快照，走原有 bootstrap 路径
    return null;
  }
}

function writeNavSnapshot(forumlist: ForumNode[], grouplist: GroupRow[], nav?: SiteSetting['nav']): void {
  try {
    localStorage.setItem(
      NAV_SNAPSHOT_KEY,
      JSON.stringify({ v: 2, ts: Math.floor(Date.now() / 1000), forumlist, grouplist, nav: nav ?? [] } satisfies NavSnapshot),
    );
  } catch {
    /* 写入失败仅本次会话少一份首帧快照，不影响功能 */
  }
}

/**
 * 品牌快照（localStorage）：logo / favicon / 站点名——首帧就要用，等不到 bootstrap。
 *
 * 为什么需要：SiteLogo 拿不到 setting 时渲染内置字标，于是每次刷新顶栏先闪一下
 * 「FreeIDX」源码字标，bootstrap 回来才换成后台上传的 logo（用户看到的就是"刷新变回原版 LOGO"）。
 * 这三项都是站点公开信息（游客也拿得到、改得极低频），同步持久化后首帧直接是正确 logo。
 * TTL 7 天，超期按无快照处理；后台改 logo 后下一次 bootstrap 立即覆盖。
 */
const BRAND_SNAPSHOT_KEY = 'freeidx:brand-snapshot';
const BRAND_SNAPSHOT_TTL = 7 * 86400;

export interface BrandSnapshot {
  sitename: string;
  logoUrl: string;
  faviconUrl: string;
}

function readBrandSnapshot(): BrandSnapshot | null {
  try {
    const raw = localStorage.getItem(BRAND_SNAPSHOT_KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as { v?: number; ts?: number; sitename?: string; logoUrl?: string; faviconUrl?: string };
    if (s?.v !== 1) return null;
    const age = Math.floor(Date.now() / 1000) - Number(s.ts ?? 0);
    if (!Number.isFinite(age) || age < 0 || age > BRAND_SNAPSHOT_TTL) return null;
    return { sitename: String(s.sitename ?? ''), logoUrl: String(s.logoUrl ?? ''), faviconUrl: String(s.faviconUrl ?? '') };
  } catch {
    return null;
  }
}

function writeBrandSnapshot(setting: { sitename?: string; logo_url?: string | null; favicon_url?: string | null }): void {
  try {
    localStorage.setItem(
      BRAND_SNAPSHOT_KEY,
      JSON.stringify({
        v: 1,
        ts: Math.floor(Date.now() / 1000),
        sitename: String(setting.sitename ?? ''),
        logoUrl: String(setting.logo_url ?? ''),
        faviconUrl: String(setting.favicon_url ?? ''),
      }),
    );
  } catch {
    /* 写入失败只是下次首帧少一层兜底，不影响功能 */
  }
}

/**
 * 壳页注入的品牌（Worker injectShell 写 window.__FI_BRAND__）：首次访问、无本地快照时也零闪。
 * 优先级：壳页注入 > 本地快照 > 内置字标。
 */
function readInjectedBrand(): BrandSnapshot | null {
  try {
    const b = (window as unknown as { __FI_BRAND__?: { sitename?: string; logo?: string } }).__FI_BRAND__;
    if (!b || (!b.logo && !b.sitename)) return null;
    return { sitename: String(b.sitename ?? ''), logoUrl: String(b.logo ?? ''), faviconUrl: '' };
  } catch {
    return null;
  }
}

const brandSnapshot = readInjectedBrand() ?? readBrandSnapshot();

/** 首帧可用的品牌信息：bootstrap 未回来时给 SiteLogo / favicon 用，避免闪回内置字标 */
export function getBrandSnapshot(): BrandSnapshot | null {
  return brandSnapshot;
}

/** 模块求值期同步读取（main.tsx 在 render 前 import 本模块 → 首帧即可用） */
const navSnapshot = readNavSnapshot();

interface AuthState {
  loaded: boolean;
  setting: SiteSetting | null;
  forumlist: ForumNode[];
  grouplist: GroupRow[];
  /** 首帧导航配置（来自本地快照；bootstrap 返回后以 setting.nav 为准，两者同构） */
  navSnapshot: NavItem[];
  me: (UserBrief & {
    threads?: number;
    posts?: number;
    credits?: number;
    /** 三币种：金币 / 人民币（分，显示 ÷100） */
    golds?: number;
    rmbs?: number;
    /** A 组社交计数（bootstrap me） */
    followers?: number;
    following?: number;
    favorites?: number;
    /** 未读消息数（bootstrap me，导航铃铛徽标） */
    unreadNotices?: number;
    /** 账号审核状态（bootstrap me）：1=正常 0=待审核 -1=未通过；非 1 首页顶部提示 */
    ok?: number;
    /** 小黑屋（bootstrap me）：生效中的封禁位（0=未封禁/已到期）1 禁言 2 禁访 4 禁登 */
    banScope?: number;
    /** 封禁到期（unix 秒，0=永久） */
    banUntil?: number;
    banReason?: string;
    /** see_check 组（bootstrap me）：列表显示审核图标、帖内现场审核按钮 */
    seeCheck?: boolean;
    /** 预设头像路径（user.avatar_auto，如 /avatars/7.png；avatar=0 且已设预设时才下发） */
    avatar_auto?: string;
    /** 主页背景预设编号（user.bgimg，'0'=默认 bg-0.png） */
    bgimg?: string;
    /** 管理员挂的自定义称号（空串/缺省 = 不显示） */
    title?: string;
    /** 已获得徽章（徽章墙） */
    badges?: BadgeView[];
    /** 当前最高档徽章（侧栏/顶栏） */
    topBadge?: BadgeView | null;
    /** 经验→下一档徽章进度 */
    badgeProgress?: BadgeProgress;
    /** 军职勋章（金币链） */
    medals?: BadgeView[];
    topMedal?: BadgeView | null;
    medalProgress?: MedalProgress;
  }) | null;
  /** 站点运行数据（posts/users 计数，bootstrap 随下发） */
  runtime?: { posts: number; users: number };
  /** 首页系统公告（bootstrap 随下发，省掉独立请求） */
  announcements: AnnouncementItem[];
  /** 在线人数（bootstrap 随下发，省掉 GET /api/online?summary=1） */
  online: number;
  /** 扩展插件经 bootstrap:contribute 注入的字段（§12 契约⑦，如 checkin/ads 配置） */
  ext?: Record<string, unknown>;
  error: string | null;
  /** 鉴权版本号：登录/注册/登出/切号/会话失效时 +1，App 用它作 key 重挂路由内容（见 load） */
  authEpoch: number;
  load: (force?: boolean) => Promise<void>;
  /** 只回写铃铛未读数（轮询/读消息后调用），不为了一位数去整包重拉 bootstrap */
  setUnreadNotices: (n: number) => void;
  refresh: () => Promise<void>;
  signIn: (input: { account: string; password: string; turnstileToken?: string }) => Promise<LoginResult>;
  signUp: (input: {
    username: string;
    email: string;
    password: string;
    emailCode?: string;
    /** 邀请码注册（register_mode=1 时必填） */
    inviteCode?: string;
    turnstileToken?: string;
  }) => Promise<RegisterResult>;
  signOut: () => Promise<void>;
}

/**
 * 在途请求单飞（性能项）：`main.tsx` 在模块求值时就发起 load()，`Layout` 挂载时还会再调一次。
 * 只判断 `loaded` 挡不住并发——bootstrap 未返回前两次调用都会真发请求（实测冷启动/慢网必现
 * 两个 /api/bootstrap，各打一次 D1，白等一个 RTT）。这里用模块级 Promise 合并。
 *
 * force（登录/登出/会话失效后的强制刷新）**不复用在途请求**：那个请求可能在本次鉴权变更
 * 之前就发出了，复用会拿到过期快照（例如刚登录完顶栏还是游客）。此时先等在途请求落地，
 * 再发一次新的；非 force 的并发调用则合并为同一次。
 */
let inflight: Promise<void> | null = null;

export const useAuth = create<AuthState>((set, get) => ({
  loaded: false,
  setting: null,
  /* 首帧即用快照渲染版块导航（bootstrap 返回后覆盖；无快照 → 空数组，与原行为一致） */
  forumlist: navSnapshot?.forumlist ?? [],
  grouplist: navSnapshot?.grouplist ?? [],
  navSnapshot: navSnapshot?.nav ?? [],
  me: null,
  announcements: [],
  online: 0,
  error: null,
  authEpoch: 0,
  load: async (force = false) => {
    if (!force) {
      if (get().loaded) return;
      if (inflight) return inflight;
    } else if (inflight) {
      await inflight.catch(() => undefined);
    }
    /* 等待在途请求期间任意一方可能已经把数据填好（非 force 场景不必再发） */
    if (!force && get().loaded) return;
    inflight = (async () => {
      try {
        const d = await bootstrap();
        /* 鉴权身份变更（登录/注册/登出/切号/会话失效）统一在这里收口，两个动作必须挨着做完：
         *   ① 身份变了就清空查询缓存——私域 key（['me']/['my-credits']/['my-favorites']…）不含 uid，
         *      invalidate 只标 stale，新账号首帧仍会渲染上一账号的邮箱/余额/订单；
         *   ② authEpoch +1——App 用它作 key 重挂路由内容，等价于一次「不用重载资源的 F5」。
         * 顺序是刻意的：clear 必须在 set 之前。曾经把 clear 放在 signIn 里 `await load()` 之后，
         * 而 set 已经触发重渲染、新页面挂载并发出查询，紧接着的 clear 又把这条在途查询销毁，
         * 表现就是「登录成功了，但页面不解锁、要手动刷新才看到帖子内容」。 */
        const prevUid = get().me?.uid ?? 0;
        const nextUid = d.me?.uid ?? 0;
        const changed = prevUid !== nextUid;
        if (changed) queryClient.clear();
        set({
          loaded: true,
          setting: d.setting,
          forumlist: d.forumlist,
          grouplist: d.grouplist,
          me: d.me,
          runtime: d.runtime,
          ext: d.ext,
          announcements: d.announcements ?? [],
          online: d.online ?? 0,
          error: null,
          authEpoch: changed ? get().authEpoch + 1 : get().authEpoch,
        });
        // 回填版块树快照：下次首帧（含刷新/新开标签）左栏直接出内容，不再等 bootstrap
        writeNavSnapshot(d.forumlist ?? [], d.grouplist ?? [], d.setting?.nav);
        // 回填品牌快照：下次刷新首帧直接是后台上传的 logo / favicon，不再闪内置字标
        writeBrandSnapshot(d.setting ?? {});
      } catch (e) {
        // 原始错误只在这里能看到：超时（ApiTimeoutError）、断网（TypeError）与服务端 5xx
        // 都可能是同一条「系统繁忙」之外的现场信息，控制台留痕便于用户/站长自查
        console.error('[auth] bootstrap failed:', e);
        set({ error: e instanceof Error ? e.message : String(e) });
      } finally {
        inflight = null;
      }
    })();
    return inflight;
  },
  setUnreadNotices: (n) => {
    const me = get().me;
    if (!me) return;
    const next = Math.max(0, Math.trunc(Number(n) || 0));
    if ((me.unreadNotices ?? 0) === next) return;
    set({ me: { ...me, unreadNotices: next } });
  },
  refresh: async () => {
    await get().load(true);
    // 改密/会话失效等场景同样改变了鉴权态：详情/列表的 perms 与计数由服务端按访问者下发，
    // 与 signIn/signUp/signOut 同口径失效全量缓存，避免游客界面配登录态缓存。
    void queryClient.invalidateQueries();
  },
  // 后端要求前端预哈希 md5(明文)（§8.4），登录/注册成功后 re-fetch bootstrap 让 me 生效
  // 缓存清理与页面重挂由 load() 内的身份变更分支统一负责，这里不要再 clear：
  // load 的 set 已经让新页面挂载并发出查询，事后 clear 会把它们摧毁（「登录后要手动刷新」的根因）。
  signIn: async (input) => {
    const r = await login({ account: input.account, password: md5Hex(input.password), turnstileToken: input.turnstileToken });
    await get().load(true);
    return r;
  },
  signUp: async (input) => {
    const r = await register({
      username: input.username,
      email: input.email,
      password: md5Hex(input.password),
      emailCode: input.emailCode,
      inviteCode: input.inviteCode,
      turnstileToken: input.turnstileToken,
    });
    await get().load(true);
    return r;
  },
  signOut: async () => {
    // 登出请求失败（CSRF 缺失/网络抖动）也必须清掉本地登录态：
    // 否则调用方 `.finally(() => navigate('/'))` 会跳首页，界面却仍显示已登录（顶栏头像/待办数），
    // 而服务端会话可能已失效 → 后续请求 401 前端不自知。
    try {
      await logout();
    } catch {
      // 登出接口失败（CSRF 缺失/网络抖动）不阻断本地清理：服务端会话可能已失效，
      // 前端继续显示「已登录」会造成后续请求 401 而界面不自知。
    } finally {
      // me 从有到无同样触发 load() 的身份变更分支：清缓存 + authEpoch+1（私域缓存不会留给下一个账号）
      await get().load(true);
    }
  },
}));
/*
 * 会话失效全局兜底：任何 API 信封返回 NOT_LOGIN 且本地仍是登录态（me 非空）时——
 * 服务端已吊销会话（改密/登出 = 全端 tv+1、100 天过期、管理员强制下线）——
 * 重拉 bootstrap 同步为游客态并失效全量查询缓存，让顶栏/操作按钮与真实态一致，
 * 而不是每个请求各自散点报「请登录」（P4：前台缺 401 → 感知 → 重登闭环）。
 * 5s 节流：并发请求同时 401 只触发一次刷新；游客本就 me=null，通知直接忽略。
 */
let lastSessionExpiredAt = 0;
onSessionExpired(() => {
  const { me, load } = useAuth.getState();
  if (!me) return;
  const nowTs = Date.now();
  if (nowTs - lastSessionExpiredAt < 5000) return;
  lastSessionExpiredAt = nowTs;
  void load(true).then(() => queryClient.invalidateQueries());
});
