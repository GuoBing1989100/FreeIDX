import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { Code, PageSize, type FavoriterItem, type FrontKey, type HotPostsData, type PostItem, type ThreadDetail, type ThreadDetailMe } from '@freeidx/shared';
import { LoadFailed } from '../../../components/LoadFailed';
import { acceptBounty, cancelBounty, ApiError, apiGet, checkAudit, createReply, deletePost, fetchPostReplies, fetchQuickReplyMessage, fetchThreadContent, fetchThreadMe, fmtDate, getThreadPaylist, modThreads, payThread, recycleThread, rewardThread, tipThread, toggleFavorite, toggleLike, togglePostLike, updatePost } from '../../../lib/api';
import { apiErrorMessage } from '../../../lib/errors';
import { copyText } from '../../../lib/clipboard';
import { clearComposeDraft, editScope, readComposeDraft, writeComposeDraft, type ComposeDraft } from '../../../lib/compose-draft';
import { idParam, posInt } from '../../../lib/params';
import { AttachRows } from '../../../components/AttachRows';
import { Avatar } from '../../../components/Avatar';
import type { ComposerChange, ComposerSubmit, QuotedSummary } from '../../../components/Composer';
import { LazyComposer, preloadComposer } from '../../../components/ComposerAsync';
import { Icon } from '../../../components/icons';
import { InsertCode, useInsertCodes } from '../../../components/InsertCode';
import { Pagination } from '../../../components/Pagination';
import { PmButton } from '../../../components/PmButton';
import { PostBody } from '../../../components/PostBody';
import { renderHideHtml } from '../../../lib/restricted-html';
import { PostCard } from '../../../components/PostCard';
import { RelatedThreads } from '../../../components/RelatedThreads';
import { ThreadSkeleton } from '../../../components/ThreadSkeleton';
import { ThreadToc } from '../../../components/ThreadToc';
import { VBadge } from '../../../components/VBadge';
import { UserBadge, AuthorBadgePanel, MedalPill } from '../../../components/Badge';
import { ThreadRewards } from '../../../components/ThreadRewards';
import { NotFoundPage } from './NotFoundPage';
import { Alert, Breadcrumb, Button, Card, Modal, Pill, TagBadge, TitleBadge, cx, inputCls } from '../../../components/ui';
import { GroupTag, isVipGroup, vipNameClass } from '../../../components/GroupTag';
import { useReadUnread } from '../../../hooks/useReadUnread';
import { useAuth } from '../../../store/auth';
import { useAuthModal } from '../../../store/authModal';
import { useT, useGroupName, useForumName, useLocalizedSetting } from '../../../lib/i18n';
import { useLight } from '../../../store/theme';
import type { UserProfile } from './UserPage';

type TranslateFn = (key: FrontKey, params?: Record<string, string | number>) => string;

function snippetOf(html: string): string {
  const text = html.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim();
  return text.length > 60 ? `${text.slice(0, 60)}…` : text;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** 购物车图标内联 HTML（付费块用；几何同 components/icons.tsx 的 cart） */
const payIcon = (color: string) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="mr-1 inline size-4" style="color:${color}" aria-hidden="true"><title>ttPay</title><path d="m2.05 2.05h2l2.66 12.42a2 2 0 0 0 2 1.58h9.78a2 2 0 0 0 1.95-1.57l1.65-7.43H5.12"/><path d="M9 21a1 1 0 1 1-2 0 1 1 0 0 1 2 0z"/><path d="M20 21a1 1 0 1 1-2 0 1 1 0 0 1 2 0z"/></svg>`;

/**
 * 付费段渲染（alert 语义色）：
 *  content_buy>0 → [ttPay]…[/ttPay] 逐段替换：已购/作者 → 绿 alert（「付费内容查看」+ 查看购买记录链接 + 段内容）；
 *  未购 → 首段黄 alert（价格 + 「支付」按钮 data-pay-btn），其余段置空；
 *  content_buy=0 → 仅去掉标记显示原文。
 */
function renderPayHtml(html: string, o: { contentBuy: number; type: number; purchased: boolean; tid: number; sitename: string; t: TranslateFn }): string {
  if (o.contentBuy <= 0) return html.replace(/\[\/?ttPay\]/gi, '');
  const unit = o.type === 1 ? o.t('credits_experience') : o.type === 2 ? o.t('credits_gold') : o.t('credits_rmb');
  const price = o.type === 3 ? o.contentBuy / 100 : o.contentBuy;
  /** 未购提示块：价格 + 「支付」按钮（事件委托在 PostBody 上，走 data-pay-btn） */
  const payBlock = () =>
    `<div class="alert alert-warning my-4 rounded-[5px] bg-[rgba(230,162,60,0.14)] px-4 py-2.5 text-sm leading-6 text-[#a4681a]" role="alert">${payIcon('gold')}${esc(o.sitename)} - ${o.t('pay')}<hr class="my-2 border-[rgba(230,162,60,0.25)]"/>${o.t('paid_content_hint_prefix')}<span class="font-bold">${price}${unit}</span>${o.t('paid_content_hint_suffix')}<button type="button" data-pay-btn class="float-right rounded-[4px] bg-[#e6a23c] px-3 py-1.5 text-white transition-colors hover:bg-[#d4941f]">${o.t('pay')}</button><div style="clear:both;"></div></div>`;
  let seen = false;
  const out = html.replace(/\[ttPay\]([\s\S]*?)\[\/ttPay\]/gi, (_all, inner: string) => {
    if (o.purchased) {
      return `<div class="alert alert-success my-4 rounded-[5px] bg-[rgba(103,194,58,0.12)] px-4 py-2.5 text-sm leading-6 text-[#4d8b23]" role="alert">${payIcon('green')}${esc(o.sitename)} - ${o.t('paid_content_view')}<div class="float-right"><a href="/thread/${o.tid}/paylist" data-paylist>${o.t('view_buy_record')}</a></div><hr class="my-2 border-[rgba(103,194,58,0.25)]"/>${inner}</div>`;
    }
    if (seen) return '';
    seen = true;
    return payBlock();
  });
  /* 收费帖正文没有 [ttPay] 段（只卖附件/整帖收费）：正文照常显示，但必须补一个购买入口，
     否则附件被服务端 gate 拒绝、页面无按钮，买家永远解锁不了。 */
  if (!seen && !o.purchased) return `${out}${payBlock()}`;
  return out;
}

/** 购买记录金额文案：人民币分转元，其余按原值 + 币种单位 */
function paylistAmount(t: TranslateFn, d: { contentBuy: number; contentBuyType: number }): string {
  const unit = d.contentBuyType === 1 ? t('credits_experience') : d.contentBuyType === 2 ? t('credits_gold') : t('credits_rmb');
  return `${d.contentBuyType === 3 ? d.contentBuy / 100 : d.contentBuy} ${unit}`;
}

/** VIP 半价成交价（与后端口径一致：四舍五入取整、保底 1） */
const vipHalf = (price: number) => Math.max(1, Math.round(price / 2));

/** 购买时间格式 YYYY-MM-DD HH:mm:ss */
function fmtPayTime(ts: number): string {
  if (!ts) return '';
  const dt = new Date(ts * 1000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${dt.getFullYear()}-${p(dt.getMonth() + 1)}-${p(dt.getDate())} ${p(dt.getHours())}:${p(dt.getMinutes())}:${p(dt.getSeconds())}`;
}

/** 主贴作者行操作（编辑/删除 + 版务）：灰字小按钮，hover 主色/危险色 */
const actCls =
  'inline-flex h-7 items-center gap-1 rounded-full px-2 text-xs text-lt-grey transition-colors hover:text-brand disabled:opacity-50';
const delCls =
  'inline-flex h-7 items-center gap-1 rounded-full px-2 text-xs text-lt-grey transition-colors hover:text-destructive disabled:opacity-50';
/** 审核提示条内按钮（次要描边：#868e96 描边，hover 反色填充） */
const alertBtn =
  'inline-flex h-8 items-center rounded-[4px] border border-[#868e96] px-3 text-xs text-[#868e96] transition-colors hover:bg-[#868e96] hover:text-white disabled:opacity-50';
/** 左侧悬浮工具栏圆钮：白底圆形，hover/激活主色，48px */
const barBtn =
  'flex size-12 cursor-pointer select-none items-center justify-center rounded-full border border-zh-line bg-card text-lt-grey transition-colors hover:text-brand disabled:cursor-not-allowed disabled:opacity-50';
/** 版务小圆钮（保持原尺寸，仅管理员可见） */
const barBtnSm =
  'flex size-10 cursor-pointer select-none items-center justify-center rounded-full border border-zh-line bg-card text-lt-grey transition-colors hover:text-brand disabled:cursor-not-allowed disabled:opacity-50';
/** 左侧悬浮工具栏计数徽标（圆钮下方，胶囊形灰蓝底白字）
 * 纯展示：不可选中、不接收鼠标事件——否则点击数字会出现文本插入光标 / 选中数字 */
const barBadge =
  'pointer-events-none inline-flex min-w-[20px] cursor-default select-none items-center justify-center rounded-full bg-[#8a94a6] px-1.5 py-0.5 text-[12px] leading-none font-semibold text-white tabular-nums';

/** 标题样式（h4 级：text-base font-medium；关闭话题置灰） */
function getTitleCls(th: { digest: number; closed: number }): string {
  if (th.closed > 0) return 'text-lg font-medium leading-snug text-zh-grey';
  return 'text-lg font-medium leading-snug text-foreground';
}

/** 附件区（首帖）：列表组外壳 + 共用附件行（AttachRows：免费图片预览，其余走下载端点强校验）
 *  locked=true（收费帖未购）时不渲染下载行，直接给购买入口——服务端 gate 会拒下载，暴露按钮只会误导。 */
function Attaches({ post, locked, onPay }: { post: PostItem; locked?: boolean; onPay?: () => void }) {
  const t = useT();
  if (!post.attaches?.length && !(post.lockedAttachCount ?? 0) && !locked) return null;
  return (
    <div className="mt-5 overflow-hidden rounded-[5px] border border-zh-line bg-lt-soft">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zh-line px-4 py-2.5">
        <div className="flex items-center gap-2">
          <Icon name="attachment" className="size-4 text-lt-grey" />
          <h4 className="text-sm font-medium">{t('attach_list')}</h4>
        </div>
        <span className="text-xs text-lt-grey">{t('attach_count', { count: post.attaches?.length ?? 0 })}</span>
      </div>
      <div className="p-2">
        {locked ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[4px] bg-[rgba(230,162,60,0.14)] px-3 py-2 text-sm text-[#a4681a]">
            <span>{t('attach_buy_required')}</span>
            <button
              type="button"
              className="rounded-[4px] bg-[#e6a23c] px-3 py-1.5 text-white transition-colors hover:bg-[#d4941f]"
              onClick={onPay}
            >
              {t('pay')}
            </button>
          </div>
        ) : (
          <AttachRows attaches={post.attaches ?? []} lockedCount={post.lockedAttachCount ?? 0} />
        )}
      </div>
    </div>
  );
}

/**
 * 上一篇/下一篇双卡（light 扩展 preNextThread 开启时渲染）：
 * 同版块 tid 邻接（服务端下发 prev/next），两卡各 49% 宽；无邻帖显示「无更多文章」。
 */
function PrevNextCards({ prev, next }: { prev: { tid: number; subject: string } | null; next: { tid: number; subject: string } | null }) {
  const t = useT();
  const items = [
    { key: 'prev' as const, item: prev },
    { key: 'next' as const, item: next },
  ];
  return (
    <div className="mb-4 flex flex-wrap justify-between gap-3">
      {items.map(({ key, item }) => {
        const isNext = key === 'next';
        const head = (
          <div className={cx('mb-2 text-xs text-lt-grey', isNext && 'text-right')}>
            {isNext ? (
              <>
                {t('next_thread')}
                <Icon name="arrow_right" className="ml-3 inline size-3.5 align-[-2px]" />
              </>
            ) : (
              <>
                <Icon name="arrow_left" className="mr-3 inline size-3.5 align-[-2px]" />
                {t('prev_thread')}
              </>
            )}
          </div>
        );
        return (
          <div key={key} className="zh-card min-w-0 flex-1 basis-[47%] p-4">
            {item ? (
              <Link to={`/thread/${item.tid}`} className="group block">
                {head}
                <div className="truncate text-sm text-foreground transition-colors group-hover:text-brand">{item.subject}</div>
              </Link>
            ) : (
              <>
                {head}
                <div className="text-sm text-lt-grey">{t('no_more_threads')}</div>
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}

/**
 * 主题详情：
 * 面包屑（右侧浏览/回复/点赞/收藏）+ 左悬浮工具栏（回复/点赞/收藏/版务，仅 lg+）
 * + 主贴卡（card-thread：卡头标题 + 作者行，卡体正文/标签/附件，卡脚插件区）
 * + 快捷回复卡（#comment_input，楼层列表之前）+ 楼层卡（card-postlist，可折叠）
 * + 分页 + 右栏作者卡（80px 背景图 + 上移头像 + 三列统计）
 * + 移动端贴内悬浮条（thread-nav，仅 <lg）。
 * 写侧（回帖/编辑/删除/版务）乐观更新 + 失败回滚保留；楼内搜索保留；API 调用与查询逻辑不变。
 */
export function ThreadPage() {
  const t = useT();
  const gn = useGroupName();
  /* 版块名多语言（0027）：面包屑/版务弹窗的版块下拉按当前界面语言取词 */
  const fname = useForumName();
  const light = useLight();
  const params = useParams();
  const navigate = useNavigate();
  const openAuth = useAuthModal((s) => s.openAuth);
  const qc = useQueryClient();
  // 非法 tid 归 0（后端 NOT_FOUND → 页面 404），不得回落 1 而展示另一篇帖子
  const tid = idParam(params.tid) ?? 0;
  const page = posInt(params.page);
  const [quoted, setQuoted] = useState<QuotedSummary | null>(null);
  const composerRef = useRef<HTMLDivElement>(null);
  /* 插入代码扩展注入位原始 HTML（全站共享缓存） */
  const insertCodes = useInsertCodes();
  const [advanced, setAdvanced] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [quick, setQuick] = useState('');
  const [quickErr, setQuickErr] = useState('');
  /* 快捷回复的表情面板开关 + 输入框引用（要在光标处插入，不能只会追加到末尾） */
  const [emojiOpen, setEmojiOpen] = useState(false);
  const quickTaRef = useRef<HTMLTextAreaElement>(null);
  /* 分享结果轻提示（复制成功/失败），2 秒自清 */
  const [shareTip, setShareTip] = useState('');
  const { markRead } = useReadUnread();
  const me = useAuth((s) => s.me);
  const refreshMe = useAuth((s) => s.refresh);
  /* 测试标签 / 金币奖励为硬身份（管理员 gid=1、超级版主 gid=2），独立于版块 allowmod 权限 */
  const isStaff = Boolean(me && (me.gid === 1 || me.gid === 2));
  /* 快速回复下拉（[默认语, ...# 分隔备选语]，首项 value=0 选中不动作）。
   * 仅在登录态拉取（性能项）：回复框本身只对登录用户渲染，游客下载这份配置纯属浪费一个请求。 */
  const quickReplyMsg = useQuery({
    queryKey: ['quick-reply-message'],
    queryFn: fetchQuickReplyMessage,
    staleTime: 5 * 60_000,
    enabled: Boolean(me),
  });
  const [quickSel, setQuickSel] = useState(0);
  const [opEditing, setOpEditing] = useState(false);
  const [opSubject, setOpSubject] = useState('');
  const [opErr, setOpErr] = useState('');
  const refresh = useAuth((s) => s.refresh);
  const forumlist = useAuth((s) => s.forumlist);
  const grouplist = useAuth((s) => s.grouplist);
  /* 站点名称/介绍按当前界面语言取词（浏览器标题、分享文案等） */
  const setting = useLocalizedSetting();
  /* 编辑器 chunk 空闲预热（C3）：把 400KB 下载移出首帧关键路径，又不让「高级回复」点击等下载。
     仅登录用户需要（游客没有回复框，预热纯属浪费流量）；me 由 bootstrap 异步到达，故依赖它。
     空闲回调不可用时退化为 2.5s 定时（仍晚于首屏），失败由 lazy 真正渲染时重试。 */
  const canCompose = Boolean(me);
  useEffect(() => {
    if (!canCompose) return;
    if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback(() => preloadComposer());
      return () => window.cancelIdleCallback(id);
    }
    const id = window.setTimeout(preloadComposer, 2500);
    return () => window.clearTimeout(id);
  }, [canCompose]);
  /* 版务操作（mod_top/mod_digest/mod_close/mod_move 的 dialog 等价实现） */
  const [modDlg, setModDlg] = useState<'top' | 'digest' | 'move' | null>(null);
  const [modVal, setModVal] = useState(0);
  const [modBusy, setModBusy] = useState(false);
  const [modErr, setModErr] = useState('');
  /* 测试标签三态弹窗（0 无 / 1 已测可用 / 2 测试不可用）：仅 isStaff 可操作 */
  const [testDlg, setTestDlg] = useState(false);
  const [testBusy, setTestBusy] = useState(false);
  const [testErr, setTestErr] = useState('');
  /* 金币奖励弹窗：给主题作者发金币（金额 + 备注） */
  const [rewardDlg, setRewardDlg] = useState(false);
  const [rewardAmount, setRewardAmount] = useState('');
  const [rewardNote, setRewardNote] = useState('');
  const [rewardBusy, setRewardBusy] = useState(false);
  const [rewardErr, setRewardErr] = useState('');
  /* 普通用户金币打赏（v20） */
  const [tipDlg, setTipDlg] = useState(false);
  const [tipAmount, setTipAmount] = useState('');
  const [tipBusy, setTipBusy] = useState(false);
  const [tipErr, setTipErr] = useState('');
  /* 悬赏采纳/取消（v21）：bountyBusy 记录正在操作的楼层 pid 或 'cancel'，bountyErr 横幅内提示 */
  const [bountyBusy, setBountyBusy] = useState<number | 'cancel' | null>(null);
  const [bountyErr, setBountyErr] = useState('');
  /* 现场审核：主题提示条与回收站按钮共用 busy/错误位 */
  const [chkBusy, setChkBusy] = useState(false);
  const [chkErr, setChkErr] = useState('');
  /* 付费主题购买：确认弹层与提交态 */
  const [payOpen, setPayOpen] = useState(false);
  const [payBusy, setPayBusy] = useState(false);
  const [payErr, setPayErr] = useState('');
  /* 购买记录弹层：仅弹层打开时拉取买家清单，弹层内翻页 */
  const [paylistOpen, setPaylistOpen] = useState(false);
  const [paylistPage, setPaylistPage] = useState(1);
  const paylist = useQuery({
    queryKey: ['thread-paylist', tid, paylistPage],
    queryFn: () => getThreadPaylist(tid, paylistPage),
    enabled: paylistOpen,
    staleTime: 30_000,
  });
  /* 收藏用户弹层：仅弹层打开时拉取收藏者列表 */
  const [favUsersOpen, setFavUsersOpen] = useState(false);
  const favUsers = useQuery({
    queryKey: ['favoriters', tid],
    queryFn: () => apiGet<{ list: FavoriterItem[]; total: number }>(`/api/threads/${tid}/favoriters`),
    enabled: favUsersOpen,
    staleTime: 30_000,
  });
  /* 楼层「查看所有回复」弹层（show_all_reply）：按下入口楼层 pid 拉取其全部直接回复 */
  const [repliesPid, setRepliesPid] = useState<number | null>(null);
  const replies = useInfiniteQuery({
    queryKey: ['post-replies', repliesPid],
    queryFn: ({ pageParam }) => fetchPostReplies(repliesPid as number, pageParam),
    initialPageParam: 1,
    getNextPageParam: (last) => (last.page < last.totalPage ? last.page + 1 : undefined),
    enabled: repliesPid !== null,
    staleTime: 30_000,
  });
  const replyHead = replies.data?.pages[0]?.head;
  const replyItems = replies.data?.pages.flatMap((pg) => pg.list) ?? [];
  /* #155 拆分：公共详情 / 身份态 / 解锁正文三条 query 的键（常量上移，供各处写操作失效复用） */
  const meKey = ['thread-me', tid];
  const contentKey = ['thread-content', tid, page];
  /** 写操作后同时失效公共副本、身份态与解锁正文，使权限/购买/正文以服务端真值刷新 */
  const invalidateThread = () => {
    void qc.invalidateQueries({ queryKey: meKey });
    void qc.invalidateQueries({ queryKey: contentKey });
    void qc.invalidateQueries({ queryKey: ['thread', tid] });
  };
  /* 楼层点赞：toggle 后刷新主题详情与热门回复 */
  const postLike = useMutation({
    mutationFn: (p: PostItem) => togglePostLike(p.pid),
    onSuccess: () => {
      invalidateThread();
      void qc.invalidateQueries({ queryKey: ['hot-posts', tid] });
    },
  });
  /* 帖子内「热门回复」卡：见下方（依赖帖子详情，故定义在 q 之后） */
  /** 楼层点赞回调（登录态才渲染按钮；未登录不显示） */
  const onLikePost = light.postLike && me ? (p: PostItem) => postLike.mutate(p) : undefined;
  /* 首帖编辑的收费设置（allowsell 组才出现，初值取主题现值） */
  const canSell = me ? grouplist.find((g) => g.gid === me.gid)?.allowsell === 1 : false;
  /* 首帖编辑的标签（与发帖页同一套 light 标签定义，多选 ≤4） */
  const [opTags, setOpTags] = useState<string[]>([]);
  /* 编辑态草稿（本机暂存，键 edit:{pid}）：改动随时落 localStorage，误关页面后可恢复 */
  const [editChange, setEditChange] = useState<ComposerChange | null>(null);
  const [pendingEditDraft, setPendingEditDraft] = useState<ComposeDraft | null>(null);
  const [editDraftAt, setEditDraftAt] = useState(0);
  /** 恢复草稿时的正文初值（null = 用原帖内容） */
  const [editRestoredHtml, setEditRestoredHtml] = useState<string | null>(null);
  const [editRestoredMd, setEditRestoredMd] = useState<string | null>(null);
  const [opSellOn, setOpSellOn] = useState(false);
  const [opSellNum, setOpSellNum] = useState('');
  const [opSellType, setOpSellType] = useState(1);

  const doMod = async (action: 'top' | 'digest' | 'move' | 'close', value: number) => {
    setModErr('');
    setModBusy(true);
    try {
      await modThreads({ tids: [tid], action, value });
      setModDlg(null);
      invalidateThread();
      void qc.invalidateQueries({ queryKey: ['threads'] });
    } catch (e) {
      setModErr(e instanceof Error ? e.message : t('operation_failed'));
    } finally {
      setModBusy(false);
    }
  };

  /** 测试标签三态（action=test，value 0/1/2）：仅 isStaff，服务端硬身份再校验一次 */
  const doTest = async (value: number) => {
    setTestErr('');
    setTestBusy(true);
    try {
      await modThreads({ tids: [tid], action: 'test', value });
      setTestDlg(false);
      invalidateThread();
      void qc.invalidateQueries({ queryKey: ['threads'] });
    } catch (e) {
      setTestErr(e instanceof Error ? e.message : t('operation_failed'));
    } finally {
      setTestBusy(false);
    }
  };

  /** 金币奖励弹窗打开：重置金额/备注/错误 */
  const openReward = () => {
    setRewardErr('');
    setRewardAmount('');
    setRewardNote('');
    setRewardDlg(true);
  };

  /** 给主题作者发金币：前端先做正整数基础校验，范围上限由服务端强校验兜底 */
  const doReward = async () => {
    setRewardErr('');
    const amount = Number(rewardAmount);
    if (!Number.isInteger(amount) || amount <= 0) {
      setRewardErr(t('input_positive'));
      return;
    }
    setRewardBusy(true);
    try {
      await rewardThread({ tid, amount, note: rewardNote.trim() || undefined });
      setRewardDlg(false);
      await refreshMe();
      invalidateThread();
    } catch (e) {
      setRewardErr(e instanceof Error ? e.message : t('operation_failed'));
    } finally {
      setRewardBusy(false);
    }
  };

  /** 普通用户打赏：前端正整数 + 限额预校验，服务端事务强校验与 biz_key 幂等兜底 */
  const doTip = async () => {
    setTipErr('');
    const cfg = d?.tip;
    const amount = Number(tipAmount);
    if (!Number.isInteger(amount) || amount <= 0) {
      setTipErr(t('tip_amount_invalid'));
      return;
    }
    if (cfg && (amount < cfg.min || amount > cfg.max)) {
      setTipErr(t('tip_amount_range', { min: cfg.min, max: cfg.max }));
      return;
    }
    setTipBusy(true);
    try {
      const nonce = `tip-${tid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
      await tipThread(tid, amount, nonce);
      setTipDlg(false);
      setTipAmount('');
      await refreshMe();
      invalidateThread();
    } catch (e) {
      setTipErr(e instanceof Error ? e.message : t('operation_failed'));
    } finally {
      setTipBusy(false);
    }
  };

  const openTip = () => {
    setTipErr('');
    setTipAmount('');
    setTipDlg(true);
  };

  /** 悬赏采纳：楼主/版主确认后结算给答主，成功刷新详情与金币余额 */
  const doAcceptBounty = async (pid: number) => {
    const b = d?.bounty;
    if (!b || b.status !== 0) return;
    if (!window.confirm(t('bounty_accept_confirm', { amount: b.amount }))) return;
    setBountyErr('');
    setBountyBusy(pid);
    try {
      await acceptBounty(tid, pid);
      await refreshMe();
      invalidateThread();
    } catch (e) {
      setBountyErr(e instanceof Error ? e.message : t('operation_failed'));
    } finally {
      setBountyBusy(null);
    }
  };

  /** 取消悬赏：进行中全额退回楼主 */
  const doCancelBounty = async () => {
    const b = d?.bounty;
    if (!b || b.status !== 0) return;
    if (!window.confirm(t('bounty_cancel_confirm', { amount: b.amount }))) return;
    setBountyErr('');
    setBountyBusy('cancel');
    try {
      await cancelBounty(tid);
      await refreshMe();
      invalidateThread();
    } catch (e) {
      setBountyErr(e instanceof Error ? e.message : t('operation_failed'));
    } finally {
      setBountyBusy(null);
    }
  };

  /** 现场审核主题（统一 confirm；opt -2 真删后回版块页） */
  const doCheck = async (opt: number) => {
    if (!window.confirm(t('confirm_audit_thread'))) return;
    setChkErr('');
    setChkBusy(true);
    try {
      await checkAudit(0, tid, opt);
      void qc.invalidateQueries({ queryKey: ['threads'] });
      void refresh();
      if (opt === -2 && th) {
        navigate(`/forum/${th.fid}`);
        return;
      }
      invalidateThread();
    } catch (e) {
      setChkErr(e instanceof Error ? e.message : t('operation_failed'));
    } finally {
      setChkBusy(false);
    }
  };

  /** 回收站操作（set_thread_recycle：-1 恢复 / 1 彻底删除；删除后回版块页） */
  const doRecycle = async (opt: number) => {
    if (!window.confirm(opt === 1 ? t('confirm_delete_thread_q') : t('confirm_restore_thread_q'))) return;
    setChkErr('');
    setChkBusy(true);
    try {
      await recycleThread(tid, opt);
      void qc.invalidateQueries({ queryKey: ['threads'] });
      void refresh();
      if (opt === 1 && th) {
        navigate(`/forum/${th.fid}`);
        return;
      }
      invalidateThread();
    } catch (e) {
      setChkErr(e instanceof Error ? e.message : t('operation_failed'));
    } finally {
      setChkBusy(false);
    }
  };

  /** 回帖现场审核（PostCard 透传：act=1；删除后该楼层随刷新消失） */
  const auditPost = async (pid: number, opt: number) => {
    await checkAudit(1, pid, opt);
    invalidateThread();
    void qc.invalidateQueries({ queryKey: ['threads'] });
  };

  const queryKey = ['thread', tid, page];
  const q = useQuery({
    queryKey,
    queryFn: ({ signal }) => apiGet<ThreadDetail>(`/api/threads/${tid}?page=${page}`, { signal }),
    placeholderData: keepPreviousData,
  });

  /* #155 拆分：公共详情（游客口径）进边缘缓存；身份态（已赞/已藏/购买/回复可见/权限/楼层赞与可编辑集合）
     由 /me 实时返回（登录轨不缓存），前端合并到公共副本上。 */
  const meQ = useQuery({
    queryKey: meKey,
    queryFn: ({ signal }) => fetchThreadMe(tid, { signal }),
    placeholderData: keepPreviousData,
  });
  const meData = meQ.data;
  /* 仅在购买 / 回复可见解锁后二次拉本页完整正文（/content）；未解锁沿用公共副本的脱敏正文 */
  const unlocked = Boolean(meData && (meData.purchased || meData.hiddenVisible));
  const contentQ = useQuery({
    queryKey: contentKey,
    queryFn: ({ signal }) => fetchThreadContent(tid, page, { signal }),
    enabled: unlocked,
    placeholderData: keepPreviousData,
  });

  /* A4 点赞 / A5 收藏 toggle：乐观翻转 + 失败回滚，settled 后以服务端计数为准 */
  const [socialErr, setSocialErr] = useState('');
  const like = useMutation({
    mutationFn: () => toggleLike(tid),
    onMutate: async () => {
      setSocialErr('');
      await qc.cancelQueries({ queryKey: meKey });
      await qc.cancelQueries({ queryKey });
      const prevMe = qc.getQueryData<ThreadDetailMe>(meKey);
      const prevDetail = qc.getQueryData<ThreadDetail>(queryKey);
      if (prevMe) qc.setQueryData<ThreadDetailMe>(meKey, { ...prevMe, liked: !prevMe.liked });
      if (prevDetail) qc.setQueryData<ThreadDetail>(queryKey, { ...prevDetail, likes: prevDetail.likes + (prevMe?.liked ? -1 : 1) });
      return { prevMe, prevDetail };
    },
    onError: (e, _v, ctx) => {
      if (ctx?.prevMe) qc.setQueryData(meKey, ctx.prevMe);
      if (ctx?.prevDetail) qc.setQueryData(queryKey, ctx.prevDetail);
      setSocialErr(e instanceof Error ? e.message : t('operation_failed'));
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: meKey });
      invalidateThread();
      void qc.invalidateQueries({ queryKey: ['my-likes'] });
      void qc.invalidateQueries({ queryKey: ['favoriters', tid] });
      void qc.invalidateQueries({ queryKey: ['my-favorites'] });
    },
  });
  const favorite = useMutation({
    mutationFn: () => toggleFavorite(tid),
    onMutate: async () => {
      setSocialErr('');
      await qc.cancelQueries({ queryKey: meKey });
      await qc.cancelQueries({ queryKey });
      const prevMe = qc.getQueryData<ThreadDetailMe>(meKey);
      const prevDetail = qc.getQueryData<ThreadDetail>(queryKey);
      if (prevMe) qc.setQueryData<ThreadDetailMe>(meKey, { ...prevMe, favorited: !prevMe.favorited });
      if (prevDetail) qc.setQueryData<ThreadDetail>(queryKey, { ...prevDetail, favorites: prevDetail.favorites + (prevMe?.favorited ? -1 : 1) });
      return { prevMe, prevDetail };
    },
    onError: (e, _v, ctx) => {
      if (ctx?.prevMe) qc.setQueryData(meKey, ctx.prevMe);
      if (ctx?.prevDetail) qc.setQueryData(queryKey, ctx.prevDetail);
      setSocialErr(e instanceof Error ? e.message : t('operation_failed'));
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: meKey });
      invalidateThread();
      void qc.invalidateQueries({ queryKey: ['favoriters', tid] });
      void qc.invalidateQueries({ queryKey: ['my-favorites'] });
      void qc.invalidateQueries({ queryKey: ['my-likes'] });
    },
  });
  const onSocial = (m: typeof like | typeof favorite) => {
    if (!me) {
      openAuth('login');
      return;
    }
    m.mutate();
  };

  useEffect(() => {
    if (q.data) markRead(tid);
  }, [q.data, tid, markRead]);

  /* 合并公共副本 + /me 身份态 + /content 解锁正文：meData 未到时先沿用公共副本（游客口径），到达后覆盖个人态 */
  const d = useMemo<ThreadDetail | undefined>(() => {
    const base = q.data;
    if (!base || !meData) return base;
    const contentMap = new Map((contentQ.data?.list ?? []).map((x) => [x.pid, x]));
    const likedSet = new Set(meData.likedPids);
    const editSet = new Set(meData.canEditPids);
    const delSet = new Set(meData.canDeletePids);
    const list = base.posts.list.map((p) => {
      const c = contentMap.get(p.pid);
      return {
        ...p,
        liked: likedSet.has(p.pid),
        allowupdate: editSet.has(p.pid),
        allowdelete: delSet.has(p.pid),
        ...(c
          ? {
              messageFmt: c.messageFmt,
              ...(c.message !== undefined ? { message: c.message } : {}),
              // 解锁后以 /content 完整附件覆盖公共副本的剥离结果，回复可见件不再锁定
              attaches: c.attaches ?? p.attaches,
              lockedAttachCount: 0,
            }
          : {}),
      };
    });
    return {
      ...base,
      liked: meData.liked,
      favorited: meData.favorited,
      purchased: meData.purchased,
      hiddenVisible: meData.hiddenVisible,
      perms: meData.perms,
      bounty: base.bounty && meData.bounty
        ? { ...base.bounty, canAccept: meData.bounty.canAccept, canCancel: meData.bounty.canCancel }
        : base.bounty,
      posts: { ...base.posts, list },
    };
  }, [q.data, meData, contentQ.data]);
  const th = d?.thread;
  /* VIP 专属帖身份墙：公共副本标题可公开，/me 对非 VIP（游客/普通组）返回无权限/未登录，整屏拦截，不返正文与楼层 */
  const vipLocked = Boolean(
    q.data?.thread?.vipOnly &&
      meQ.isError &&
      meQ.error instanceof ApiError &&
      (meQ.error.code === Code.NO_PERMISSION || meQ.error.code === Code.NOT_LOGIN),
  );
  /* 标签页标题：主题加载后覆盖 Layout 基线为「主题标题 - 站点名」。
     setting 未到时不写（壳页 SSR 的标题比内置品牌 "FreeIDX" 正确），避免刷新闪一下品牌名 */
  useEffect(() => {
    if (th?.subject && setting?.sitename) document.title = `${th.subject} - ${setting.sitename}`;
  }, [th?.subject, setting?.sitename]);
  const perms = d?.perms;
  /* 精华有效期提示文案：跟随后台设置（缺省 30/15/7），避免弹窗写死天数与站点实际规则不一致 */
  const siteSetting = useAuth((st) => st.setting);
  const digestDays: [number, number, number] = [
    Number(siteSetting?.digestDays1 ?? 30),
    Number(siteSetting?.digestDays2 ?? 15),
    Number(siteSetting?.digestDays3 ?? 7),
  ];
  /* 帖子内「热门回复」卡：仅第 1 页、功能开启且**帖子详情已到位**时拉取（性能项）。
   * 原实现只要进页面就发，实测比 /api/threads/:tid 还早，白占首屏带宽与一个 D1 往返；
   * 该卡片本身在正文下方，晚一拍出现不影响首屏。 */
  const hotPosts = useQuery({
    queryKey: ['hot-posts', tid, light.hotLikePostLowCount, light.hotLikePostSize, light.hotLikeIsFirst],
    queryFn: () =>
      apiGet<HotPostsData>(
        `/api/threads/${tid}/hot-posts?limit=${light.hotLikePostSize}&threshold=${light.hotLikePostLowCount}&includeFirst=${light.hotLikeIsFirst ? 1 : 0}`,
      ),
    enabled: light.hotLikePost && page === 1 && Boolean(d),
    staleTime: 30_000,
  });
  const opUid = th?.uid ?? 0;
  /**
   * 作者卡是右栏 `hidden ... lg:block`（≥992px 才渲染）的粘性卡片，窄屏下**一个字段都用不到**。
   * 移动端是论坛主要流量，此前每个帖子页都白打一次 /api/users/:uid（1 个 RTT + 一次 D1 读，
   * 含 session/follow 计数 4 个查询）。这里按视口能力关掉，桌面端行为完全不变；
   * 窗口拉宽时 matchMedia 会变更 → 查询自动补发。
   */
  const author = useQuery({
    queryKey: ['user', opUid],
    queryFn: () => apiGet<UserProfile>(`/api/users/${opUid}`),
    enabled: Boolean(th),
  });
  const au = author.data;

  const mutateList = (fn: (list: PostItem[]) => PostItem[]) => {
    const prev = qc.getQueryData<ThreadDetail>(queryKey);
    if (prev) qc.setQueryData<ThreadDetail>(queryKey, { ...prev, posts: { ...prev.posts, list: fn(prev.posts.list) } });
    return prev;
  };

  const fid = th?.fid ?? 0;

  /* 回帖成功后的定位：新回帖落在列表末尾（第 1 页最后一条），不主动跳过去，
     用户发完只看到自己还在原地，会以为没发出去。等数据刷新回来、楼层 DOM 出现再滚。 */
  const [jumpPid, setJumpPid] = useState(0);
  useEffect(() => {
    if (!jumpPid) return;
    const el = document.getElementById(`pid-${jumpPid}`);
    if (!el) return; // 数据/分包还没到，等下一次 d 变化重试
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setJumpPid(0);
  }, [jumpPid, d]);

  /* 回帖金币到账轻提示：gain 由后端按实际发放结果生成，3 秒自动消失 */
  const [replyGain, setReplyGain] = useState('');
  useEffect(() => {
    if (!replyGain) return;
    const timer = setTimeout(() => setReplyGain(''), 3000);
    return () => clearTimeout(timer);
  }, [replyGain]);

  const reply = useMutation({
    mutationFn: (vars: ComposerSubmit & { quotepid: number }) =>
      createReply(tid, {
        // Markdown 模式把源码交给服务端（doctype=2 时由其转 HTML）；富文本仍是净化后的 HTML
        message: vars.doctype === 2 ? vars.markdown : vars.html,
        doctype: vars.doctype,
        quotepid: vars.quotepid > 0 ? vars.quotepid : undefined,
        attachAids: vars.attachAids,
        replyHideAids: vars.replyHideAids,
      }),
    onMutate: async (vars) => {
      await qc.cancelQueries({ queryKey });
      const prev = qc.getQueryData<ThreadDetail>(queryKey);
      if (prev && me) {
        const temp = {
          pid: -Date.now(),
          tid,
          uid: me.uid,
          username: me.username,
          avatar: me.avatar,
          isfirst: 0,
          doctype: (vars.doctype === 2 ? 2 : 0) as PostItem['doctype'],
          quotepid: vars.quotepid,
          message: vars.doctype === 2 ? vars.markdown : vars.html,
          // 乐观项不写未净化 HTML：服务端写时定稿 sanitize，直接用编辑器原文注入 DOM 会绕过净化。
          // 提交后 onSettled 以服务端真值刷新。
          messageFmt: '',
          images: 0,
          files: 0,
          createDate: Math.floor(Date.now() / 1000),
          /* 乐观回帖视为已过审（提交后以服务端刷新为准；未过审主题下本人可见自己内容） */
          ok: 1,
          allowupdate: false,
          allowdelete: false,
          likes: 0,
          liked: false,
          quoted: quoted ? { pid: quoted.pid, username: quoted.username, messageSnippet: quoted.snippet } : undefined,
        } satisfies PostItem;
        qc.setQueryData<ThreadDetail>(queryKey, { ...prev, posts: { ...prev.posts, list: [...prev.posts.list, temp] } });
      }
      return { prev };
    },
    onError: (_e, _v, ctx) => {
      if (ctx?.prev) qc.setQueryData(queryKey, ctx.prev); // 回滚乐观回帖；报错由提交方呈现
    },
    onSuccess: (data) => {
      setQuoted(null);
      // 回复奖励实际到账才提示（后端已判首次回复防重）
      if (data.gain) setReplyGain(data.gain);
      if (!light.threadReplyReload) setJumpPid(data.pid);
      // thread_reply_reload：整页刷新替代增量失效（失败回滚仍走 onError）
      if (light.threadReplyReload) window.location.reload();
    },
    onSettled: () => {
      if (light.threadReplyReload) return;
      invalidateThread();
      void qc.invalidateQueries({ queryKey: ['threads'] }); // 版块列表回复数/最后回复随回帖刷新
      void refresh();
    },
  });

  const edit = useMutation({
    mutationFn: (vars: { pid: number; change: ComposerChange & { subject?: string }; contentBuy?: number; contentBuyType?: number; tags?: string[] }) =>
      updatePost(vars.pid, {
        message: vars.change.doctype === 2 ? vars.change.markdown : vars.change.html,
        doctype: vars.change.doctype,
        attachAids: vars.change.attachAids,
        replyHideAids: vars.change.replyHideAids,
        // 首帖编辑可改标题（服务端仅 isfirst 生效）；楼层编辑不带该字段
        ...(vars.change.subject !== undefined ? { subject: vars.change.subject } : {}),
        // 首帖编辑携带收费设置（否/空数 → content_buy=0）
        ...(vars.contentBuy !== undefined ? { contentBuy: vars.contentBuy, contentBuyType: vars.contentBuyType } : {}),
        // 首帖编辑携带标签（空数组 = 清空；服务端仅 isfirst 生效）
        ...(vars.tags !== undefined ? { tags: vars.tags } : {}),
      }),
    onMutate: async (vars) => {
      await qc.cancelQueries({ queryKey });
      // 只更新纯文本 message；messageFmt 保留服务端已净化的旧值，避免乐观阶段把未净化 HTML 直接渲染
      const prev = mutateList((list) =>
        list.map((p) =>
          p.pid === vars.pid
            ? {
                ...p,
                message: vars.change.doctype === 2 ? vars.change.markdown : vars.change.html,
                doctype: (vars.change.doctype === 2 ? 2 : 0) as PostItem['doctype'],
              }
            : p,
        ),
      );
      return { prev };
    },
    onError: (e, _v, ctx) => {
      if (ctx?.prev) qc.setQueryData(queryKey, ctx.prev);
      throw e;
    },
    onSettled: (_d, _e, vars) => {
      invalidateThread();
      // 标题变更同步版块/首页列表里的主题标题
      if (vars.change.subject !== undefined) void qc.invalidateQueries({ queryKey: ['threads'] });
    },
  });

  const remove = useMutation({
    mutationFn: (post: PostItem) => deletePost(post.pid),
    onMutate: async (post) => {
      await qc.cancelQueries({ queryKey });
      const prev = mutateList((list) => list.filter((p) => p.pid !== post.pid));
      return { prev, first: post.isfirst > 0 };
    },
    onError: (e, _v, ctx) => {
      if (ctx?.prev) qc.setQueryData(queryKey, ctx.prev);
      throw e;
    },
    onSuccess: (_d, post) => {
      if (post.isfirst > 0 && fid) navigate(`/forum/${fid}`);
    },
    onSettled: () => {
      invalidateThread();
      void qc.invalidateQueries({ queryKey: ['threads'] }); // 删除回帖/主题同步刷新列表计数
      void refresh();
    },
  });

  const onReplyClick = (post: PostItem) => {
    if (!me) {
      openAuth('login');
      return;
    }
    setQuoted({ pid: post.pid, username: post.username, snippet: snippetOf(post.messageFmt) });
    if (advanced || opEditing) return;
    composerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  /** 楼层快捷 @（thread_quick_at）：把「@用户名 」追加进快捷回复框并聚焦（仅本地编辑，不要求登录） */
  const onQuickAt = (p: PostItem) => {
    setQuick((v) => `${v}${v && !v.endsWith(' ') ? ' ' : ''}@${p.username} `);
    composerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    requestAnimationFrame(() => document.getElementById('quick_reply_text')?.focus());
  };

  /** overrideText：快速回复下拉选中即发（赋值后立刻提交，不等 React 状态回写） */
  /** 在光标处插入表情（textarea 原生 setRangeText 会把光标吞到末尾，这里手动复位） */
  const insertEmoji = (ch: string) => {
    const ta = quickTaRef.current;
    if (!ta) {
      setQuick((v) => v + ch);
      return;
    }
    const start = ta.selectionStart ?? ta.value.length;
    const end = ta.selectionEnd ?? start;
    setQuick(ta.value.slice(0, start) + ch + ta.value.slice(end));
    requestAnimationFrame(() => {
      ta.focus();
      ta.setSelectionRange(start + ch.length, start + ch.length);
    });
  };

  /** 分享主题：移动端优先系统分享面板（微信/QQ 都在里面），桌面直接复制链接 */
  const shareThread = async () => {
    const url = `${window.location.origin}/thread/${tid}`;
    const nav = navigator as Navigator & { share?: (d: { title?: string; url?: string }) => Promise<void> };
    if (nav.share) {
      try {
        await nav.share({ title: th?.subject ?? '', url });
        return;
      } catch {
        /* 用户取消分享 → 静默，不再弹「已复制」打扰 */
        return;
      }
    }
    setShareTip((await copyText(url)) ? t('link_copied') : t('link_copy_failed'));
  };

  /* 分享提示 2 秒自动消失 */
  useEffect(() => {
    if (!shareTip) return;
    const timer = window.setTimeout(() => setShareTip(''), 2000);
    return () => window.clearTimeout(timer);
  }, [shareTip]);

  const submitQuick = async (overrideText?: string) => {
    setQuickErr('');
    const text = (overrideText ?? quick).trim();
    if (!text) {
      setQuickErr(t('please_input_message'));
      return;
    }
    const html = `<p>${text.split(/\n+/).map(esc).join('</p><p>')}</p>`;
    try {
      await reply.mutateAsync({
        html,
        markdown: '',
        doctype: 0,
        attachAids: [],
        replyHideAids: [],
        quotepid: quoted?.pid ?? 0,
      });
      setQuick('');
    } catch (e) {
      setQuickErr(e instanceof Error ? e.message : t('submit_failed'));
    } finally {
      setQuickErr('');
    }
  };

  /** 快速回复下拉：选中非默认项 → 文本填入回复框并立即提交；完毕后下拉复位 */
  const onQuickReplyPick = async (idx: number) => {
    setQuickSel(idx);
    if (idx <= 0) return;
    const text = quickReplyMsg.data?.options[idx] ?? '';
    if (!text) return;
    setQuick(text);
    await submitQuick(text);
    setQuickSel(0);
  };

  const removeOp = async () => {
    if (!op) return;
    if (!window.confirm(t('confirm_delete_op_post'))) return;
    setOpErr('');
    try {
      await remove.mutateAsync(op);
    } catch (e) {
      setOpErr(e instanceof Error ? e.message : t('delete_failed'));
    }
  };

  /** 编辑冲突检查：拉一次最新详情，若首帖正文在本次编辑期间被改过则提示（避免静默覆盖他人修改）。
      网络异常不阻断保存（宁可保存成功，也不因一次查询失败卡住用户）。 */
  const confirmIfChanged = async (): Promise<boolean> => {
    try {
      const fresh = await qc.fetchQuery({
        queryKey,
        queryFn: ({ signal }) => apiGet<ThreadDetail>(`/api/threads/${tid}?page=1`, { signal }),
        staleTime: 0,
      });
      const first = fresh.posts.list.find((p) => p.isfirst > 0);
      if (first && op && first.message !== op.message) {
        return window.confirm(t('edit_conflict_confirm'));
      }
    } catch {
      /* 忽略：不能因为比对失败就阻止用户保存 */
    }
    return true;
  };

  /** 进入首帖编辑：收费设置初值取主题现值 */
  const startOpEdit = () => {
    if (!th) return;
    setOpSubject(th.subject ?? '');
    setOpTags(
      String(th.tags ?? '')
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean),
    );
    setOpSellOn(th.contentBuy > 0);
    setOpSellNum(th.contentBuy > 0 ? String(th.contentBuy) : '');
    setOpSellType(th.contentBuyType > 0 ? th.contentBuyType : 1);
    setOpErr('');
    const firstMsg = op?.message ?? '';
    const firstDoctype = op?.doctype ?? 0;
    setEditChange({
      html: firstDoctype === 2 ? '' : firstMsg,
      markdown: firstDoctype === 2 ? firstMsg : '',
      doctype: firstDoctype,
      attachAids: [],
      replyHideAids: [],
    });
    setEditRestoredHtml(null);
    setEditRestoredMd(null);
    setEditDraftAt(0);
    // 该帖上次的编辑草稿：有就先问「恢复 / 丢弃」
    const d = me ? readComposeDraft(me.uid, editScope(th.tid)) : null;
    const hasBody = !!d && (d.subject.trim() || d.markdown.trim() || d.html.trim());
    setPendingEditDraft(hasBody ? d : null);
    setOpEditing(true);
  };

  /* 编辑草稿自动保存：标题/正文/标签任一变化 → 800ms 后写 localStorage（键 edit:{tid}）。
     与发帖页同策略：空内容且未决定恢复时不动存储，避免把待恢复的稿删掉。 */
  useEffect(() => {
    if (!opEditing || !me || !th || !editChange) return;
    const scope = editScope(th.tid);
    const plain = editChange.markdown.replace(/<[^>]*>/g, '').trim() || editChange.html.replace(/<[^>]*>/g, '').trim();
    const empty = !opSubject.trim() && !plain;
    const timer = window.setTimeout(() => {
      if (empty) {
        if (pendingEditDraft) return;
        clearComposeDraft(me.uid, scope);
        setEditDraftAt(0);
        return;
      }
      if (pendingEditDraft) setPendingEditDraft(null);
      setEditDraftAt(
        writeComposeDraft(me.uid, scope, {
          subject: opSubject,
          html: editChange.html,
          markdown: editChange.markdown,
          doctype: editChange.doctype,
          lang: '',
          tags: opTags,
          fid: th.fid,
          sellOn: false,
          sellNum: '',
          sellType: 1,
          attachAids: editChange.attachAids,
          replyHideAids: editChange.replyHideAids,
        }),
      );
    }, 800);
    return () => window.clearTimeout(timer);
  }, [opEditing, me, th, editChange, opSubject, opTags, pendingEditDraft]);

  /** 购买付费主题（确认后 POST thread-cPay；NOT_LOGIN 转登录、积分不足转积分面板） */
  const doPay = async () => {
    setPayErr('');
    setPayBusy(true);
    try {
      await payThread(tid);
      setPayOpen(false);
      invalidateThread();
      void qc.invalidateQueries({ queryKey: ['threads'] });
      void qc.invalidateQueries({ queryKey: ['thread-paylist', tid] });
      void refresh();
    } catch (e) {
      if (e instanceof ApiError && e.code === Code.NOT_LOGIN) {
        setPayOpen(false);
        if (window.confirm(`${e.message}\n\n${t('go_login_confirm')}`)) openAuth('login');
        return;
      }
      if (e instanceof ApiError && e.code === Code.FORM_INSUFFICIENT_CREDITS) {
        /* 余额不足：服务端已回传「当前余额 / 本贴价格 / 差额」并把获得的渠道写进文案，
           直接在购买弹层内讲清楚，不再关弹层弹二次 confirm（签到入口也不该强塞）。 */
        const extra = e.extra as { balance?: unknown };
        if (extra.balance !== undefined) {
          setPayErr(e.message);
          return;
        }
        setPayOpen(false);
        if (window.confirm(`${e.message}\n\n${t('go_credits_confirm')}`)) navigate('/me?s=credits');
        return;
      }
      setPayErr(apiErrorMessage(e, t('buy_failed')));
    } finally {
      setPayBusy(false);
    }
  };

  const href = (p: number) => (p === 1 ? `/thread/${tid}` : `/thread/${tid}/p/${p}`);
  /* 快捷回复的表情表：一串 unicode 表情，插进纯文本 textarea 后随手就能发。
   这里刻意不用站内 emoicon 图片（<img class="em_icon">）：快捷回复走的是纯文本 → 转义成 <p>，
   标签会被 esc 成可见字符。想要图文混排请点「高级回复」，那里是富文本编辑器。 */
const QUICK_EMOJIS = [
  '😀', '😄', '😁', '😆', '😅', '🤣', '😂', '😊', '😍', '🤩',
  '😎', '🤔', '😏', '😴', '😪', '😢', '😭', '😡', '🥺', '😱',
  '👍', '👎', '👏', '🙏', '💪', '🤝', '👌', '✌️', '🤞', '🫡',
  '❤️', '💔', '🔥', '✨', '🎉', '🌹', '☕', '🍺', '🎁', '💰',
  '✅', '❌', '⚠️', '❓', '❗', '💡', '📌', '🚀', '⌛', '🖥️',
];

/** 卡脚/悬浮条“回复”钮：滚到快捷回复框并聚焦 */
  const focusReply = (e?: MouseEvent) => {
    e?.preventDefault();
    if (!me) {
      openAuth('login');
      return;
    }
    composerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    composerRef.current?.querySelector('textarea')?.focus();
  };
  const op = d && page === 1 ? d.posts.list.find((p) => p.isfirst > 0) : undefined;
  /** 悬赏视图（v21）：非悬赏帖为 null */
  const bounty = d?.bounty ?? null;

  /** 从「我的草稿」点「继续写」带 ?edit=1 进来：首帖详情就绪后自动进入编辑态（草稿恢复提示照常弹出） */
  const autoEditRef = useRef(false);
  useEffect(() => {
    if (autoEditRef.current || opEditing || !th || !op?.allowupdate) return;
    if (new URLSearchParams(window.location.search).get('edit') !== '1') return;
    autoEditRef.current = true;
    startOpEdit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [th, op, opEditing]);

  // 下一楼层 = 回帖数（不含楼主） + 2
  const nextFloor = (th?.posts ?? 0) + 2;
  /* 标签样式定义表（light 扩展 idx_tag：名称 → badge 样式） */
  const tagDefs = new Map(light.tags.map((x) => [x.name, x.style]));

  /* 404 页：主题不存在或已删除（后端 NOT_FOUND）→ 整页 404 替代错误行；其余错误原样展示 */
  if (q.isError && q.error instanceof ApiError && q.error.code === Code.NOT_FOUND) return <NotFoundPage />;

  /* 首屏就失败（没有任何缓存正文）：整页人话失败卡 + 再试一次。
   * 此前这里会渲染一个没有正文的空壳（标题栏 + 返回按钮），用户以为是帖子坏了。 */
  if (!d && q.isError) {
    return <LoadFailed error={q.error} retrying={q.isFetching} onRetry={() => void q.refetch()} />;
  }

  /* 首屏数据未到位：整页骨架占位（切页/直链首次进入）。 */
  if (!d) return <ThreadSkeleton />;

  /* VIP 专属帖：整屏身份墙，不渲染正文/楼层/附件 */
  if (vipLocked) {
    return (
      <div className="mx-auto flex w-full max-w-md flex-col items-center gap-3 px-4 py-16 text-center">
        <Icon name="crown" className="size-12" style={{ color: '#d4af37' }} />
        <h1 className="text-lg font-semibold text-foreground">{t('vip_only_label')}</h1>
        <p className="text-sm leading-relaxed text-ink-soft">{t('vip_only_lock_hint')}</p>
        <Button onClick={() => navigate('/vip')}>{t('vip_open_now')}</Button>
      </div>
    );
  }

  return (
    <>
      {/* 回帖金币到账轻提示（fixed 顶部居中，3 秒消失） */}
      {replyGain && (
        <div className="fixed top-4 left-1/2 z-[1080] -translate-x-1/2" role="status" aria-live="polite">
          <div className="flex items-center gap-2 rounded-[8px] border border-zh-line bg-card px-4 py-2.5 text-sm text-foreground shadow-[0_8px_24px_rgba(0,0,0,0.12)]">
            <Pill jb="jb-gold">{t('credits_gold')}</Pill>
            <span className="font-medium">{replyGain}</span>
          </div>
        </div>
      )}
      {shareTip && (
        <div className="fixed bottom-24 left-1/2 z-[1080] -translate-x-1/2" role="status" aria-live="polite">
          <div className="rounded-[9999px] bg-[rgba(17,24,39,0.9)] px-4 py-2 text-xs font-medium text-white shadow-[0_8px_24px_rgba(0,0,0,0.18)]">
            {shareTip}
          </div>
        </div>
      )}
      <div className="flex flex-col gap-5 lg:flex-row">
        {/* ============ 左侧悬浮工具栏（thread_left_switch：仅 lg+）============ */}
        {th && d && light.threadLeftSwitch && (
          <div className="hidden w-14 shrink-0 lg:block">
            <div className="sticky top-[88px] z-10 flex select-none flex-col items-center gap-3">
              <div className="flex flex-col items-center gap-1.5">
                <button type="button" className={barBtn} title={t('reply_label')} aria-label={t('reply_label')} onClick={() => focusReply()}>
                  <Icon name="chat_bubbles" className="size-[25px]" />
                </button>
                <span className={barBadge}>{th.posts}</span>
              </div>
              <div className="flex flex-col items-center gap-1.5">
                <button
                  type="button"
                  className={cx(barBtn, d.liked && 'text-brand')}
                  title={d.liked ? t('unlike') : t('like')}
                  aria-label={d.liked ? t('unlike') : t('like')}
                  disabled={like.isPending}
                  onClick={() => onSocial(like)}
                >
                  <Icon name="thumbs_up" className="size-[25px]" />
                </button>
                <span className={barBadge}>{d.likes}</span>
              </div>
              <div className="flex flex-col items-center gap-1.5">
                <button
                  type="button"
                  className={cx(barBtn, d.favorited && 'text-brand')}
                  title={d.favorited ? t('unfavorite') : t('favorite')}
                  aria-label={d.favorited ? t('unfavorite') : t('favorite')}
                  disabled={favorite.isPending}
                  onClick={() => onSocial(favorite)}
                >
                  <Icon name="star" className="size-[25px]" />
                </button>
                <span className={barBadge}>{d.favorites}</span>
              </div>
              {/* 分享：原来整站没有分享入口，想把好帖发给别人只能自己复制地址栏 */}
              <div className="flex flex-col items-center gap-1.5">
                <button type="button" className={barBtn} title={t('share_thread')} aria-label={t('share_thread')} onClick={() => void shareThread()}>
                  <Icon name="share" className="size-[25px]" />
                </button>
              </div>
              {me && d?.tip?.enabled === 1 && Number(me.uid) !== Number(th.uid) && (
                <div className="flex flex-col items-center gap-1.5">
                  <button
                    type="button"
                    className="flex h-11 w-11 flex-col items-center justify-center gap-0.5 rounded-full border border-[#e8a317]/40 bg-gradient-to-b from-[#f5c451]/25 to-[#e8a317]/10 text-[#b8860b] shadow-sm transition hover:from-[#f5c451]/40 hover:to-[#e8a317]/20"
                    title={t('tip_title')}
                    aria-label={t('tip_title')}
                    onClick={openTip}
                  >
                    <Icon name="coins" className="size-[20px]" />
                    <span className="text-[10px] font-bold leading-none">{t('tip_button')}</span>
                  </button>
                </div>
              )}
              {perms?.allowmod && (
                <div className="flex flex-col items-center gap-2">
                  <button type="button" className={barBtnSm} title={th.top > 0 ? t('mod_untop') : t('mod_top')} aria-label={th.top > 0 ? t('mod_untop') : t('mod_top')} onClick={() => { setModVal(th.top); setModErr(''); setModDlg('top'); }}>
                    <Icon name="top" className="size-4" />
                  </button>
                  <button type="button" className={barBtnSm} title={th.digest > 0 ? t('unfeature') : t('mod_digest')} aria-label={th.digest > 0 ? t('unfeature') : t('mod_digest')} onClick={() => { setModVal(th.digest); setModErr(''); setModDlg('digest'); }}>
                    <Icon name="flame" className="size-4" />
                  </button>
                  <button type="button" className={barBtnSm} title={th.closed ? t('mod_reopen') : t('mod_close_reply')} aria-label={th.closed ? t('mod_reopen') : t('mod_close_reply')} disabled={modBusy} onClick={() => void doMod('close', th.closed ? 0 : 1)}>
                    <Icon name="lock" className="size-4" />
                  </button>
                  <button type="button" className={barBtnSm} title={t('mod_move_to')} aria-label={t('mod_move_to')} onClick={() => { setModVal(0); setModErr(''); setModDlg('move'); }}>
                    <Icon name="folder" className="size-4" />
                  </button>
                </div>
              )}
              {/* 测试标签 / 金币奖励：硬身份 isStaff（gid 1/2），独立于版块 allowmod */}
              {isStaff && (
                <div className="flex flex-col items-center gap-2">
                  <button type="button" className={barBtnSm} title={t('mod_test_title')} aria-label={t('mod_test_title')} onClick={() => { setTestErr(''); setTestDlg(true); }}>
                    <Icon name="shield" className="size-4" />
                  </button>
                  <button type="button" className={barBtnSm} title={t('mod_reward')} aria-label={t('mod_reward')} onClick={openReward}>
                    <Icon name="coins" className="size-4" />
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        {/* ============ 主列 ============ */}
        <div className="min-w-0 flex-[3]">
          {th && d && light.threadTopNav && (
            <Breadcrumb
              items={[
                { text: t('home'), to: '/' },
                { text: fname({ name: d.forum.name, nameI18n: d.forum.nameI18n }), to: `/forum/${th.fid}` },
                { text: th.subject, title: th.subject },
              ]}
              right={
                <>
                  <span className="flex items-center gap-1 tabular-nums">
                    <Icon name="eye" className="size-3.5" /> {th.views}
                  </span>
                  <a href="#pid-new" className="flex items-center gap-1 tabular-nums transition-colors hover:text-brand" onClick={focusReply}>
                    <Icon name="comment" className="size-3.5" /> {th.posts}
                  </a>
                  {/* A4 点赞 / A5 收藏（面包屑同位；未登录跳登录页） */}
                  <button
                    type="button"
                    title={d.liked ? t('unlike') : t('like')}
                    aria-label={d.liked ? t('unlike') : t('like')}
                    disabled={like.isPending}
                    className={cx('flex items-center gap-1 tabular-nums transition-colors disabled:opacity-60', d.liked ? 'text-brand' : 'hover:text-brand')}
                    onClick={() => onSocial(like)}
                  >
                    <Icon name="thumbs_up" className="size-3.5" /> {d.likes}
                  </button>
                  <button
                    type="button"
                    title={d.favorited ? t('unfavorite') : t('favorite')}
                    aria-label={d.favorited ? t('unfavorite') : t('favorite')}
                    disabled={favorite.isPending}
                    className={cx('flex items-center gap-1 tabular-nums transition-colors disabled:opacity-60', d.favorited ? 'text-brand' : 'hover:text-brand')}
                    onClick={() => onSocial(favorite)}
                  >
                    <Icon name="star" className="size-3.5" /> {d.favorites}
                  </button>
                  {/* ：点击弹出收藏者列表 */}
                  <button
                    type="button"
                    title={t('favoriters_show')}
                    aria-label={t('favoriters_show')}
                    className="flex items-center gap-1 transition-colors hover:text-brand"
                    onClick={() => setFavUsersOpen(true)}
                  >
                    <Icon name="users" className="size-3.5" />
                  </button>
                  {/* 移动端/窄屏没有左栏，分享入口放这里（系统分享面板或复制链接） */}
                  <button
                    type="button"
                    title={t('share_thread')}
                    aria-label={t('share_thread')}
                    className="flex items-center gap-1 transition-colors hover:text-brand"
                    onClick={() => void shareThread()}
                  >
                    <Icon name="share" className="size-3.5" />
                  </button>
                </>
              }
            />
          )}

          {socialErr && <p className="mb-2 text-xs text-destructive">{socialErr}</p>}

          {/* 已有正文、但这次刷新失败（含切页）：保留旧内容，只在顶部提示可再试一次 */}
          {q.isError && (
            <div className="mb-4 rounded-[4px] border border-zh-line bg-zh-row-hover">
              <LoadFailed compact error={q.error} retrying={q.isFetching} onRetry={() => void q.refetch()} />
            </div>
          )}

          {/* 主题审核提示（alert-secondary 三态；see_check 附现场按钮） */}
          {th && th.ok !== 1 && (
            <Alert tone="secondary" icon={th.ok === 0 ? 'coffee' : 'warning_circle'} className="mb-4">
              {th.ok === -2 ? (
                <>
                  {t('thread_deleted_in_recycle')}
                  {perms?.seeCheck && (
                    <>
                      <hr className="my-3 border-zh-line" />
                      <div className="flex flex-wrap gap-2">
                        <button className={alertBtn} disabled={chkBusy} onClick={() => void doRecycle(-1)}>
                          {t('restore')}
                        </button>
                        <button className={alertBtn} disabled={chkBusy} onClick={() => void doRecycle(1)}>
                          {t('purge_delete')}
                        </button>
                      </div>
                    </>
                  )}
                </>
              ) : (
                <>
                  {th.ok === -1 ? t('thread_audit_rejected') : t('thread_audit_pending')}
                  {perms?.seeCheck && (
                    <>
                      <hr className="my-3 border-zh-line" />
                      <div className="flex flex-wrap gap-2">
                        <button className={alertBtn} disabled={chkBusy} onClick={() => void doCheck(1)}>
                          {t('audit_pass')}
                        </button>
                        <button className={alertBtn} disabled={chkBusy} onClick={() => void doCheck(-1)}>
                          {t('audit_reject')}
                        </button>
                        <button className={alertBtn} disabled={chkBusy} onClick={() => void doCheck(-2)}>
                          {t('delete')}
                        </button>
                      </div>
                    </>
                  )}
                </>
              )}
              {chkErr && <p className="mt-2 text-xs text-destructive">{chkErr}</p>}
            </Alert>
          )}

          {/* ============ 主贴卡（.card.card-thread）============ */}
          {th && (
            <Card
              className="card-thread"
              bodyClass="p-5"
              header={
                <div className="w-full">
                  <h1 className={cx('break-all', getTitleCls(th))}>
                    {/* 标题购物车图标（content_buy>0 时，已购绿/未购金） */}
                    {th.contentBuy > 0 && (
                      <Icon
                        name="cart"
                        className="mr-1 inline size-5 align-[-2px]"
                        style={{ color: d?.purchased ? 'green' : 'gold' }}
                        title={t('paid_thread')}
                      />
                    )}
                    {th.subject}
                  </h1>
                  {/* 测试标签（绿/红）与回复奖励金币徽章：仅在存在对应标记时渲染，零残留 */}
                  {(Number(th.testStatus) > 0 || Number(th.replyGold) > 0) && (
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      {Number(th.testStatus) === 1 && (
                        <Pill jb="jb-green" title={t('test_badge_ok')}>{t('test_badge_ok')}</Pill>
                      )}
                      {Number(th.testStatus) === 2 && (
                        <Pill jb="jb-red" title={t('test_badge_bad')}>{t('test_badge_bad')}</Pill>
                      )}
                      {Number(th.replyGold) > 0 && (
                        <Pill jb="jb-gold" title={t('reply_gold_badge', { n: Number(th.replyGold) })}>
                          {t('reply_gold_badge', { n: Number(th.replyGold) })}
                        </Pill>
                      )}
                    </div>
                  )}
                  <div className="mt-2 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-lt-grey">
                    <Link to={`/user/${th.uid}`} aria-label={th.username} className="shrink-0">
                      {/* 加V认证徽章（主贴作者头像右下角 V 标，title=头衔） */}
                      <span className="relative inline-block">
                        <Avatar uid={th.uid} avatar={th.avatar} username={th.username} size={1} gid={th.gid} />
                        <VBadge v={th.uv} size={1} />
                      </span>
                    </Link>
                    <Link className="text-sm font-medium text-foreground transition-colors hover:text-brand" to={`/user/${th.uid}`}>
                      <span className={vipNameClass(th.gid)}>{th.username}</span>
                    </Link>
                    <GroupTag gid={th.gid} />
                    <UserBadge badge={th.badge} size="xs" />
                    {au?.topMedal && <MedalPill medal={au.topMedal} size="xs" />}
                    <span>·</span>
                    <span>
                      <span className="hidden sm:inline">{t('posted_at')}</span>
                      {fmtDate(op?.createDate ?? th.createDate)}
                    </span>
                    <span className="flex items-center gap-1" title={t('views_label')}>
                      <Icon name="eye" className="size-3.5" /> {th.views}
                    </span>
                    <span className="flex items-center gap-1" title={t('reply_label')}>
                      <Icon name="comment" className="size-3.5" /> {th.posts}
                    </span>
                    <span className="ml-auto flex items-center gap-1">
                      {/* 楼层「查看所有回复」（show_all_reply）：楼主楼层同样有入口，覆盖全部楼层 */}
                      {light.showAllReply && op && (
                        <button className={actCls} title={t('show_all_replies')} onClick={() => setRepliesPid(op.pid)}>
                          <Icon name="comment" className="size-3.5" /> {t('show_all_replies')}
                        </button>
                      )}
                      {op?.allowupdate && (
                        <button className={actCls} disabled={edit.isPending} onClick={startOpEdit}>
                          <Icon name="edit" className="size-3.5" /> {t('edit')}
                        </button>
                      )}
                      {op?.allowdelete && (
                        <button className={delCls} disabled={remove.isPending} onClick={() => void removeOp()}>
                          <Icon name="trash" className="size-3.5" /> {t('delete')}
                        </button>
                      )}
                      {/* 版务工具在 lg+ 走左侧悬浮栏，移动端在本行兜底露出 */}
                      {perms?.allowmod && (
                        <span className="flex items-center gap-1 lg:hidden">
                          <button className={actCls} onClick={() => { setModVal(th.top); setModErr(''); setModDlg('top'); }}>
                            {th.top > 0 ? t('mod_untop') : t('mod_top')}
                          </button>
                          <button className={actCls} onClick={() => { setModVal(th.digest); setModErr(''); setModDlg('digest'); }}>
                            {th.digest > 0 ? t('unfeature') : t('mod_digest')}
                          </button>
                          <button className={actCls} disabled={modBusy} onClick={() => void doMod('close', th.closed ? 0 : 1)}>
                            {th.closed ? t('mod_reopen') : t('mod_close_reply')}
                          </button>
                          <button className={actCls} onClick={() => { setModVal(0); setModErr(''); setModDlg('move'); }}>
                            {t('mod_move_to')}
                          </button>
                        </span>
                      )}
                      {/* 测试标签 / 金币奖励移动端兜底（硬身份 isStaff，lg+ 走左侧悬浮栏） */}
                      {isStaff && (
                        <span className="flex items-center gap-1 lg:hidden">
                          <button className={actCls} onClick={() => { setTestErr(''); setTestDlg(true); }}>
                            {t('mod_test_title')}
                          </button>
                          <button className={actCls} onClick={openReward}>
                            {t('mod_reward')}
                          </button>
                        </span>
                      )}
                    </span>
                  </div>
                </div>
              }
              footer={
                <footer className="flex flex-wrap items-center justify-center gap-3 border-t border-zh-line bg-lt-soft px-5 py-3">
                  <button
                    type="button"
                    className={cx('inline-flex h-8 items-center gap-1.5 rounded-[4px] px-3 text-sm transition-colors', d?.liked ? 'text-brand' : 'text-lt-grey hover:text-brand')}
                    disabled={like.isPending}
                    onClick={() => onSocial(like)}
                  >
                    <Icon name="thumbs_up" className="size-4" /> {d?.liked ? t('unlike') : t('like')}
                  </button>
                  <button
                    type="button"
                    className={cx('inline-flex h-8 items-center gap-1.5 rounded-[4px] px-3 text-sm transition-colors', d?.favorited ? 'text-brand' : 'text-lt-grey hover:text-brand')}
                    disabled={favorite.isPending}
                    onClick={() => onSocial(favorite)}
                  >
                    <Icon name="star" className="size-4" /> {d?.favorited ? t('unfavorite') : t('favorite')}
                  </button>
                  <button
                    type="button"
                    className="inline-flex h-8 items-center gap-1.5 rounded-[4px] px-3 text-sm text-lt-grey transition-colors hover:text-brand"
                    onClick={() => focusReply()}
                  >
                    <Icon name="chat_bubbles" className="size-4" /> {t('reply')}
                  </button>
                </footer>
              }
            >
              {op ? (
                opEditing ? (
                  <div>
                    {/* 发现上次未提交的编辑草稿：恢复 / 丢弃由用户决定 */}
                    {pendingEditDraft && (
                      <div className="mb-2 flex flex-wrap items-center gap-2 rounded-[4px] border border-[#e6c483] bg-[rgba(230,180,80,0.1)] px-3 py-2 text-sm dark:border-[#8a6a25] dark:bg-[rgba(240,198,116,0.1)]">
                        <Icon name="clock" className="size-4 text-[#a97516] dark:text-[#f0c674]" />
                        <span className="text-ink-soft">{t('draft_found')}</span>
                        <span className="text-xs text-lt-grey">{fmtDate(pendingEditDraft.savedAt / 1000)}</span>
                        <span className="ml-auto flex items-center gap-2">
                          <Button
                            type="button"
                            size="sm"
                            onClick={() => {
                              setOpSubject(pendingEditDraft.subject);
                              setOpTags(pendingEditDraft.tags);
                              setEditRestoredHtml(pendingEditDraft.html);
                              setEditRestoredMd(pendingEditDraft.markdown);
                              setEditChange({
                                html: pendingEditDraft.html,
                                markdown: pendingEditDraft.markdown,
                                doctype: pendingEditDraft.doctype,
                                attachAids: pendingEditDraft.attachAids ?? [],
                                replyHideAids: pendingEditDraft.replyHideAids ?? [],
                              });
                              setPendingEditDraft(null);
                            }}
                          >
                            {t('draft_restore')}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            onClick={() => {
                              if (me && th) clearComposeDraft(me.uid, editScope(th.tid));
                              setPendingEditDraft(null);
                              setEditDraftAt(0);
                            }}
                          >
                            {t('draft_discard')}
                          </Button>
                        </span>
                      </div>
                    )}
                    {/* 首帖编辑可改标题（与发帖页口径一致：128 上限、非空校验） */}
                    <input
                      className={cx(inputCls, 'mb-2 w-full')}
                      placeholder={t('subject')}
                      maxLength={128}
                      value={opSubject}
                      onChange={(e) => setOpSubject(e.target.value)}
                    />
                    <LazyComposer
                      initialHtml={editRestoredHtml ?? (op.doctype === 2 ? '' : (op.message ?? ''))}
                      initialMarkdown={editRestoredMd ?? (op.doctype === 2 ? (op.message ?? '') : '')}
                      initialDoctype={op.doctype}
                      onChange={(c) => setEditChange(c)}
                      initialAttach={op.attaches?.map((a) => ({ aid: a.aid, name: a.orgfilename, isImage: a.isimage > 0 }))}
                      submitLabel={t('save')}
                      busy={edit.isPending}
                      allowSell={canSell && opSellOn}
                      onSubmit={async (c) => {
                        const subject = opSubject.trim();
                        if (!subject) throw new Error(t('please_input_subject'));
                        if (!(await confirmIfChanged())) return undefined;
                        return edit
                          .mutateAsync({
                            pid: op.pid,
                            change: { html: c.html, markdown: c.markdown, doctype: c.doctype, attachAids: c.attachAids, replyHideAids: c.replyHideAids, subject },
                            // 收费设置（非 allowsell 组不带此二参，服务端忽略）
                            ...(canSell ? { contentBuy: opSellOn ? Number(opSellNum || 0) : 0, contentBuyType: opSellType } : {}),
                            tags: opTags,
                          })
                          .then(() => {
                            if (me && op) clearComposeDraft(me.uid, editScope(op.tid ?? th?.tid ?? 0));
                            setPendingEditDraft(null);
                            setEditDraftAt(0);
                            setOpEditing(false);
                          });
                      }}
                      onCancel={() => setOpEditing(false)}
                    />
                    {editDraftAt > 0 && <p className="mt-1 text-xs text-lt-grey">{t('draft_autosaved')}</p>}
                    {/* 标签选择（与发帖页同一套定义：多选 ≤4，提交即整体覆盖；编辑统一在首帖上） */}
                    {light.tags.length > 0 && (
                      <div className="mt-3 border-t border-zh-line pt-3">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <span className="text-sm font-medium text-card-header-ink">{t('tag_label')}</span>
                          <span className="text-xs text-lt-grey">{t('tags_max_hint', { count: 4 })}</span>
                        </div>
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {light.tags.map((tg) => {
                            const on = opTags.includes(tg.name);
                            if (on) {
                              return (
                                <button key={tg.name} type="button" className="cursor-pointer" onClick={() => setOpTags((prev) => prev.filter((x) => x !== tg.name))}>
                                  <TagBadge name={tg.name} style={tg.style} />
                                </button>
                              );
                            }
                            return (
                              <button
                                key={tg.name}
                                type="button"
                                className="inline-flex shrink-0 cursor-pointer items-center rounded-full border border-zh-line bg-lt-soft px-2.5 py-[3px] text-xs leading-none text-ink-soft transition-colors hover:bg-zh-row-hover"
                                onClick={() => setOpTags((prev) => (prev.includes(tg.name) || prev.length >= 4 ? prev : [...prev, tg.name]))}
                              >
                                {tg.name}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {/* 收费设置（首帖 + allowsell 组；「购买 :」+ 是/否，选「是」现数字与币种） */}
                    {canSell && (
                      <div className="mt-3 flex flex-wrap items-center gap-3 text-sm">
                        <span className="text-ink-soft">{t('buy_label')}</span>
                        <label className="flex cursor-pointer items-center gap-1">
                          <input type="radio" name="op-sell" checked={!opSellOn} onChange={() => setOpSellOn(false)} />
                          {t('no')}
                        </label>
                        <label className="flex cursor-pointer items-center gap-1">
                          <input type="radio" name="op-sell" checked={opSellOn} onChange={() => setOpSellOn(true)} />
                          {t('yes')}
                        </label>
                        {opSellOn && (
                          <>
                            <input
                              className="h-[33px] w-[5.5rem] rounded-[4px] border border-[#ced4da] bg-card px-2 text-sm text-foreground outline-none transition-colors placeholder:text-zh-grey focus:border-[#a0cfff] focus:ring-3 focus:ring-[rgba(64,158,255,0.25)]"
                              maxLength={10}
                              placeholder="0"
                              inputMode="numeric"
                              value={opSellNum}
                              onChange={(e) => {
                                let v = e.target.value.replace(/\D/g, '').slice(0, 10);
                                if (Number(v) > 9999999) v = '9999999';
                                setOpSellNum(v);
                              }}
                            />
                            <select
                              className="h-[33px] rounded-[4px] border border-[#ced4da] bg-card px-1.5 text-sm text-foreground outline-none transition-colors focus:border-[#a0cfff] focus:ring-3 focus:ring-[rgba(64,158,255,0.25)]"
                              value={opSellType}
                              onChange={(e) => setOpSellType(Number(e.target.value))}
                            >
                              <option value={1}>{t('credits_experience')}</option>
                              <option value={2}>{t('credits_gold')}</option>
                              <option value={3}>{t('credits_rmb')}</option>
                            </select>
                          </>
                        )}
                      </div>
                    )}
                    {opErr && <p className="mt-2 text-xs text-destructive">{opErr}</p>}
                  </div>
                ) : (
                  <>
                    {bounty && (
                      <div
                        className={`mb-3 rounded-lg border p-3.5 text-sm shadow-sm ${
                          bounty.status === 1
                            ? 'border-amber-300 bg-gradient-to-r from-amber-50 to-yellow-50'
                            : bounty.status === 0
                              ? 'border-amber-300 bg-gradient-to-r from-amber-50 via-yellow-50 to-orange-50'
                              : 'border-zh-line bg-zh-notice'
                        }`}
                      >
                        {bounty.status === 0 && (
                          <>
                            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                              <span className="inline-flex items-center gap-1.5 text-base font-bold text-amber-600">
                                <Icon name="star" className="size-5" />
                                {t('bounty_active', { amount: bounty.amount })}
                              </span>
                              <span className="text-xs text-lt-grey">
                                {bounty.expireDate > 0
                                  ? t('bounty_deadline', { date: fmtDate(bounty.expireDate) })
                                  : t('bounty_no_expire')}
                                {bounty.expired ? ` · ${t('bounty_expired')}` : ''}
                              </span>
                              {bounty.canCancel && (
                                <button
                                  type="button"
                                  className="ml-auto inline-flex h-8 items-center rounded-[4px] border border-amber-400 px-3 text-xs font-semibold text-amber-700 transition-colors hover:bg-amber-400 hover:text-white disabled:opacity-50"
                                  disabled={bountyBusy !== null}
                                  onClick={() => void doCancelBounty()}
                                >
                                  {bountyBusy === 'cancel' ? t('bounty_cancelling') : t('bounty_cancel')}
                                </button>
                              )}
                            </div>
                            {bountyErr && <p className="mt-2 text-xs text-destructive">{bountyErr}</p>}
                          </>
                        )}
                        {bounty.status === 1 && (
                          <div className="flex flex-wrap items-center gap-2 font-semibold text-amber-700">
                            <Icon name="star" className="size-5" />
                            {t('bounty_accepted', { name: bounty.acceptedUsername || '—', amount: bounty.amount })}
                          </div>
                        )}
                        {(bounty.status === 2 || bounty.status === 3) && (
                          <div className="flex items-center gap-2 text-lt-grey">
                            <Icon name="star" className="size-4" />
                            {t('bounty_refunded', { amount: bounty.amount })}
                          </div>
                        )}
                      </div>
                    )}
                    <ThreadRewards rewards={d?.rewards} />
                    <PostBody
                      id="thread-first-post"
                      className="post-body break-words text-sm leading-[1.7]"
                      onClick={(e) => {
                        // 付费块内交互由事件委托处理（renderPayHtml 产出纯 HTML）：支付按钮开确认弹层、购买记录走 SPA 路由
                        const target = e.target as HTMLElement;
                        if (target.closest('[data-pay-btn]')) {
                          e.preventDefault();
                          setPayErr('');
                          setPayOpen(true);
                          return;
                        }
                        if (target.closest('a[data-paylist]')) {
                          e.preventDefault();
                          setPaylistPage(1);
                          setPaylistOpen(true);
                          return;
                        }
                        /* 回复可见锁定块的「去回复」按钮：滚到回帖框并聚焦 */
                        if (target.closest('[data-focus-reply]')) {
                          e.preventDefault();
                          focusReply();
                        }
                      }}
                      html={renderHideHtml(
                        renderPayHtml(op.messageFmt, {
                          contentBuy: th.contentBuy,
                          type: th.contentBuyType,
                          purchased: d.purchased,
                          tid,
                          sitename: setting?.sitename || 'FreeIDX',
                          t,
                        }),
                        { visible: d?.hiddenVisible ?? true, title: t('hide_locked_title'), btn: t('hide_locked_btn') },
                      )}
                    />
                    {/* 标签行（idx_tag：样式取自 light 扩展定义表，可跳标签筛选） */}
                    {th.tags && (
                      <div className="mt-3 flex flex-wrap items-center gap-1.5">
                        <Icon name="tag" className="size-3.5 text-lt-grey" />
                        {th.tags
                          .split(',')
                          .filter(Boolean)
                          .map((n) => (
                            <TagBadge key={n} name={n} style={tagDefs.get(n) ?? 'primary'} to={`/forum/${th.fid}?tag=${encodeURIComponent(n)}`} />
                          ))}
                      </div>
                    )}
                    <Attaches
                      post={op}
                      locked={Number(th.contentBuy ?? 0) > 0 && !(d?.purchased ?? true)}
                      onPay={() => setPayOpen(true)}
                    />
                  </>
                )
              ) : (
                <p className="text-sm">
                  <Link className="text-zh-deep-link transition-colors hover:text-brand" to={`/thread/${tid}`}>
                    {t('view_thread_message')}
                  </Link>
                </p>
              )}
            </Card>
          )}

          {/* 插入代码 thread_message_after_htm：主贴内容卡之后，每页一次 */}
          <InsertCode html={insertCodes.thread_message_after_htm} />

          {/* 相关帖子（related 插件：主贴下方、评论区上方；仅第 1 页，停用/无内容时零残留） */}
          {page === 1 && <RelatedThreads tid={tid} />}

          {/* ============ 快捷回复卡（#comment_input，位于楼层列表之前）============ */}
          {d && th && (
            <div id="comment_input">
              <Card header={t('quick_reply_label')} bodyClass="p-5">
                {/* 快捷回复上方公告（light.commentAnnouncement） */}
                {light.commentAnnouncement && (
                  <Alert tone="primary" icon="megaphone" className="mb-3 whitespace-pre-line">
                    {light.commentAnnouncement}
                  </Alert>
                )}
                {perms?.allowpost && me ? (
                  <div id="pid-new" ref={composerRef} className="flex items-start gap-2.5">
                    <span className="hidden lg:block">
                      <Avatar uid={me.uid} avatar={me.avatar} username={me.username} size={3} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between text-xs">
                        <Link className="text-sm font-medium text-foreground transition-colors hover:text-brand" to="/me">
                          {me.username}
                        </Link>
                        <span className="tabular-nums text-lt-grey">
                          {nextFloor}
                          {t('floor')}
                        </span>
                      </div>
                      {quoted && !advanced && (
                        <blockquote className="relative my-2 border-l-[5px] border-brand bg-zh-quote p-3 pr-9 text-xs leading-5 text-ink-soft">
                          <button
                            className="absolute right-1.5 top-1.5 flex size-6 items-center justify-center text-zh-grey transition-colors hover:text-brand"
                            aria-label={t('cancel_quote_aria')}
                            onClick={() => setQuoted(null)}
                          >
                            <Icon name="close" className="size-3.5" />
                          </button>
                          {t('reply')} <span className="font-medium">#{quoted.pid}</span> {quoted.username}
                          {t('full_colon')}
                          {quoted.snippet}
                        </blockquote>
                      )}
                      {advanced ? (
                        <div className="mt-2">
                          <LazyComposer
                            quoted={quoted}
                            placeholder={t('content_placeholder')}
                            submitLabel={t('reply_btn')}
                            busy={reply.isPending}
                            onCancel={() => setAdvanced(false)}
                            onSubmit={(c) => reply.mutateAsync({ ...c, quotepid: quoted?.pid ?? 0 })}
                          />
                        </div>
                      ) : (
                        <div className="mt-2">
                          {/* 快速回复下拉（直出在回复框上方，选中即填入并提交） */}
                          {quickReplyMsg.data?.enabled && quickReplyMsg.data.options.length > 0 && (
                            <select
                              id="quick_reply_message"
                              aria-label={t('quick_reply_label')}
                              className="mb-2 h-10 w-full rounded-[4px] border border-[#ced4da] bg-card px-2 text-sm text-foreground outline-none transition-colors focus:border-[#a0cfff] focus:ring-3 focus:ring-[rgba(64,158,255,0.25)]"
                              value={quickSel}
                              onChange={(e) => void onQuickReplyPick(Number(e.target.value))}
                            >
                              <option value={0}>{quickReplyMsg.data.options[0] || t('quick_reply_label')}</option>
                              {quickReplyMsg.data.options.slice(1).map((opt, i) => (
                                <option key={`${i + 1}-${opt}`} value={i + 1}>
                                  {opt}
                                </option>
                              ))}
                            </select>
                          )}
                          {/* 表情：快捷回复是纯文本框，原来连一个表情都插不进去 */}
                          <div className="mb-1.5 flex items-center gap-1">
                            <button
                              type="button"
                              title={t('emoji_label')}
                              aria-label={t('emoji_label')}
                              aria-expanded={emojiOpen}
                              onClick={() => setEmojiOpen((o) => !o)}
                              className={cx(
                                'inline-flex h-7 items-center gap-1 rounded-[4px] px-2 text-xs transition-colors',
                                emojiOpen ? 'bg-[rgba(64,158,255,0.12)] text-brand' : 'text-zh-grey hover:text-brand',
                              )}
                            >
                              <Icon name="smile" className="size-4" />
                              {t('emoji_label')}
                            </button>
                          </div>
                          {emojiOpen && (
                            <div className="mb-2 grid grid-cols-10 gap-1 rounded-[5px] border border-zh-line bg-lt-aid p-2">
                              {QUICK_EMOJIS.map((e) => (
                                <button
                                  key={e}
                                  type="button"
                                  aria-label={e}
                                  className="flex h-7 items-center justify-center rounded-[4px] text-lg leading-none transition-colors hover:bg-card"
                                  onClick={() => insertEmoji(e)}
                                >
                                  {e}
                                </button>
                              ))}
                            </div>
                          )}
                          {/* 快捷回复输入（min-h 5rem 圆角 4px，聚焦蓝环） */}
                          <textarea
                            ref={quickTaRef}
                            id="quick_reply_text"
                            className="min-h-[5rem] w-full resize-none rounded-[4px] border border-[#ced4da] bg-card px-3 py-2 text-sm leading-6 text-foreground outline-none transition-[border-color,box-shadow] placeholder:text-zh-grey focus:border-[#a0cfff] focus:ring-3 focus:ring-[rgba(64,158,255,0.25)]"
                            placeholder={t('join_reply_placeholder')}
                            value={quick}
                            onChange={(e) => setQuick(e.target.value)}
                          />
                          {quickErr && <p className="mt-1 text-xs text-destructive">{quickErr}</p>}
                          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                            <button
                              type="button"
                              disabled={reply.isPending}
                              onClick={() => void submitQuick()}
                              className="inline-flex h-[38px] select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-[6px] bg-brand px-5 text-sm font-medium text-white transition-colors hover:bg-brand-hover disabled:pointer-events-none disabled:opacity-50"
                            >
                              {reply.isPending && <Icon name="refresh" className="size-3.5 animate-spin" />}
                              {reply.isPending ? t('submitting') : t('reply_btn')}
                            </button>
                            <button className="text-sm text-lt-grey transition-colors hover:text-brand" onClick={() => setAdvanced(true)}>
                              <Icon name="forward" className="mr-0.5 inline size-3.5" /> {t('advanced_reply')}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                ) : th.closed > 0 ? (
                  <textarea className={inputReadOnlyCls} value={t('thread_closed_notice')} readOnly />
                ) : (
                  <div className="text-xs">
                    {me ? (
                      <span className="text-lt-grey">{t('no_reply_permission')}</span>
                    ) : (
                      <button type="button" className="text-zh-deep-link transition-colors hover:text-brand" onClick={() => openAuth('login')}>
                        {t('login_to_reply')}
                      </button>
                    )}
                  </div>
                )}
              </Card>
            </div>
          )}

          {/* ============ 上一篇/下一篇（thread_postlist_before 位，light.preNextThread 开启时）============ */}
          {light.preNextThread && d && <PrevNextCards prev={d.prev ?? null} next={d.next ?? null} />}

          {/* ============ 热门回复（thread_postlist_before 位，仅第 1 页）============ */}
          {light.hotLikePost && page === 1 && hotPosts.data && hotPosts.data.list.length > 0 && (
            <Card
              bodyClass="p-0"
              header={
                <span className="flex items-center gap-2 text-sm font-medium">
                  <Icon name="flame" className="size-4" style={{ color: 'var(--danger)' }} />
                  {t('hot_replies')}
                </span>
              }
            >
              <ul className="m-0 list-none">
                {hotPosts.data.list.map((p) => (
                  <PostCard
                    key={`hot-${p.pid}`}
                    post={p}
                    floor={0}
                    hiddenVisible={d?.hiddenVisible ?? true}
                    onLike={onLikePost}
                    likeBusy={postLike.isPending}
                    onQuickAt={light.threadQuickAt && !advanced ? onQuickAt : undefined}
                  />
                ))}
              </ul>
            </Card>
          )}

          {/* ============ 楼层列表卡（.card.card-postlist#comments，可折叠）============ */}
          {d && th && (
            <Card
              className="card-postlist"
              bodyClass="p-0"
              ariaLabel={t('reply_count_header', { count: th.posts })}
              header={
                <button type="button" className="flex items-center gap-2" onClick={() => setCollapsed((c) => !c)} aria-expanded={!collapsed}>
                  <Icon name="comment" className="size-4 text-brand" />
                  <b>{t('reply_count_header', { count: th.posts })}</b>
                  <Icon name={collapsed ? 'chevron_down' : 'chevron_up'} className="size-4 text-lt-grey" />
                </button>
              }
            >
              {!collapsed && (
                <ul className="m-0 list-none">
                  {d.posts.list.map((p, i) =>
                    p === op ? null : (
                      <PostCard
                        key={p.pid}
                        post={p}
                        floor={(d.posts.page - 1) * PageSize.POST_PAGE + i + 1}
                        hiddenVisible={d?.hiddenVisible ?? true}
                        attachLocked={Number(th.contentBuy ?? 0) > 0 && !(d?.purchased ?? true)}
                        onPay={() => setPayOpen(true)}
                        canReply={perms?.allowpost}
                        seeCheck={perms?.seeCheck}
                        onReply={onReplyClick}
                        onUpdate={(pid, change) => edit.mutateAsync({ pid, change })}
                        onDelete={(post) => remove.mutateAsync(post)}
                        onAudit={auditPost}
                        onShowReplies={light.showAllReply ? (pid) => setRepliesPid(pid) : undefined}
                        onLike={onLikePost}
                        likeBusy={postLike.isPending}
                        onQuickAt={light.threadQuickAt && !advanced ? onQuickAt : undefined}
                        bounty={
                          bounty && bounty.status === 0 && bounty.canAccept
                            ? { canAccept: true, isAccepted: false, busy: bountyBusy === p.pid, onAccept: doAcceptBounty }
                            : bounty && bounty.status === 1 && bounty.acceptedPid === p.pid
                              ? { canAccept: false, isAccepted: true, busy: false, onAccept: doAcceptBounty }
                              : undefined
                        }
                      />
                    ),
                  )}
                  {d.posts.list.length === 0 && <li className="px-5 py-6 text-center text-sm text-lt-grey">{t('no_reply')}</li>}
                </ul>
              )}
            </Card>
          )}

          {d && <Pagination className="my-4" page={d.posts.page} totalPage={d.posts.totalPage} href={href} />}

          <div className="mx-auto lg:w-1/2">
            <Button variant="secondary" block onClick={() => navigate(-1)}>
              {t('back')}
            </Button>
          </div>
        </div>

        {/* ============ 右栏作者卡（仅 lg+）============ */}
        <aside className="hidden w-[285px] shrink-0 self-start lg:sticky lg:top-[83px] lg:z-10 lg:max-h-[calc(100dvh-83px)] lg:overflow-y-auto lg:pr-1">
          {th && (
            <>
              <section className="zh-card mb-4 overflow-hidden">
                {/* .index-siteInfo-bg：80px 背景图（bg-0.webp，cover/center） */}
                <div className="h-[80px] w-full bg-[url(/theme-light/bg-0.webp)] bg-cover bg-center" />
                <div className="relative -mt-[25px] px-4 pb-4 text-center">
                  <div className="flex flex-col items-center">
                    <Link to={`/user/${th.uid}`} aria-label={th.username}>
                      <Avatar uid={th.uid} avatar={th.avatar} username={th.username} dim="64px" gid={au?.gid} className="border-[3px] border-white bg-card" />
                    </Link>
                    <Link to={`/user/${th.uid}`} className="mt-2 max-w-full truncate text-sm font-bold text-foreground hover:text-brand">
                      <span className={vipNameClass(au?.gid)}>{th.username}</span>
                    </Link>
                    <div className="mt-1.5 flex flex-wrap items-center justify-center gap-1">
                      <span className="inline-flex rounded-[3px] bg-brand px-1.5 py-0.5 text-[12px] leading-none text-white">
                        {t('uid')}:{th.uid}
                      </span>
                      {au?.groupName && (
                        <GroupTag gid={au.gid} groupName={gn(au.gid, au.groupName)} className="rounded-[3px]" />
                      )}
                      <TitleBadge text={au?.title} />
                    </div>
                    {/* A6 在线态（bbs_session 15min 窗口，服务端下发） */}
                    {au?.online && (
                      <span className="mt-1.5 inline-flex items-center gap-1 text-[11px] text-[#00b96b]">
                        <span className="size-1.5 rounded-full bg-[#00b96b]" />
                        {t('online_now')}
                      </span>
                    )}
                  </div>
                  {/* 作者徽章/军职勋章/金币积分/经验进度（公开资料接口下发，桌面右栏；修复详情页作者卡不显示徽章） */}
                  {au && (
                    <AuthorBadgePanel
                      topBadge={au.topBadge}
                      badgeProgress={au.badgeProgress}
                      topMedal={au.topMedal}
                      medalProgress={au.medalProgress}
                      golds={au.golds}
                      credits={au.credits}
                    />
                  )}
                  <div className="mt-3 grid grid-cols-3 gap-2 border-t border-zh-line pt-3">
                    {(
                      [
                        [t('threads'), au?.threads ?? 0],
                        [t('posts'), au?.posts ?? 0],
                        [t('create_rank'), th.uid],
                      ] as const
                    ).map(([label, value]) => (
                      <div key={label} className="text-center">
                        <div className="text-xs text-lt-grey">{label}</div>
                        <b className="tabular-nums text-foreground">{value}</b>
                      </div>
                    ))}
                  </div>
                  {/* （作者卡统计下方） */}
                  <div className="mt-3">
                    <PmButton uid={th.uid} username={th.username} block />
                  </div>
                </div>
              </section>
              {/* 文章目录（toc 插件：右栏作者卡下方；停用/标题不足时零残留，仅第 1 页有首帖） */}
              <ThreadToc sourceId="thread-first-post" post={op} />
              {/* 插入代码 thread_user_after_htm：侧栏「关于盘主」卡之后 */}
              <InsertCode html={insertCodes.thread_user_after_htm} />
            </>
          )}
        </aside>
      </div>

      {/* ============ 移动端贴内悬浮条（.thread-nav，仅 <lg）============ */}
      {th && d && (
        <div className="fixed inset-x-0 bottom-[55px] z-[999] flex h-[45px] items-center gap-3 border-t border-zh-line bg-card px-3 lg:hidden">
          <button
            type="button"
            className="thread-nav-input min-w-0 flex-1 truncate text-left text-sm text-lt-grey"
            onClick={() => focusReply()}
          >
            {t('join_reply_placeholder')}
          </button>
          <button type="button" className={cx('shrink-0 transition-colors', 'text-lt-grey hover:text-brand')} aria-label={t('reply_label')} onClick={() => focusReply()}>
            <Icon name="reply" className="size-[22px]" />
          </button>
          <button
            type="button"
            className={cx('shrink-0 transition-colors disabled:opacity-60', d.favorited ? 'text-brand' : 'text-lt-grey hover:text-brand')}
            aria-label={d.favorited ? t('unfavorite') : t('favorite')}
            disabled={favorite.isPending}
            onClick={() => onSocial(favorite)}
          >
            <Icon name="star" className="size-[22px]" />
          </button>
          <button
            type="button"
            className={cx('shrink-0 transition-colors disabled:opacity-60', d.liked ? 'text-brand' : 'text-lt-grey hover:text-brand')}
            aria-label={d.liked ? t('unlike') : t('like')}
            disabled={like.isPending}
            onClick={() => onSocial(like)}
          >
            <Icon name="thumbs_up" className="size-[22px]" />
          </button>
        </div>
      )}

      {th && modDlg && (
        <Modal
          title={modDlg === 'top' ? t('top_manage') : modDlg === 'digest' ? t('digest_manage') : t('move_thread_dlg')}
          onClose={() => setModDlg(null)}
          footer={
            <div className="flex justify-end gap-2">
              <Button variant="secondary" size="sm" onClick={() => setModDlg(null)}>
                {t('cancel_label')}
              </Button>
              <Button
                size="sm"
                loading={modBusy}
                disabled={modDlg === 'move' && !modVal}
                onClick={() => void doMod(modDlg === 'move' ? 'move' : modDlg, modVal)}
              >
                {t('confirm')}
              </Button>
            </div>
          }
        >
          {modDlg === 'move' ? (
            <select
              className="h-[38px] w-full rounded-[4px] border border-[#ced4da] bg-card px-3 text-sm outline-none focus:border-[#a0cfff]"
              value={modVal}
              onChange={(e) => setModVal(Number(e.target.value))}
              aria-label={t('target_forum')}
            >
              <option value={0}>{t('select_target_forum_dots')}</option>
              {forumlist
                .filter((f) => f.fid !== th.fid)
                .map((f) => (
                  <option key={f.fid} value={f.fid}>
                    {fname(f)}
                  </option>
                ))}
            </select>
          ) : (
            /* 选项做成整块可点的卡片（而不是小圆点），版块置顶 / 全站置顶各带一句说明：
               原来「一级 / 二级」的叫法看不出区别，也容易被当成没有可选级别 */
            <div className="grid gap-2">
              {(modDlg === 'top'
                ? ([
                    [0, t('untop_label'), ''],
                    [1, t('top_level_1'), t('top_hint_forum')],
                    [2, t('top_level_2'), t('top_hint_forum_strong')],
                    [3, t('top_level_3'), t('top_hint_site')],
                  ] as const)
                : ([
                    [0, t('unfeature'), ''],
                    [1, t('digest_level_1'), t('digest_days_hint', { days: digestDays[0] })],
                    [2, t('digest_level_2'), t('digest_days_hint', { days: digestDays[1] })],
                    [3, t('digest_level_3'), t('digest_days_hint', { days: digestDays[2] })],
                  ] as const)
              ).map(([v, label, hint]) => {
                /* 全站置顶（top=3）仅管理组（ADMIN / SUPER_MOD）可设：服务端会静默忽略，
                   前端提前禁用并说明，避免版主点了没反应 */
                const needGlobal = modDlg === 'top' && v === 3;
                const noGlobal = needGlobal && me?.gid !== 1 && me?.gid !== 2;
                const on = modVal === v;
                return (
                  <button
                    key={v}
                    type="button"
                    disabled={noGlobal}
                    aria-pressed={on}
                    onClick={() => setModVal(v)}
                    className={cx(
                      'flex w-full items-start justify-between gap-2 rounded-[4px] border px-3 py-2 text-left transition-colors',
                      on ? 'border-brand bg-[rgba(41,151,247,0.08)]' : 'border-zh-line hover:bg-zh-row-hover',
                      noGlobal ? 'cursor-not-allowed opacity-50' : 'cursor-pointer',
                    )}
                  >
                    <span className="min-w-0">
                      <span className={cx('block text-sm', on ? 'font-medium text-brand' : 'text-foreground')}>{label}</span>
                      {(hint || noGlobal) && (
                        <span className="mt-0.5 block text-xs text-lt-grey">
                          {noGlobal ? t('top_global_admin_only') : hint}
                        </span>
                      )}
                    </span>
                    {on && <Icon name="check" className="mt-0.5 size-4 shrink-0 text-brand" />}
                  </button>
                );
              })}
            </div>
          )}
          {modErr && <p className="mt-3 text-xs text-destructive">{modErr}</p>}
        </Modal>
      )}

      {/* ============ 测试标签弹窗（三态，仅 isStaff）============ */}
      {th && testDlg && (
        <Modal title={t('mod_test_title')} onClose={() => setTestDlg(false)}>
          <div className="grid gap-2">
            {([
              [1, t('mod_test_ok'), 'jb-green'],
              [2, t('mod_test_bad'), 'jb-red'],
              [0, t('mod_test_clear'), ''],
            ] as const).map(([v, label, jb]) => {
              const on = Number(th.testStatus) === v;
              return (
                <button
                  key={v}
                  type="button"
                  aria-pressed={on}
                  disabled={testBusy}
                  onClick={() => void doTest(v)}
                  className={cx(
                    'flex w-full items-center justify-between gap-2 rounded-[4px] border px-3 py-2 text-left transition-colors',
                    on ? 'border-brand bg-[rgba(41,151,247,0.08)]' : 'border-zh-line hover:bg-zh-row-hover',
                    testBusy ? 'cursor-not-allowed opacity-50' : 'cursor-pointer',
                  )}
                >
                  <span className="flex items-center gap-2 text-sm">
                    {jb ? <Pill jb={jb}>{label}</Pill> : <span className="text-foreground">{label}</span>}
                  </span>
                  {on && <Icon name="check" className="size-4 shrink-0 text-brand" />}
                </button>
              );
            })}
          </div>
          {testErr && <p className="mt-3 text-xs text-destructive">{testErr}</p>}
        </Modal>
      )}

      {/* ============ 金币奖励弹窗（给主题作者发金币，仅 isStaff）============ */}
      {th && rewardDlg && (
        <Modal
          title={t('mod_reward_title')}
          onClose={() => setRewardDlg(false)}
          footer={
            <div className="flex justify-end gap-2">
              <Button variant="secondary" size="sm" onClick={() => setRewardDlg(false)}>
                {t('cancel_label')}
              </Button>
              <Button size="sm" loading={rewardBusy} onClick={() => void doReward()}>
                {t('mod_reward_confirm')}
              </Button>
            </div>
          }
        >
          <div className="grid gap-3">
            <label className="grid gap-1 text-sm">
              <span className="text-foreground">{t('mod_reward_amount')}</span>
              <input
                type="number"
                min={1}
                max={10000}
                inputMode="numeric"
                className={inputCls}
                value={rewardAmount}
                placeholder="100"
                onChange={(e) => setRewardAmount(e.target.value)}
              />
              <span className="text-xs text-lt-grey">{t('mod_reward_amount_hint')}</span>
            </label>
            <label className="grid gap-1 text-sm">
              <span className="text-foreground">{t('mod_reward_note')}</span>
              <input
                type="text"
                maxLength={100}
                className={inputCls}
                value={rewardNote}
                onChange={(e) => setRewardNote(e.target.value)}
              />
            </label>
          </div>
          {rewardErr && <p className="mt-3 text-xs text-destructive">{rewardErr}</p>}
        </Modal>
      )}

      {/* ============ 金币打赏弹窗（普通用户，v20）============ */}
      {th && tipDlg && d?.tip && (
        <Modal
          title={t('tip_dialog_title')}
          onClose={() => setTipDlg(false)}
          footer={
            <div className="flex justify-end gap-2">
              <Button variant="secondary" size="sm" onClick={() => setTipDlg(false)}>
                {t('cancel_label')}
              </Button>
              <Button size="sm" loading={tipBusy} onClick={() => void doTip()}>
                {t('tip_confirm')}
              </Button>
            </div>
          }
        >
          <div className="grid gap-3">
            <div className="flex items-center justify-between rounded-lg bg-card px-3 py-2 text-sm">
              <span className="text-lt-grey">{t('tip_balance', { n: me?.golds ?? 0 })}</span>
              {d.tip.feeRate > 0 && Number(tipAmount) > 0 && (
                <span className="text-xs text-lt-grey">
                  {t('tip_fee_hint', {
                    feeRate: d.tip.feeRate,
                    authorGold: Math.max(0, Number(tipAmount) - Math.floor((Number(tipAmount) * d.tip.feeRate) / 100)),
                  })}
                </span>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              {[1, 5, 10, 50]
                .filter((v) => v >= d.tip.min && v <= d.tip.max)
                .map((v) => (
                  <button
                    key={v}
                    type="button"
                    onClick={() => setTipAmount(String(v))}
                    className={cx(
                      'rounded-full border px-3 py-1 text-sm font-semibold transition',
                      Number(tipAmount) === v
                        ? 'border-[#e8a317] bg-[#e8a317]/15 text-[#b8860b]'
                        : 'border-zh-line text-ink-soft hover:border-[#e8a317]/50',
                    )}
                  >
                    {v}
                  </button>
                ))}
            </div>
            <label className="grid gap-1 text-sm">
              <span className="text-foreground">{t('tip_amount_label')}</span>
              <input
                type="number"
                min={d.tip.min}
                max={d.tip.max}
                inputMode="numeric"
                className={inputCls}
                value={tipAmount}
                placeholder={String(d.tip.min)}
                onChange={(e) => setTipAmount(e.target.value)}
              />
              <span className="text-xs text-lt-grey">{t('tip_amount_hint', { min: d.tip.min, max: d.tip.max })}</span>
            </label>
            {Number(tipAmount) > 0 && d.tip.feeRate > 0 && (
              <p className="text-xs text-lt-grey">
                {t('tip_author_gets', {
                  n: Math.max(0, Number(tipAmount) - Math.floor((Number(tipAmount) * d.tip.feeRate) / 100)),
                })}
              </p>
            )}
          </div>
          {tipErr && <p className="mt-3 text-xs text-destructive">{tipErr}</p>}
        </Modal>
      )}

      {/* 购买确认弹层（标题「购买」+ 主题名/作者/橙字价格） */}
      {th && payOpen && (
        <Modal
          title={t('buy_title')}
          onClose={() => setPayOpen(false)}
          footer={
            <div className="flex justify-end gap-2">
              <Button variant="secondary" size="sm" onClick={() => setPayOpen(false)}>
                {t('cancel_label')}
              </Button>
              <Button size="sm" loading={payBusy} loadingText={t('submitting_dots')} onClick={() => void doPay()}>
                {t('confirm')}
              </Button>
            </div>
          }
        >
          <div className="space-y-2 text-center">
            <h4 className="text-lg font-semibold text-[#2997f7]">{th.subject}</h4>
            <div className="flex items-center justify-center gap-2">
              <Avatar uid={th.uid} avatar={th.avatar} username={th.username} dim="60px" radius="lg" gid={th.gid} />
              <span>{th.username}</span>
            </div>
            <div className="flex items-center justify-center gap-1 text-[#e6a23c]">
              <Icon name={th.contentBuyType === 1 ? 'flask' : th.contentBuyType === 2 ? 'coins' : 'banknote'} className="size-4" />
              {th.contentBuyType === 1 ? t('credits_experience') : th.contentBuyType === 2 ? t('credits_gold') : t('credits_rmb')}{' '}
              {isVipGroup(me?.gid) ? (
                <span className="inline-flex items-center gap-1.5">
                  <span className="line-through opacity-60">{th.contentBuyType === 3 ? th.contentBuy / 100 : th.contentBuy}</span>
                  <span className="font-bold text-[#b45309]">{th.contentBuyType === 3 ? vipHalf(th.contentBuy) / 100 : vipHalf(th.contentBuy)}</span>
                  <span className="rounded bg-[#f59e0b]/15 px-1 py-0.5 text-[10px] font-bold text-[#b45309]">{t('vip_half_tag')}</span>
                </span>
              ) : (
                <span>{th.contentBuyType === 3 ? th.contentBuy / 100 : th.contentBuy}</span>
              )}
            </div>
          </div>
          {/* 校验阶段先给结论：当前余额 vs 本贴价格，不足时红字——点「确认」前就知道差多少 */}
          {me && th.contentBuyType === 1 && th.contentBuy > 0 && (
            <p className={cx('mt-2 text-center text-xs', (me.credits ?? 0) >= (isVipGroup(me.gid) ? vipHalf(th.contentBuy) : th.contentBuy) ? 'text-lt-grey' : 'text-destructive')}>
              {t('pay_balance_line', { balance: me.credits ?? 0, price: isVipGroup(me.gid) ? vipHalf(th.contentBuy) : th.contentBuy })}
            </p>
          )}
          {payErr && <p className="mt-3 text-center text-xs text-destructive">{payErr}</p>}
        </Modal>
      )}

      {/* 购买记录弹层（主题信息 + 时间|买家清单 + 弹层内翻页） */}
      {th && paylistOpen && (
        <Modal title={t('buy_record')} onClose={() => setPaylistOpen(false)} width="max-w-[560px]">
          {paylist.isLoading && <p className="py-4 text-center text-sm text-lt-grey">{t('loading')}</p>}
          {paylist.isError && <p className="py-4 text-center text-sm text-destructive">{(paylist.error as Error).message}</p>}
          {paylist.data && (
            <>
              <div className="mb-3 flex items-center justify-between gap-3 text-sm">
                <span className="min-w-0 truncate text-ink-soft">{paylist.data.thread.subject}</span>
                <span className="shrink-0 text-lt-grey">
                  {t('quantity')} {paylist.data.count} · {t('amount_label')} {paylistAmount(t, paylist.data)}
                </span>
              </div>
              <div className="max-h-[55vh] overflow-y-auto">
                <table className="w-full border-collapse text-sm">
                  <thead>
                    <tr className="bg-lt-soft text-xs text-lt-grey">
                      <th className="w-[45%] px-3 py-2 text-left font-medium">{t('time_label')}</th>
                      <th className="w-[55%] px-3 py-2 text-left font-medium">{t('user_label')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {paylist.data.list.map((r) => (
                      <tr key={r.uid} className={cx('border-b border-zh-line last:border-b-0', me?.uid === r.uid && 'font-bold')}>
                        <td className="whitespace-nowrap px-3 py-2.5">{fmtPayTime(r.paytime)}</td>
                        <td className="px-3 py-2.5">
                          <Link
                            to={`/user/${r.uid}`}
                            className="inline-flex items-center gap-1.5"
                            aria-label={r.username}
                            onClick={() => setPaylistOpen(false)}
                          >
                            <Avatar uid={r.uid} avatar={r.avatar} username={r.username} size={1} />
                            <span className="transition-colors hover:text-brand">{r.username}</span>
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {paylist.data.list.length === 0 && <p className="py-10 text-center text-sm text-lt-grey">{t('no_purchase_records')}</p>}
              </div>
              {paylist.data.totalPage > 1 && (
                <div className="mt-4 flex items-center justify-center gap-3 text-sm">
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={paylistPage <= 1}
                    onClick={() => setPaylistPage((p) => Math.max(1, p - 1))}
                  >
                    {t('last_page')}
                  </Button>
                  <span className="text-lt-grey">
                    {paylistPage} / {paylist.data.totalPage}
                  </span>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={paylistPage >= paylist.data.totalPage}
                    onClick={() => setPaylistPage((p) => Math.min(paylist.data!.totalPage, p + 1))}
                  >
                    {t('next_page')}
                  </Button>
                </div>
              )}
            </>
          )}
        </Modal>
      )}

      {/* 收藏用户弹层（头像 + 用户名列表，≤50 人） */}
      {favUsersOpen && (
        <Modal title={t('favoriters_title')} onClose={() => setFavUsersOpen(false)}>
          {favUsers.isLoading && <p className="py-4 text-center text-sm text-lt-grey">{t('loading')}</p>}
          {favUsers.isError && <p className="py-4 text-center text-sm text-destructive">{(favUsers.error as Error).message}</p>}
          {favUsers.data &&
            (favUsers.data.list.length ? (
              <ul className="max-h-[60vh] list-none space-y-3 overflow-y-auto p-0">
                {favUsers.data.list.map((u) => (
                  <li key={u.uid} className="flex items-center gap-2">
                    <Link to={`/user/${u.uid}`} aria-label={u.username} onClick={() => setFavUsersOpen(false)}>
                      <Avatar uid={u.uid} avatar={u.avatar} username={u.username} size={1} />
                    </Link>
                    <Link to={`/user/${u.uid}`} className="truncate text-sm text-zh-deep-link transition-colors hover:text-brand" onClick={() => setFavUsersOpen(false)}>
                      {u.username}
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="py-4 text-center text-sm text-lt-grey">{t('no_favoriters')}</p>
            ))}
        </Modal>
      )}

      {/* 楼层「查看所有回复」弹层（show_all_reply：head #楼主 + 直接回复列表，空态提示） */}
      {repliesPid !== null && (
        <Modal title={t('show_all_replies')} onClose={() => setRepliesPid(null)}>
          {replies.isLoading && <p className="py-4 text-center text-sm text-lt-grey">{t('loading')}</p>}
          {replies.isError && <p className="py-4 text-center text-sm text-destructive">{(replies.error as Error).message}</p>}
          {replyHead && (
            <div className="max-h-[60vh] overflow-y-auto">
              {/* head：该楼层本身（#楼主） */}
              <div className="flex items-start gap-2.5 border-b border-zh-line pb-3">
                <Link to={`/user/${replyHead.uid}`} aria-label={replyHead.username} onClick={() => setRepliesPid(null)} className="shrink-0">
                  {replyHead.avatar_auto ? (
                    <img src={replyHead.avatar_auto} alt={replyHead.username} className="size-10 rounded-full object-cover" />
                  ) : (
                    <Avatar uid={replyHead.uid} avatar={replyHead.avatar} username={replyHead.username} size={3} gid={replyHead.gid} />
                  )}
                </Link>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2 text-xs text-lt-grey">
                    <Link
                      to={`/user/${replyHead.uid}`}
                      className="font-bold text-lt-grey transition-colors hover:text-brand"
                      onClick={() => setRepliesPid(null)}
                    >
                      {replyHead.username}
                    </Link>
                    <span>
                      {fmtDate(replyHead.createDate)} · {t('landlord_label')}
                    </span>
                  </div>
                  <PostBody
                    className="post-body mt-1 break-words text-sm leading-[1.7]"
                    html={renderHideHtml(replyHead.messageFmt, {
                      visible: d?.hiddenVisible ?? true,
                      title: t('hide_locked_title'),
                      btn: t('hide_locked_btn'),
                    })}
                  />
                </div>
              </div>
              {replyItems.length ? (
                <ul className="m-0 list-none p-0">
                  {replyItems.map((x) => (
                    <li key={x.pid} className="mt-3 flex items-start gap-2.5 border-b border-zh-line pb-3 last:border-b-0">
                      <Link to={`/user/${x.uid}`} aria-label={x.username} onClick={() => setRepliesPid(null)} className="shrink-0">
                        {x.avatar_auto ? (
                          <img src={x.avatar_auto} alt={x.username} className="size-10 rounded-full object-cover" />
                        ) : (
                          <Avatar uid={x.uid} avatar={x.avatar} username={x.username} size={3} gid={x.gid} />
                        )}
                      </Link>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2 text-xs text-lt-grey">
                          <span className="flex min-w-0 items-center gap-1">
                            <Link
                              to={`/user/${x.uid}`}
                              className="truncate font-bold text-lt-grey transition-colors hover:text-brand"
                              onClick={() => setRepliesPid(null)}
                            >
                              {x.username}
                            </Link>
                            <Icon name="reply" className="size-3 shrink-0" />
                            <span className="truncate">{replyHead.username}</span>
                          </span>
                          <span className="shrink-0">{fmtDate(x.createDate)}</span>
                        </div>
                        <PostBody
                          className="post-body mt-1 break-words text-sm leading-[1.7]"
                          html={renderHideHtml(x.messageFmt, {
                            visible: d?.hiddenVisible ?? true,
                            title: t('hide_locked_title'),
                            btn: t('hide_locked_btn'),
                          })}
                        />
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="py-6 text-center text-sm text-lt-grey">{t('no_other_replies')}</p>
              )}
              {replies.hasNextPage && (
                <div className="py-3 text-center">
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={replies.isFetchingNextPage}
                    loadingText={t('loading')}
                    onClick={() => void replies.fetchNextPage()}
                  >
                    {t('load_more')}
                  </Button>
                </div>
              )}
            </div>
          )}
        </Modal>
      )}
    </>
  );
}

const inputReadOnlyCls =
  'min-h-[2.4rem] w-full resize-none rounded-[4px] border border-zh-line bg-zh-row-hover px-3 py-2 text-sm leading-6 text-lt-grey';