/**
 * 路由表（§10.2）：前台全部路由由启用主题渲染（`ThemeRoute` 取主题 `pages.<name>`），
 * 后台是**独立外壳**（暗色 navbar、单列容器、自己的闸门），因此 /admin 前缀整体走 AdminRoutes，
 * 不套前台布局——前台/后台模板本就分属两个 view 目录。
 */
import { Link, Route, Routes, useLocation } from 'react-router';
import { Suspense, useEffect, useMemo, type ReactNode } from 'react';
import { useT } from './lib/i18n';
import { getBrandSnapshot, useAuth } from './store/auth';
import { detectDevice } from './lib/device';
import { Icon } from './components/icons';
import { PageLoading } from './components/PageLoading';
import { GuestLock } from './components/GuestLock';
import { NetStatus } from './components/NetStatus';
import { ThemeLayout } from './lib/theme/layout';
import { ThemeRoute } from './lib/theme/route';
import { lazyPage } from './lib/lazy-page';

/*
 * 路由级代码分割（§10.2）：前台页面已随「简蓝主题」迁至 apps/web/src/themes/light/pages/，
 * 由主题入口 themes/light/index.tsx 经 lazyPage() 注册（保持每页独立 chunk）；
 * 后台页在此处懒加载：普通访客只下载当前页 chunk，后台页与富文本编辑器 chunk 永不进入首屏。
 */

/* 后台是独立外壳（自带 Layout 与闸门），整块懒加载：普通访客完全不下发后台代码。
 * 统一经 lazyPage 包装：chunk 取不到（发版后旧 hash 失效、资产未上传）或导出缺失时
 * 抛 ChunkLoadError 而不是让 React 收到 undefined 组件，ErrorBoundary 据此整页刷新取新版本。 */
const AdminLayout = lazyPage(() => import('./admin/AdminLayout'), 'AdminLayout');
const AdminIndexPage = lazyPage(() => import('./admin/pages/AdminIndexPage'), 'AdminIndexPage');
const VersionUpdatePage = lazyPage(() => import('./admin/pages/VersionUpdatePage'), 'VersionUpdatePage');
const SettingPage = lazyPage(() => import('./admin/pages/SettingPage'), 'SettingPage');
/* 主题管理：启用/切换内置主题（清单由 lib/theme/registry 构建期自动发现，后端只存启用 id） */
const ThemePage = lazyPage(() => import('./admin/pages/ThemePage'), 'ThemePage');
const NavBarSettingPage = lazyPage(() => import('./admin/pages/NavBarSettingPage'), 'NavBarSettingPage');
const EmailSettingPage = lazyPage(() => import('./admin/pages/EmailSettingPage'), 'EmailSettingPage');
const InviteCodePage = lazyPage(() => import('./admin/pages/InviteCodePage'), 'InviteCodePage');
const ForumListPage = lazyPage(() => import('./admin/pages/ForumListPage'), 'ForumListPage');
const ForumEditPage = lazyPage(() => import('./admin/pages/ForumEditPage'), 'ForumEditPage');
const ThreadAdminPage = lazyPage(() => import('./admin/pages/ThreadAdminPage'), 'ThreadAdminPage');
const GroupListPage = lazyPage(() => import('./admin/pages/GroupListPage'), 'GroupListPage');
const GroupEditPage = lazyPage(() => import('./admin/pages/GroupEditPage'), 'GroupEditPage');
const UserListPage = lazyPage(() => import('./admin/pages/UserListPage'), 'UserListPage');
const UserEditPage = lazyPage(() => import('./admin/pages/UserEditPage'), 'UserEditPage');
/* 小黑屋名单（0025）：生效中的封禁与解封入口，挂在「用户」分组的 USER_TABS 上 */
const BannedPage = lazyPage(() => import('./admin/pages/BannedPage'), 'BannedPage');
const OtherPage = lazyPage(() => import('./admin/pages/OtherPage'), 'OtherPage');
/* 运行维护两个 tab（OTHER_TABS）：数据库孤儿行清理 / R2 未引用对象清理 */
const DbMaintenancePage = lazyPage(() => import('./admin/pages/DbMaintenancePage'), 'DbMaintenancePage');
const R2MaintenancePage = lazyPage(() => import('./admin/pages/R2MaintenancePage'), 'R2MaintenancePage');
const ModlogPage = lazyPage(() => import('./admin/pages/ModlogPage'), 'ModlogPage');
const ExtensionPage = lazyPage(() => import('./admin/pages/ExtensionPage'), 'ExtensionPage');
const ExtensionEditPage = lazyPage(() => import('./admin/pages/ExtensionEditPage'), 'ExtensionEditPage');
const VipPlanPage = lazyPage(() => import('./admin/pages/VipPlanPage'), 'VipPlanPage');
const OrderAdminPage = lazyPage(() => import('./admin/pages/OrderAdminPage'), 'OrderAdminPage');
const CardAdminPage = lazyPage(() => import('./admin/pages/CardAdminPage'), 'CardAdminPage');
const GoldCardAdminPage = lazyPage(() => import('./admin/pages/GoldCardAdminPage'), 'GoldCardAdminPage');
/* 抽奖轮盘管理（v16，0048）：活动配置 / 奖品 CRUD / 中奖记录 */
const LotteryAdminPage = lazyPage(() => import('./admin/pages/LotteryAdminPage'), 'LotteryAdminPage');
const PointsPage = lazyPage(() => import('./admin/pages/PointsPage'), 'PointsPage');
const BadgeAdminPage = lazyPage(() => import('./admin/pages/BadgeAdminPage'), 'BadgeAdminPage');
const PayIncomePage = lazyPage(() => import('./admin/pages/PayIncomePage'), 'PayIncomePage');
const NoticeAdminPage = lazyPage(() => import('./admin/pages/NoticeAdminPage'), 'NoticeAdminPage');
const CheckPage = lazyPage(() => import('./admin/pages/CheckPage'), 'CheckPage');
/* 违禁词过滤（本站新增）：开关 + 字数上下限 + 词表 + 试跑 */
const SensitivePage = lazyPage(() => import('./admin/pages/SensitivePage'), 'SensitivePage');
const AdminVPage = lazyPage(() => import('./admin/pages/AdminVPage'), 'AdminVPage');

/**
 * 游客内容闸（2027-01）：帖子详情、版块页、搜索页只对登录用户开放，
 * 游客只能在列表里看到标题。列表点击由 lib/guest-guard.ts 拦成登录弹窗，
 * 这里管直链进入（地址栏、分享链接、书签）：不渲染页面，改用整页登录引导，
 * 也顺带避免游客触发详情接口换回一个 -1 错误页。
 * bootstrap 未回来时先显示 loading，否则已登录用户刷新会闪一下登录卡。
 */
function GuestGate({ children, variant }: { children: ReactNode; variant: 'thread' | 'forum' | 'search' }) {
  const loaded = useAuth((s) => s.loaded);
  const me = useAuth((s) => s.me);
  if (!loaded) return <PageLoading />;
  if (!me) return <GuestLock variant={variant} />;
  return <>{children}</>;
}

function ComingSoon({ label }: { label: string }) {
  const t = useT();
  return (
    <div className="zh-card px-6 py-10 text-center">
      <p className="font-medium">{label}</p>
      <p className="mt-2 text-sm text-muted-foreground">{t('coming_soon_hint')}</p>
      <Link className="mt-4 inline-block text-sm text-brand" to="/">
        {t('back_to_home')}
      </Link>
    </div>
  );
}

/** 后台外壳自带顶栏/页脚，故不套前台 Layout。
 *  Suspense 边界在此层：AdminLayout 外壳与其子页各自懒加载，外壳先渲染、子页随后补入。 */
function AdminRoutes() {
  const t = useT();
  return (
    <Suspense fallback={<PageLoading />}>
      <Routes>
        <Route path="/admin" element={<AdminLayout />}>
          <Route index element={<AdminIndexPage />} />
          <Route path="setting" element={<SettingPage />} />
          <Route path="setting/email" element={<EmailSettingPage />} />
          {/* 邀请码管理（v25，0054）：注册模式为「邀请码注册」时按码放行 */}
          <Route path="setting/invite" element={<InviteCodePage />} />
          {/* 主题管理（系统分组）：启用/切换内置主题，整页刷新后生效 */}
          <Route path="themes" element={<ThemePage />} />
          {/* 导航栏设置（主页菜单下）：配置前台顶栏自定义导航项 */}
          <Route path="nav" element={<NavBarSettingPage />} />
          <Route path="forums" element={<ForumListPage />} />
          <Route path="forums/new" element={<ForumEditPage />} />
          <Route path="forums/:fid/edit" element={<ForumEditPage />} />
          <Route path="threads" element={<ThreadAdminPage />} />
          <Route path="groups" element={<GroupListPage />} />
          <Route path="groups/:gid/edit" element={<GroupEditPage />} />
          <Route path="users" element={<UserListPage />} />
          <Route path="users/new" element={<UserEditPage />} />
          <Route path="users/:uid/edit" element={<UserEditPage />} />
          {/* 小黑屋：生效中的封禁名单与解封入口（对应 USER_TABS 的「黑名单」tab） */}
          <Route path="banned" element={<BannedPage />} />
          <Route path="other" element={<OtherPage />} />
          {/* 运行维护：数据库孤儿清理 / R2 未引用对象清理（对应 OTHER_TABS 的两个 tab） */}
          <Route path="maintenance/db" element={<DbMaintenancePage />} />
          <Route path="maintenance/r2" element={<R2MaintenancePage />} />
          <Route path="modlogs" element={<ModlogPage />} />
          <Route path="extensions" element={<ExtensionPage />} />
          <Route path="extensions/:id" element={<ExtensionEditPage />} />
          {/* 支付管理三页（本项目新增，§15.4） */}
          <Route path="vip" element={<VipPlanPage />} />
          <Route path="orders" element={<OrderAdminPage />} />
          <Route path="cards" element={<CardAdminPage />} />
          {/* v8 金币卡管理（10/20/50/100 面额批量生成/作废/删除） */}
          <Route path="gold-cards" element={<GoldCardAdminPage />} />
          {/* v16 抽奖轮盘（配置/奖品/记录，独立侧栏菜单） */}
          <Route path="lottery" element={<LotteryAdminPage />} />
          {/* 积分管理三档（本项目新增）：设置 / 用户积分 / 流水，同页按子路径切换 */}
          <Route path="points/*" element={<PointsPage />} />
          {/* 徽章管理（0042）：定义 CRUD；用户派发在用户编辑页 */}
          <Route path="badges" element={<BadgeAdminPage />} />
          {/* 付费收入：独立入口（同一份 IncomeCard，站长不必先点进「积分设置」再找标签） */}
          <Route path="income" element={<PayIncomePage />} />
          <Route path="notices/*" element={<NoticeAdminPage />} />
          {/* 内容审核八档：待审/未过审 主题·回帖·用户 + 回收站 + 设置 */}
          <Route path="check/*" element={<CheckPage />} />
          {/* 违禁词过滤：开关 + 字数上下限 + 词表（命中即拒绝发布）+ 试跑 */}
          <Route path="sensitive" element={<SensitivePage />} />
          {/* 加V认证四档：待审核 / 已通过 / 手动加V / 收费设置 */}
          <Route path="v/*" element={<AdminVPage />} />
          {/* 版本更新（系统分组最后一项）：路径用 update，勿再用 about（前台「关于」语义） */}
          <Route path="update" element={<VersionUpdatePage />} />
          <Route path="*" element={<ComingSoon label={t('admin_page_not_found')} />} />
        </Route>
      </Routes>
    </Suspense>
  );
}

/**
 * 设备访问闸门：后台「基础设置」可分别关闭手机/平板/电视端访问（device_*_on）。
 * 只拦前台；/admin 走独立分支不套本闸门，保证站长随时能回后台改回开关。
 * setting 未加载完（loaded=false）不拦截，避免误伤首屏。
 */
function DeviceGate({ children }: { children: ReactNode }) {
  const loaded = useAuth((s) => s.loaded);
  const setting = useAuth((s) => s.setting);
  const t = useT();
  const device = useMemo(() => detectDevice(), []);
  const allowed =
    device === 'desktop' ||
    (device === 'phone' && (setting?.devicePhoneOn ?? true)) ||
    (device === 'tablet' && (setting?.deviceTabletOn ?? true)) ||
    (device === 'tv' && (setting?.deviceTvOn ?? true));
  if (!loaded || allowed) return <>{children}</>;
  return (
    <div className="theme-zh flex min-h-dvh items-center justify-center bg-background px-4 text-foreground">
      <div className="zh-card w-full max-w-[420px] px-6 py-10 text-center">
        <Icon name="warning_circle" className="mx-auto size-10 text-zh-grey" />
        <p className="mt-3 text-lg font-bold">{t('device_disabled_title')}</p>
        <p className="mt-2 text-sm leading-6 text-muted-foreground">{t('device_disabled_desc')}</p>
      </div>
    </div>
  );
}

export function App() {
  const { pathname } = useLocation();
  /* 浏览器标签页图标：后台「基础设置」上传的 favicon（全局 setting 下发，前后台路由共用本组件）。
     index.html 里不预置 link，上传前保持无图标现状，上传后动态注入/更新。 */
  const settingFavicon = useAuth((s) => s.setting?.favicon_url);
  /* 鉴权版本号：登录/登出/切号/会话失效时由 store 的 load() 递增。
   作 Suspense 的 key = 路由内容整块重挂，等价一次「不用重载资源的 F5」：新页面重新发查询、
   游客锁卡随身份消失。登录后还要手动刷新才看到帖子内容的问题就靠这个断掉。 */
  const authEpoch = useAuth((s) => s.authEpoch);
  /* bootstrap 未回来时用本地品牌快照兜底：否则每次刷新标签页图标先回到无图标/默认态 */
  const faviconUrl = settingFavicon || getBrandSnapshot()?.faviconUrl;
  useEffect(() => {
    if (!faviconUrl) return;
    let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (!link) {
      link = document.createElement('link');
      link.rel = 'icon';
      document.head.appendChild(link);
    }
    link.href = String(faviconUrl);
  }, [faviconUrl]);

  if (pathname === '/admin' || pathname.startsWith('/admin/')) return <AdminRoutes />;

  return (
    <DeviceGate>
      <ThemeLayout>
        {/* Suspense 内层化：页面 chunk 首次加载时顶栏/页脚保持在场，仅内容区显示回落，避免整页闪烁。
            key=authEpoch：身份一变（登录/登出/切号）就重挂路由内容，页面自己重新取数，不用用户按 F5 */}
        <Suspense key={authEpoch} fallback={<PageLoading />}>
          <Routes>
            {/* 前台每个路由交给主题的整页实现（基底主题 light 提供全部页面，见 themes/light/index.tsx） */}
            <Route path="/" element={<ThemeRoute name="home" />} />
            <Route path="/page/:n" element={<ThemeRoute name="home" />} />
            <Route path="/forum/:fid" element={<GuestGate variant="forum"><ThemeRoute name="forum" /></GuestGate>} />
            <Route path="/thread/:tid" element={<GuestGate variant="thread"><ThemeRoute name="thread" /></GuestGate>} />
            <Route path="/thread/:tid/p/:page" element={<GuestGate variant="thread"><ThemeRoute name="thread" /></GuestGate>} />
            {/* 购买记录（thread-sPay） */}
            <Route path="/thread/:tid/paylist" element={<ThemeRoute name="paylist" />} />
            <Route path="/thread/:tid/paylist/p/:page" element={<ThemeRoute name="paylist" />} />
            <Route path="/user/:uid" element={<ThemeRoute name="user" />} />
            <Route path="/login" element={<ThemeRoute name="login" />} />
            <Route path="/register" element={<ThemeRoute name="register" />} />
            <Route path="/resetpw" element={<ThemeRoute name="resetpw" />} />
            <Route path="/reset-password" element={<ThemeRoute name="resetpw" />} />
            <Route path="/me" element={<ThemeRoute name="me" />} />
            <Route path="/new" element={<ThemeRoute name="compose" />} />
            <Route path="/forum/:fid/new" element={<ThemeRoute name="compose" />} />
            <Route path="/search" element={<GuestGate variant="search"><ThemeRoute name="search" /></GuestGate>} />
            {/* 发现页（聚合页）+ 抽奖独立专页（v19）+ 排行榜页 */}
            <Route path="/discovery" element={<ThemeRoute name="discovery" />} />
            <Route path="/lottery" element={<ThemeRoute name="lottery" />} />
            <Route path="/rank" element={<ThemeRoute name="rank" />} />
            <Route path="/mod/:fid" element={<ThemeRoute name="mod" />} />
            {/* VIP 收银台（§15）：套餐页公开可浏览；订单页需登录（收银台/卡密/轮询） */}
            <Route path="/vip" element={<ThemeRoute name="vip" />} />
            {/* v8 兑换中心：金币卡 / VIP 卡聚合兑换 + 金币购买 VIP（人民币套餐仍在 /vip） */}
            <Route path="/redeem" element={<ThemeRoute name="redeem" />} />
            <Route path="/order/:no" element={<ThemeRoute name="order" />} />
            {/* 404 页：未匹配路由 → 专门 404 页 */}
            <Route path="*" element={<ThemeRoute name="notfound" />} />
          </Routes>
        </Suspense>
        {/* 断网/慢网提示条：贴顶固定，不参与布局（见 components/NetStatus） */}
        <NetStatus />
      </ThemeLayout>
    </DeviceGate>
  );
}
