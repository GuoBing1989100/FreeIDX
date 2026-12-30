import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import {
  CONTENT_LANG_NATIVE_NAMES,
  CONTENT_LANGS,
  detectContentLang,
  type ContentLang,
  type ForumNode,
  type BountyConfigPublic,
} from '@freeidx/shared';
import { BanScope, GroupId, effectiveBanScope } from '@freeidx/shared';
import { createThread, fmtDate, getBountyConfig } from '../../../lib/api';
import { nonNegInt } from '../../../lib/params';
import { clearComposeDraft, newScope, readComposeDraft, writeComposeDraft, type ComposeDraft } from '../../../lib/compose-draft';
import { Composer, type ComposerSubmit } from '../../../components/Composer';
import { Alert, Button, Card, CardTabs, Modal, TagBadge, cx, inputCls } from '../../../components/ui';
import { Icon } from '../../../components/icons';
import { useAuth } from '../../../store/auth';
import { useContentLangMode } from '../../../store/contentLang';
import { useLight } from '../../../store/theme';
import { useAuthModal } from '../../../store/authModal';
import { useForumName, useLocalizedSetting, useT } from '../../../lib/i18n';

/**
 * 分类弹窗单选项（一级 / 二级版块共用）：图标 + 名称；drill = 该版块下还有二级版块，显示下钻箭头。
 * 选中态用品牌色描边 + 淡底，未选中为浅灰底，hover 加深（与弹窗内并排卡片一致）。
 */
function ForumPickCard({ f, on, drill, onClick }: { f: ForumNode; on: boolean; drill?: boolean; onClick: () => void }) {
  const fname = useForumName();
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={on}
      className={cx(
        'flex min-w-0 items-center gap-1.5 rounded-[8px] border px-2.5 py-2 text-left transition-colors',
        on ? 'border-brand bg-[rgba(41,151,247,0.08)]' : 'border-zh-line bg-lt-soft hover:bg-zh-row-hover',
      )}
    >
      {f.iconUrl ? (
        <img src={f.iconUrl} alt="" className="size-6 shrink-0 rounded-full object-contain" />
      ) : (
        <Icon name="folder" className="size-4 shrink-0 text-zh-grey" />
      )}
      <span className="min-w-0 flex-1 truncate text-sm text-foreground">{fname(f)}</span>
      {drill && <Icon name="chevron_right" className="size-4 shrink-0 text-zh-grey" />}
    </button>
  );
}

/** 正文 HTML 取纯文本：判空 / 判断草稿是否真有内容（TipTap 空文档是 `<p></p>`） */
const plainText = (html: string) => html.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim();

/** 发帖页（§4.4，/new 或 /forum/:fid/new）：
 *  两栏 —— 左主表单卡（8/12 栅格：版块/标题 + Composer + 标签选择 + 收费设置）、
 *  右功能卡（4/12 栅格，tabs 功能/附件，sticky）。提交仍走 Composer 内按钮 → POST /api/threads（doctype=0）。
 *  版块两级（0018）：一级 + 二级分开选 —— 先在一级列表里选父版块，有二级版块时再进二级列表选目标版块；
 *  一级版块本身没有二级版块则一步到位，提交时 fid 才确定。 */
export function ComposePage() {
  const t = useT();
  /* 版块名多语言（0027）：按当前界面语言取词 */
  const fname = useForumName();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const routeParams = useParams();
  const [search] = useSearchParams();
  const forumlist = useAuth((s) => s.forumlist);
  const grouplist = useAuth((s) => s.grouplist);
  const me = useAuth((s) => s.me);
  const loaded = useAuth((s) => s.loaded);
  /* 站点介绍等基础设置按当前界面语言取词 */
  const setting = useLocalizedSetting();
  const openAuth = useAuthModal((s) => s.openAuth);
  const refresh = useAuth((s) => s.refresh);
  const light = useLight();
  const tags = light.tags;
  /* 站点「内容语言」开关：0=关闭 → 整个语言行不渲染（与升级前一致）；>0=开启 → 显示/锁定 */
  const langMode = useContentLangMode();

  // 冷加载 /new 时 forumlist 尚未就绪，useState 初值会永远停在 0 ⇒ 目标版块改为派生，用户手选才覆盖
  const [pickedFid, setPickedFid] = useState(0);
  /* 二级版块（0018，仅两级）：一级 = 父版块不可见的孤儿也算一级（与侧栏/后台口径一致，避免入口丢失） */
  const topForums = useMemo(() => {
    /* 0039：只有入口、没有读权限的版块（locked=1）不进发帖可选范围，否则选了也发不出去 */
    const writable = forumlist.filter((f) => f.locked !== 1);
    const fids = new Set(writable.map((f) => f.fid));
    return writable.filter((f) => !f.parentFid || !fids.has(f.parentFid));
  }, [forumlist]);
  const kidsOf = (topFid: number) =>
    forumlist.filter((f) => f.parentFid === topFid && f.locked !== 1);
  /* 期望版块：用户手选 > 路由/查询参数 > 版块列表首个（bootstrap 到位后才有值） */
  const wantedFid = pickedFid || nonNegInt(routeParams.fid ?? search.get('fid'), forumlist[0]?.fid ?? 0);
  /* 期望版块所属的一级版块：选中的是子版块则取其父，否则自身 */
  const currentTop = useMemo(() => {
    const f = forumlist.find((x) => x.fid === wantedFid);
    if (!f) return undefined;
    return f.parentFid ? (topForums.find((p) => p.fid === f.parentFid) ?? f) : f;
  }, [forumlist, topForums, wantedFid]);
  /* 当前一级版块下的二级版块；为空 = 单级版块，一步即可选定 */
  const currentKids = currentTop ? kidsOf(currentTop.fid) : [];
  /* 目标版块：一级版块有二级版块时必须落到某个二级版块才算选定（先一级、再二级，两级分开选） */
  const currentKid = currentKids.find((k) => k.fid === wantedFid);
  const fid = currentTop && (currentKids.length === 0 || currentKid) ? wantedFid : 0;
  /* 当前选中版块（收费/语言等按最终 fid 取） */
  const currentForum = forumlist.find((f) => f.fid === fid);
  /* 版块生效内容语言（0024，自身绑定或继承父版块）：非空时发帖语言锁定为该语言，服务端同样强制 */
  const boundLang = (currentForum?.lang ?? '') as ContentLang | '';
  const [subject, setSubject] = useState('');
  const [err, setErr] = useState('');
  /* 收费帖设置（仅 allowsell 组渲染；content_num_status 0=否 1=是） */
  const canSell = me ? grouplist.find((g) => g.gid === me.gid)?.allowsell === 1 : false;
  const [sellOn, setSellOn] = useState(false);
  const [sellNum, setSellNum] = useState('');
  const [sellType, setSellType] = useState(1);
  /* 回复奖励帖（仅管理组 gid∈{1,2} 可发）：开启后每个用户首次回复可得金币，服务端按账本防重 */
  const isStaff = Boolean(me && (me.gid === 1 || me.gid === 2));
  const [replyGoldOn, setReplyGoldOn] = useState(false);
  const [replyGoldNum, setReplyGoldNum] = useState('');
  /* VIP 专属帖（仅 VIP 组 gid=106 可发）：标题公开可见，详情仅 VIP 进入；非 VIP 服务端静默置 0 */
  const isVipAuthor = Boolean(me && me.gid === GroupId.VIP);
  const [vipOnlyOn, setVipOnlyOn] = useState(false);
  /* 悬赏帖（v21）：所有登录用户可发，开关/限额/有效期来自公开配置接口 */
  const [bountyCfg, setBountyCfg] = useState<BountyConfigPublic | null>(null);
  const [bountyOn, setBountyOn] = useState(false);
  const [bountyNum, setBountyNum] = useState('');
  useEffect(() => {
    getBountyConfig()
      .then(setBountyCfg)
      .catch(() => undefined);
  }, []);
  /* 标签（idx_tag）：多选 ≤4，随 createThread 提交 */
  const [selTags, setSelTags] = useState<string[]>([]);
  /* 内容语言：'' = 自动识别（按标题+正文），用户可手动覆盖；正文由 Composer onChange 回传 */
  const [body, setBody] = useState('');
  /** Markdown 模式正文与当前模式（doctype 2=Markdown）：随草稿一起存取 */
  const [mdText, setMdText] = useState('');
  const [doctype, setDoctype] = useState(0);
  const [langSel, setLangSel] = useState('');
  /* 草稿（本地暂存，见 lib/compose-draft）：restoredHtml 仅在恢复时更新一次，作为 Composer 的初始正文 */
  const [restoredHtml, setRestoredHtml] = useState('');
  const [restoredMd, setRestoredMd] = useState('');
  /** 最近一次自动保存时间（0=本次尚未保存，不显示提示） */
  const [draftAt, setDraftAt] = useState(0);
  /** 当前草稿作用域（按版块分键：不同版块的草稿互不覆盖） */
  const draftScope = newScope(fid);
  /** 待确认的草稿：发现后先给「恢复 / 丢弃」，不再静默灌回表单 */
  const [pendingDraft, setPendingDraft] = useState<ComposeDraft | null>(null);
  const pendingDraftRef = useRef<ComposeDraft | null>(null);
  pendingDraftRef.current = pendingDraft;
  /** 已检查过草稿的作用域（进入页面/切换版块时检查一次） */
  const checkedScopeRef = useRef('');
  /** 已提交成功：抑制跳转前的最后一次自动保存 */
  const publishedRef = useRef(false);
  /** 「发表主题」并入内容语言行后，页面按钮经该 ref 触发 Composer 内部提交 */
  const submitRef = useRef<(() => void) | null>(null);
  /* 内容语言检测：Markdown 模式用纯文本（代码围栏/语法符号会干扰检测） */
  const detected = detectContentLang(`${subject} ${plainText(doctype === 2 ? mdText : body)}`);
  const [tab, setTab] = useState<'fn' | 'file'>('fn');
  /* 分类弹窗（#staticBackdrop：一级 → 二级两步单选） */
  const [fidDlg, setFidDlg] = useState(false);
  /** 弹窗层级：0 = 一级版块列表；>0 = 该一级版块下的二级版块列表 */
  const [dlgTop, setDlgTop] = useState(0);
  /** 弹窗当前正在浏览的一级版块（二级列表标题用） */
  const dlgTopForum = forumlist.find((f) => f.fid === dlgTop);
  /** 打开分类弹窗（topFid > 0 时直接进该一级版块的二级列表，供二级触发器复用） */
  const openFidDlg = (topFid = 0) => {
    setDlgTop(topFid);
    setFidDlg(true);
  };
  /** 选定版块（一级无子版块 / 二级都是终点）：选中即关窗回到表单 */
  const pickForum = (f: ForumNode) => {
    setPickedFid(f.fid);
    setDlgTop(0);
    setFidDlg(false);
  };
  /** 弹窗内点一级版块：有二级版块则下钻到二级列表，否则直接选定 */
  const pickTop = (f: ForumNode) => {
    if (kidsOf(f.fid).length) setDlgTop(f.fid);
    else pickForum(f);
  };

  const create = useMutation({
    mutationFn: (change: ComposerSubmit) =>
      createThread({
        fid,
        subject,
        // Markdown 模式把原样源码交给服务端（doctype=2 由 PostMessageFmt 转 HTML）
        message: change.doctype === 2 ? change.markdown : change.html,
        doctype: change.doctype,
        attachAids: change.attachAids,
        replyHideAids: change.replyHideAids,
        // 收费设置（未开启组服务端静默忽略）
        contentBuy: sellOn ? Number(sellNum || 0) : 0,
        contentBuyType: sellType,
        // 回复奖励金币（仅管理组生效，普通用户服务端静默忽略）
        replyGold: replyGoldOn ? Number(replyGoldNum || 0) : 0,
        // VIP 专属帖（仅 VIP 组作者生效，非 VIP 服务端静默置 0）
        vipOnly: vipOnlyOn ? 1 : 0,
        // 悬赏金币（v21）：发帖冻结托管，采纳后结算；关闭时传 0
        bountyAmount: bountyOn ? Number(bountyNum || 0) : 0,
        turnstileToken: change.turnstileToken,
        tags: selTags,
        // 内容语言：版块绑定优先（服务端强制），否则手动选择，最后用前端预判结果（与服务端检测同源同实现）
        lang: boundLang || langSel || detected || undefined,
      }),
    onSuccess: (d) => {
      /* 发布成功：先清本地草稿，再跳详情（否则下次进发帖页会把已发布的内容又恢复出来） */
      publishedRef.current = true;
      if (me) clearComposeDraft(me.uid, draftScope);
      void qc.invalidateQueries({ queryKey: ['threads'] });
      void qc.invalidateQueries({ queryKey: ['thread'] });
      void refresh();
      navigate(`/thread/${d.tid}`);
    },
  });

  /* 草稿发现：bootstrap 到位 / 切换版块时读当前作用域的稿，先问「恢复 / 丢弃」，不静默覆盖当前输入。
     无实质内容的历史脏数据直接忽略。 */
  useEffect(() => {
    if (!loaded || !me || publishedRef.current) return;
    if (checkedScopeRef.current === draftScope) return;
    checkedScopeRef.current = draftScope;
    const d = readComposeDraft(me.uid, draftScope);
    if (!d || (!d.subject.trim() && !plainText(d.html) && !plainText(d.markdown))) {
      setPendingDraft(null);
      return;
    }
    // 当前已有内容（用户正在写）：不打扰，也不覆盖已有稿
    if (subject.trim() || plainText(body) || plainText(mdText)) {
      setPendingDraft(null);
      return;
    }
    setPendingDraft(d);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在作用域变化时检查（subject/body 仅用于判断是否打扰）
  }, [loaded, me, draftScope]);

  /** 恢复草稿：把快照灌回表单（正文经 initialHtml/initialMarkdown 交给 Composer） */
  const applyDraft = (d: ComposeDraft) => {
    setSubject(d.subject);
    setRestoredHtml(d.html);
    setRestoredMd(d.markdown);
    setBody(d.html);
    setMdText(d.markdown);
    setDoctype(d.doctype);
    setLangSel(d.lang);
    setSelTags(d.tags);
    setSellOn(d.sellOn);
    setSellNum(d.sellNum);
    setSellType(d.sellType);
    setDraftAt(d.savedAt);
    setPendingDraft(null);
    if (d.fid > 0 && d.fid !== pickedFid) {
      setPickedFid(d.fid);
      // 草稿自带版块：恢复后作用域随之变化，标记已检查，避免立刻把同一份稿再问一次
      checkedScopeRef.current = newScope(d.fid);
    }
  };

  /** 丢弃草稿：删掉本地快照（不影响当前输入） */
  const discardDraft = () => {
    if (me) clearComposeDraft(me.uid, draftScope);
    setPendingDraft(null);
    setDraftAt(0);
  };

  /* 草稿自动保存：标题/正文/标签/语言/版块任一变化，静默 800ms 后写本地；
     内容被清空时连同草稿一起清掉（否则下次进页面会把已删掉的内容又恢复出来）。 */
  useEffect(() => {
    if (!loaded || !me || publishedRef.current) return;
    const empty = !subject.trim() && !plainText(body) && !plainText(mdText);
    const timer = window.setTimeout(() => {
      if (publishedRef.current) return;
      if (empty) {
        // 还没决定「恢复 / 丢弃」时不动存储，否则一进页面就把待恢复的草稿删掉了
        if (pendingDraftRef.current) return;
        clearComposeDraft(me.uid, draftScope);
        setDraftAt(0);
        return;
      }
      // 用户无视提示直接开始写新内容：旧稿提示作废，以当前输入为准
      if (pendingDraftRef.current) setPendingDraft(null);
      setDraftAt(
        writeComposeDraft(me.uid, draftScope, {
          subject,
          html: body,
          markdown: mdText,
          doctype,
          lang: langSel,
          tags: selTags,
          fid: pickedFid,
          sellOn,
          sellNum,
          sellType,
        }),
      );
    }, 800);
    return () => window.clearTimeout(timer);
  }, [loaded, me, draftScope, subject, body, mdText, doctype, langSel, selTags, pickedFid, sellOn, sellNum, sellType]);

  // bootstrap 未完成前 me 必为 null，先等加载，避免首帧闪「请先登录」
  if (!loaded) return null;
  if (!me) {
    return (
      <div className="mx-auto w-full lg:w-[83.333%]">
        <Card header={<span className="font-medium">{t('thread_create')}</span>}>
          <Alert tone="secondary" icon="warning">
            {t('please_login_to_post')}
          </Alert>
          <Button className="mt-3" onClick={() => openAuth('login')}>
            {t('go_to_login')}
          </Button>
        </Card>
      </div>
    );
  }

  /* 小黑屋（0025）：禁言/禁访/禁登都不可发帖。服务端 banGuard 同样会拒，这里提前给出可读原因，避免白填表单 */
  const banScope = effectiveBanScope(me.banScope, me.banUntil, Math.floor(Date.now() / 1000));
  if (banScope & (BanScope.MUTE | BanScope.READ | BanScope.LOGIN)) {
    return (
      <div className="mx-auto w-full lg:w-[83.333%]">
        <Card header={<span className="font-medium">{t('thread_create')}</span>}>
          <Alert tone="warning" icon="warning">
            {t('compose_muted_hint')}{' '}
            {me.banUntil && me.banUntil > 0
              ? t('ban_until_label', { date: fmtDate(me.banUntil) })
              : t('ban_permanent')}
            {me.banReason ? ` · ${t('ban_reason_label', { reason: me.banReason })}` : ''}
          </Alert>
          <Button className="mt-3" onClick={() => navigate('/')}>
            {t('back_to_home')}
          </Button>
        </Card>
      </div>
    );
  }

  const submit = async (change: ComposerSubmit) => {
    if (!fid) {
      /* 已选一级版块、缺二级版块时给出更具体的提示（两级分开选，缺哪级说哪级） */
      setErr(currentKids.length > 0 ? t('please_select_sub_forum') : t('please_select_forum'));
      return;
    }
    if (!subject.trim()) {
      setErr(t('please_input_subject'));
      return;
    }
    setErr('');
    // 服务端报错由 Composer 展示并重挂挂件换新 token（一次性 token 已被 siteverify 消耗）
    await create.mutateAsync(change);
  };

  /** 标签切换：最多 4 个，超出忽略 */
  const toggleTag = (name: string) =>
    setSelTags((s) => (s.includes(name) ? s.filter((x) => x !== name) : s.length >= 4 ? s : [...s, name]));

  /* 版块下拉（沿用输入框基元尺寸，宽度自适应） */
  const selectCls = 'h-[38px] min-w-0 rounded-[4px] border border-input-line bg-card px-3 text-sm text-foreground outline-none transition-colors focus:border-brand focus:ring-3 focus:ring-[rgba(64,158,255,0.25)] disabled:cursor-not-allowed';

  return (
    <div className="flex flex-col gap-5 lg:flex-row">
      {/* 主表单卡（8/12 栅格） */}
      <div className="min-w-0 lg:w-2/3">
        <Card
          header={
            <>
              <span className="font-medium">{t('thread_create')}</span>
              <Link className="ml-auto text-xs text-lt-grey transition-colors hover:text-brand" to="/">
                {t('cancel_label')}
              </Link>
            </>
          }
        >
          {/* 第一行：版块（一级 + 二级分开选，分类弹窗触发器）+ 标题 */}
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <button
              type="button"
              className={cx(selectCls, 'flex w-auto items-center gap-1.5 text-left')}
              onClick={() => openFidDlg()}
              aria-label={t('forum_top_label')}
              title={t('forum_top_label')}
            >
              {currentTop?.iconUrl ? (
                <img src={currentTop.iconUrl} alt="" className="size-5 shrink-0 rounded-full object-contain" />
              ) : (
                <Icon name="folder" className="size-4 shrink-0 text-zh-grey" />
              )}
              <span className="max-w-[10rem] truncate">{currentTop ? fname(currentTop) : t('select_category')}</span>
              <Icon name="chevron_down" className="size-4 shrink-0 text-zh-grey" />
            </button>
            {/* 二级版块：选中的一级版块下有子版块时才出现（先一级、再二级） */}
            {currentKids.length > 0 && (
              <button
                type="button"
                className={cx(selectCls, 'flex w-auto items-center gap-1.5 text-left')}
                onClick={() => openFidDlg(currentTop?.fid ?? 0)}
                aria-label={t('forum_sub_label')}
                title={t('forum_sub_label')}
              >
                {currentKid?.iconUrl ? (
                  <img src={currentKid.iconUrl} alt="" className="size-5 shrink-0 rounded-full object-contain" />
                ) : (
                  <Icon name="folder" className="size-4 shrink-0 text-zh-grey" />
                )}
                <span className={cx('max-w-[10rem] truncate', !currentKid && 'text-lt-grey')}>
                  {currentKid ? fname(currentKid) : t('forum_sub_label')}
                </span>
                <Icon name="chevron_down" className="size-4 shrink-0 text-zh-grey" />
              </button>
            )}
            <input
              className={cx(inputCls, 'min-w-0 flex-1')}
              placeholder={t('subject')}
              maxLength={128}
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
            />
          </div>

          {/* 发帖页公告（light.postAnnouncement，表单上方） */}
          {light.postAnnouncement && (
            <Alert tone="primary" icon="megaphone" className="mt-3 whitespace-pre-line">
              {light.postAnnouncement}
            </Alert>
          )}

          {/* 发现上次草稿：恢复 / 丢弃由用户决定（按版块分键，切到别的版块各显各的） */}
          {pendingDraft && (
            <div className="mt-3 flex flex-wrap items-center gap-2 rounded-[4px] border border-[#e6c483] bg-[rgba(230,180,80,0.1)] px-3 py-2 text-sm dark:border-[#8a6a25] dark:bg-[rgba(240,198,116,0.1)]">
              <Icon name="clock" className="size-4 text-[#a97516] dark:text-[#f0c674]" />
              <span className="text-ink-soft">{t('draft_found')}</span>
              <span className="text-xs text-lt-grey">{fmtDate(pendingDraft.savedAt / 1000)}</span>
              <span className="ml-auto flex items-center gap-2">
                <Button type="button" size="sm" onClick={() => applyDraft(pendingDraft)}>
                  {t('draft_restore')}
                </Button>
                <Button type="button" size="sm" variant="secondary" onClick={discardDraft}>
                  {t('draft_discard')}
                </Button>
              </span>
            </div>
          )}

          <div className="mt-3">
            <Composer
              turnstile
              submitLabel={t('thread_create')}
              busy={create.isPending}
              allowSell={canSell && sellOn}
              /* 正文区固定 700px，超出在编辑器内滚动 */
              editorHeightClass="h-[700px] max-h-[700px] overflow-y-auto"
              /* 提交按钮搬到下方「内容语言」行右侧，由 submitRef 触发内部提交 */
              hideSubmitBar
              submitRef={submitRef}
              /* 恢复本地草稿：只在恢复发生的那一刻变化一次，之后由用户编辑接管 */
              initialHtml={restoredHtml}
              initialMarkdown={restoredMd}
              initialDoctype={doctype}
              onChange={(c) => {
                setBody(c.html);
                setMdText(c.markdown);
                setDoctype(c.doctype);
              }}
              onSubmit={submit}
              placeholder={t('content_placeholder')}
            />
          </div>

          {/* 标签选择区（标签定义来自后台 light 扩展） */}
          {tags.length > 0 && (
            <div className="mt-3 border-t border-zh-line pt-3">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="text-sm font-medium text-card-header-ink">{t('tag_label')}</span>
                <span className="text-xs text-lt-grey">{t('tags_max_hint', { count: 4 })}</span>
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {tags.map((tg) => {
                  const on = selTags.includes(tg.name);
                  return on ? (
                    <button key={tg.name} type="button" className="cursor-pointer" onClick={() => toggleTag(tg.name)}>
                      <TagBadge name={tg.name} style={tg.style} />
                    </button>
                  ) : (
                    <button
                      key={tg.name}
                      type="button"
                      className="inline-flex shrink-0 cursor-pointer items-center rounded-full border border-zh-line bg-lt-soft px-2.5 py-[3px] text-xs leading-none text-ink-soft transition-colors hover:bg-zh-row-hover"
                      onClick={() => toggleTag(tg.name)}
                    >
                      {tg.name}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* 收费设置（仅 allowsell 组渲染；「购买 :」+ 是/否 radio，选「是」时现数字与币种） */}
          {canSell && (
            <>
            <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-zh-line pt-3 text-sm">
              <span className="text-ink-soft">{t('buy_label')}</span>
              <label className="flex cursor-pointer items-center gap-1">
                <input type="radio" name="sell" checked={!sellOn} onChange={() => setSellOn(false)} />
                {t('no')}
              </label>
              <label className="flex cursor-pointer items-center gap-1">
                <input type="radio" name="sell" checked={sellOn} onChange={() => setSellOn(true)} />
                {t('yes_label')}
              </label>
              {sellOn && (
                <>
                  <input
                    className={cx(selectCls, 'h-[33px] w-[5.5rem] px-2')}
                    maxLength={10}
                    placeholder="0"
                    inputMode="numeric"
                    value={sellNum}
                    onChange={(e) => {
                      // 输入约束：剔非数字、封顶 9999999
                      let v = e.target.value.replace(/\D/g, '').slice(0, 10);
                      if (Number(v) > 9999999) v = '9999999';
                      setSellNum(v);
                    }}
                  />
                  <select
                    className={cx(selectCls, 'h-[33px] w-auto px-1.5')}
                    value={sellType}
                    onChange={(e) => setSellType(Number(e.target.value))}
                  >
                    <option value={1}>{t('credits_experience')}</option>
                    <option value={2}>{t('credits_gold')}</option>
                    <option value={3}>{t('credits_rmb')}</option>
                  </select>
                </>
              )}
            </div>
            <p className="mt-1.5 text-[11px] leading-relaxed text-ink-soft/70">{t('buy_content_hint')}</p>
            </>
          )}

          {/* VIP 专属帖设置（仅 VIP 组 isVipAuthor 渲染）：标题公开可见，详情仅 VIP 进入 */}
          {isVipAuthor && (
            <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-zh-line pt-3 text-sm">
              <span className="text-ink-soft">{t('vip_only_label')}</span>
              <label className="flex cursor-pointer items-center gap-1">
                <input type="radio" name="viponly" checked={!vipOnlyOn} onChange={() => setVipOnlyOn(false)} />
                {t('no')}
              </label>
              <label className="flex cursor-pointer items-center gap-1">
                <input type="radio" name="viponly" checked={vipOnlyOn} onChange={() => setVipOnlyOn(true)} />
                {t('yes_label')}
              </label>
              <p className="w-full text-[11px] leading-relaxed text-ink-soft/70">{t('vip_only_hint')}</p>
            </div>
          )}

          {/* 回复奖励帖设置（仅管理组 isStaff 渲染）：开启后设金币数，每用户首次回复可得，服务端账本防重 */}
          {isStaff && (
            <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-zh-line pt-3 text-sm">
              <span className="text-ink-soft">{t('reply_gold_label')}</span>
              <label className="flex cursor-pointer items-center gap-1">
                <input type="radio" name="replygold" checked={!replyGoldOn} onChange={() => setReplyGoldOn(false)} />
                {t('no')}
              </label>
              <label className="flex cursor-pointer items-center gap-1">
                <input type="radio" name="replygold" checked={replyGoldOn} onChange={() => setReplyGoldOn(true)} />
                {t('yes_label')}
              </label>
              {replyGoldOn && (
                <>
                  <input
                    className={cx(selectCls, 'h-[33px] w-[5.5rem] px-2')}
                    placeholder="0"
                    inputMode="numeric"
                    value={replyGoldNum}
                    onChange={(e) => {
                      // 输入约束：剔非数字，封顶 10000（与后端 replyGold 上限一致）
                      let v = e.target.value.replace(/\D/g, '').slice(0, 5);
                      if (Number(v) > 10000) v = '10000';
                      setReplyGoldNum(v);
                    }}
                  />
                  <span className="text-ink-soft">{t('credits_gold')}</span>
                </>
              )}
            </div>
          )}

          {/* 悬赏帖设置（v21，所有登录用户；发帖即冻结金币，采纳最佳回复后发放，取消/过期自动退款） */}
          {bountyCfg?.enabled === 1 && (
            <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-zh-line pt-3 text-sm">
              <span className="text-ink-soft">{t('bounty_label')}</span>
              <label className="flex cursor-pointer items-center gap-1">
                <input type="radio" name="bounty" checked={!bountyOn} onChange={() => setBountyOn(false)} />
                {t('no')}
              </label>
              <label className="flex cursor-pointer items-center gap-1">
                <input type="radio" name="bounty" checked={bountyOn} onChange={() => setBountyOn(true)} />
                {t('yes_label')}
              </label>
              {bountyOn && (
                <>
                  <input
                    className={cx(selectCls, 'h-[33px] w-[5.5rem] px-2')}
                    placeholder={String(bountyCfg.min)}
                    inputMode="numeric"
                    value={bountyNum}
                    onChange={(e) => {
                      const v = e.target.value.replace(/\D/g, '').slice(0, 7);
                      setBountyNum(v);
                    }}
                  />
                  <span className="text-ink-soft">{t('credits_gold')}</span>
                  <span className="text-xs text-lt-grey">
                    {t('bounty_hint', { min: bountyCfg.min, max: bountyCfg.max, days: bountyCfg.expireDays })}
                  </span>
                </>
              )}
            </div>
          )}
          {err && <p className="mt-2 text-sm text-destructive">{err}</p>}

          {/* 底部行：内容语言 + 草稿提示 + 「发表主题」（按钮右对齐，与语言同一行）。
              内容语言仅站点开关开启时渲染（关闭 = 与升级前一致，服务端仍按绑定/检测写 lang）；
              开启时版块绑定（0024，含父版块继承）→ 锁定该语言（服务端同样强制），未绑定则默认自动识别。 */}
          <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-2 border-t border-zh-line pt-3 text-sm">
            {langMode > 0 && (
              <>
                <span className="text-ink-soft">{t('content_lang_label')}</span>
                {boundLang ? (
                  <select
                    className={cx(selectCls, 'h-[33px] w-auto px-2')}
                    value={boundLang}
                    disabled
                    aria-label={t('content_lang_label')}
                  >
                    <option value={boundLang}>{CONTENT_LANG_NATIVE_NAMES[boundLang]}</option>
                  </select>
                ) : (
                  <select
                    className={cx(selectCls, 'h-[33px] w-auto px-2')}
                    value={langSel}
                    onChange={(e) => setLangSel(e.target.value)}
                    aria-label={t('content_lang_label')}
                  >
                    <option value="">
                      {t('content_lang_auto')}
                      {detected ? ` · ${CONTENT_LANG_NATIVE_NAMES[detected as ContentLang]}` : ''}
                    </option>
                    {CONTENT_LANGS.map((l) => (
                      <option key={l} value={l}>
                        {CONTENT_LANG_NATIVE_NAMES[l]}
                      </option>
                    ))}
                  </select>
                )}
              </>
            )}
            <div className="ml-auto flex items-center gap-2">
              {draftAt > 0 && <span className="text-xs text-lt-grey">{t('draft_autosaved')}</span>}
              <Button
                type="button"
                loading={create.isPending}
                loadingText={t('submitting_dots')}
                disabled={create.isPending}
                onClick={() => submitRef.current?.()}
              >
                {t('thread_create')}
              </Button>
            </div>
          </div>
        </Card>
      </div>

      {/* 功能卡（4/12 栅格，sticky） */}
      <aside className="w-full shrink-0 self-start lg:sticky lg:top-[88px] lg:w-1/3">
        <Card
          header={
            <CardTabs
              items={[
                { k: 'fn', text: t('function_label'), active: tab === 'fn', onClick: () => setTab('fn') },
                { k: 'file', text: t('attach_short'), active: tab === 'file', onClick: () => setTab('file') },
              ]}
            />
          }
          bodyClass="p-0"
        >
          {tab === 'fn' ? (
            <div className="p-3">
              <div className="flex items-center gap-1.5 text-sm font-medium text-card-header-ink">
                <Icon name="warning" className="size-4 text-brand" />
                {t('warm_tip')}
              </div>
              <p className="mt-2 text-xs leading-[2] text-zh-grey">{setting?.brief || t('no_brief_yet')}</p>
              {selTags.length > 0 && (
                <>
                  <div className="mt-4 text-sm font-medium text-card-header-ink">{t('tag_label')}</div>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {selTags.map((n) => (
                      <TagBadge key={n} name={n} style={tags.find((x) => x.name === n)?.style ?? 'primary'} />
                    ))}
                  </div>
                </>
              )}
            </div>
          ) : (
            <div className="p-3">
              <div className="flex flex-col items-center gap-1.5 rounded-[5px] border border-dashed border-lt-dashed px-3 py-5 text-center text-xs text-lt-grey">
                <Icon name="attachment" className="size-5" />
                {t('attach_list')}
              </div>
            </div>
          )}
        </Card>
      </aside>

      {/* 分类弹窗（#staticBackdrop）：一级版块 →（有子版块时下钻）二级版块，两步分开单选 */}
      {fidDlg && (
        <Modal
          title={t('select_category')}
          onClose={() => setFidDlg(false)}
          width="max-w-[600px]"
          footer={
            <div className="flex justify-end">
              <Button variant="secondary" size="sm" onClick={() => setFidDlg(false)}>
                {t('close_label')}
              </Button>
            </div>
          }
        >
          {dlgTop === 0 ? (
            <>
              <p className="mb-2 flex items-center gap-1.5 text-sm font-medium text-card-header-ink">
                <Icon name="folder" className="size-4 text-brand" />
                {t('forum_top_label')}
              </p>
              <div className="grid max-h-[60vh] grid-cols-2 gap-2 overflow-y-auto sm:grid-cols-3">
                {topForums.map((f) => (
                  <ForumPickCard
                    key={f.fid}
                    f={f}
                    on={f.fid === currentTop?.fid}
                    drill={kidsOf(f.fid).length > 0}
                    onClick={() => pickTop(f)}
                  />
                ))}
              </div>
            </>
          ) : (
            <>
              {/* 返回一级列表：二级版块按所属一级版块展示，避免平铺后分不清归属 */}
              <button
                type="button"
                className="mb-2 flex items-center gap-1 text-sm text-ink-soft transition-colors hover:text-brand"
                onClick={() => setDlgTop(0)}
              >
                <Icon name="chevron_left" className="size-4" />
                {t('forum_top_label')}
              </button>
              <p className="mb-2 flex items-center gap-1.5 text-sm font-medium text-card-header-ink">
                <Icon name="folder" className="size-4 text-brand" />
                {t('forum_sub_label')}
                <span className="truncate font-normal text-lt-grey">· {dlgTopForum ? fname(dlgTopForum) : ''}</span>
              </p>
              <div className="grid max-h-[60vh] grid-cols-2 gap-2 overflow-y-auto sm:grid-cols-3">
                {kidsOf(dlgTop).map((f) => (
                  <ForumPickCard key={f.fid} f={f} on={f.fid === currentKid?.fid} onClick={() => pickForum(f)} />
                ))}
              </div>
            </>
          )}
        </Modal>
      )}
    </div>
  );
}