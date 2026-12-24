/**
 * 发现页抽奖轮盘（v16 逻辑 / v18 视觉强化）。
 * 挂载于 DiscoveryPage 三列资讯卡之后的全宽通栏；config.enabled=0 时整体不渲染（停用零残留）。
 * v18：深色霓虹横幅 + 左转盘 / 右信息紧凑布局 + 奖品预览 + 发光 CTA + 呼吸光环，解决原版块网格下方过深、过散、不醒目。
 * 概率只在服务端按 weight 归一随机，前端仅负责转盘动画与结果展示；中奖即入账，金币卡发实体卡密（去 /redeem 兑换）。
 */
import { useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import {
  drawLottery,
  getLotteryBigWins,
  getLotteryState,
  getMyLotteryRecords,
  type LotteryBigWinDTO,
  type LotteryDrawResult,
  type LotteryMyDTO,
  type LotteryPrizeDTO,
  type LotteryRecordDTO,
} from '../../../lib/lottery';
import { useAuth } from '../../../store/auth';
import { useT } from '../../../lib/i18n';
import type { FrontKey } from '@freeidx/shared';
import { Button, Modal } from '../../../components/ui';
import { Avatar } from '../../../components/Avatar';
import { Icon, type IconName } from '../../../components/icons';
import { fmtDate } from '../../../lib/api';

/** 转盘扇区配色（循环取色，协调的品牌/金/紫/青/粉） */
const WHEEL_COLORS = ['#ff6b6b', '#feca57', '#48dbfb', '#1dd1a1', '#5f27cd', '#ff9ff3', '#54a0ff', '#f368e0'];
const SPIN_MS = 4300;

/** 金币/经验保留一位小数并去掉多余的 0 */
function fmtNum(v: number): string {
  const n = Number(v) || 0;
  return Number.isInteger(n) ? String(n) : n.toFixed(1).replace(/\.0$/, '');
}

/** 奖品类型色点（0 谢谢 / 1 金币 / 2 经验 / 3 狗币 / 4 金币卡） */
function prizeDot(ty: number): string {
  switch (ty) {
    case 1:
      return '#fbbf24';
    case 2:
      return '#60a5fa';
    case 3:
      return '#34d399';
    case 4:
      return '#c084fc';
    default:
      return '#94a3b8';
  }
}

/** 奖品类型图标（0 谢谢 / 1 金币 / 2 经验 / 3 狗币 / 4 金币卡） */
function prizeIcon(ty: number): IconName {
  switch (ty) {
    case 1:
      return 'coins';
    case 2:
      return 'flask';
    case 3:
      return 'wallet';
    case 4:
      return 'ticket';
    default:
      return 'coffee';
  }
}

/** 奖品类型 i18n key（reward_type 0-4 对应 谢谢/金币/经验/狗币/金币卡） */
const PRIZE_TYPE_KEY = [
  'lottery_type_none',
  'lottery_type_gold',
  'lottery_type_exp',
  'lottery_type_rmb',
  'lottery_type_card',
] as const;

/** 奖励摘要（type=3 狗币后端按分存储，展示 ÷100）；转盘与奖品池共用 */
export function lotteryRewardText(t: ReturnType<typeof useT>, p: { reward_type: number; amount: number }): string {
  switch (p.reward_type) {
    case 1:
      return `+${fmtNum(p.amount)} ${t('lottery_type_gold')}`;
    case 2:
      return `+${fmtNum(p.amount)} ${t('lottery_type_exp')}`;
    case 3:
      return `+${(p.amount / 100).toFixed(2)} ${t('lottery_type_rmb')}`;
    case 4:
      return `+${fmtNum(p.amount)} ${t('lottery_type_card')}`;
    default:
      return t('lottery_type_none');
  }
}

export function LotteryWheel() {
  const t = useT();
  const me = useAuth((s) => s.me);
  const navigate = useNavigate();

  /** 奖励摘要（type=3 狗币后端按分存储，展示 ÷100） */
  const rewardText = (p: { reward_type: number; amount: number }): string => lotteryRewardText(t, p);

  const { data } = useQuery({ queryKey: ['lottery-state'], queryFn: getLotteryState, staleTime: 30_000 });

  const [rotation, setRotation] = useState(0);
  const rotationRef = useRef(0);
  const [spinning, setSpinning] = useState(false);
  const [result, setResult] = useState<LotteryDrawResult | null>(null);
  const [myOverride, setMyOverride] = useState<LotteryMyDTO | null>(null);
  const [err, setErr] = useState('');
  const [copied, setCopied] = useState(false);
  const [recordsOpen, setRecordsOpen] = useState(false);
  const [recordsPage, setRecordsPage] = useState(1);

  const config = data?.config ?? null;
  const prizes = useMemo(() => data?.prizes ?? [], [data?.prizes]);
  const my = myOverride ?? data?.my ?? null;

  const seg = prizes.length > 0 ? 360 / prizes.length : 360;
  const wheelBg = useMemo(() => {
    if (prizes.length === 0) return '#e5e7eb';
    const stops = prizes
      .map((p, i) => `${WHEEL_COLORS[i % WHEEL_COLORS.length]} ${i * seg}deg ${(i + 1) * seg}deg`)
      .join(',');
    return `conic-gradient(${stops})`;
  }, [prizes, seg]);

  /* 停用：零残留（不渲染任何 DOM） */
  if (!data || !config || config.enabled !== 1) return null;

  const remainText = (() => {
    if (!my) return '';
    if (my.remain === -1) return t('lottery_unlimited');
    return t('lottery_remain_today', { n: my.remain });
  })();
  const costText = (() => {
    if (config.cost_amount <= 0) return t('lottery_free');
    if (config.cost_credit_type === 3) return t('lottery_cost_rmb', { amount: (config.cost_amount / 100).toFixed(2) });
    return t('lottery_cost_gold', { amount: fmtNum(config.cost_amount) });
  })();

  const spin = async () => {
    if (spinning || !config.open || prizes.length === 0) return;
    if (!me) {
      navigate('/login');
      return;
    }
    if (my && my.remain === 0) {
      setErr(t('lottery_daily_limit_tip'));
      return;
    }
    setSpinning(true);
    setErr('');
    try {
      const res = await drawLottery();
      const idx = Math.max(0, prizes.findIndex((p) => p.id === res.prize.id));
      const targetMod = (360 - (idx * seg + seg / 2)) % 360;
      const curMod = ((rotationRef.current % 360) + 360) % 360;
      let delta = targetMod - curMod;
      if (delta < 0) delta += 360;
      rotationRef.current += 360 * 5 + delta;
      setRotation(rotationRef.current);
      setMyOverride({ today_count: res.today_count, remain: res.remain, balances: res.balances });
      window.setTimeout(() => {
        setResult(res);
        setSpinning(false);
      }, SPIN_MS);
    } catch (e) {
      setSpinning(false);
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  const copyCard = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setErr(t('lottery_copy_fail'));
    }
  };

  const closed = !config.open || prizes.length === 0;

  return (
    <section className="lottery-banner relative mb-4 overflow-hidden rounded-2xl border border-white/10 bg-gradient-to-br from-[#1c1142] via-[#2b1658] to-[#451970] text-white shadow-[0_20px_55px_-14px_rgba(124,58,237,.6)]">
      {/* 氛围光斑 */}
      <div aria-hidden className="pointer-events-none absolute -left-24 -top-28 size-72 rounded-full bg-fuchsia-500/25 blur-3xl" />
      <div aria-hidden className="pointer-events-none absolute -bottom-32 -right-16 size-80 rounded-full bg-amber-400/20 blur-3xl" />
      <div aria-hidden className="pointer-events-none absolute right-1/3 -top-10 size-40 rounded-full bg-sky-400/20 blur-3xl" />

      {closed ? (
        /* 未开放 / 无奖品：横幅内居中状态（游客/登录均可见） */
        <div className="relative flex flex-col items-center gap-3 px-6 py-14 text-center">
          <span className="grid size-16 place-items-center rounded-full bg-white/10 ring-1 ring-white/15">
            <Icon name="clock" className="size-7 text-amber-200" />
          </span>
          <p className="text-base font-bold">{!config.open ? t('lottery_closed') : t('lottery_no_prize')}</p>
          <p className="max-w-md text-xs leading-5 text-white/65">
            {!config.open
              ? config.reason
                ? t(config.reason as FrontKey)
                : t('lottery_closed_hint')
              : t('lottery_no_prize')}
          </p>
        </div>
      ) : (
        <div className="relative flex flex-col items-center gap-6 p-5 sm:p-7 lg:flex-row lg:gap-9">
          {/* 左：转盘（呼吸光环 + 金圈 + 指针 + 中心按钮） */}
          <div className="relative shrink-0">
            <div
              aria-hidden
              className="absolute -inset-3 rounded-full bg-[conic-gradient(from_0deg,#fbbf24,#f472b6,#818cf8,#22d3ee,#fbbf24)] opacity-60 blur-md animate-[spin_12s_linear_infinite]"
            />
            <div className="relative h-[300px] w-[300px] max-w-full select-none">
              {/* 顶部指针 */}
              <div className="absolute -top-0.5 left-1/2 z-20 -translate-x-1/2">
                <div style={{ width: 0, height: 0, borderLeft: '11px solid transparent', borderRight: '11px solid transparent', borderTop: '18px solid #e74c3c', filter: 'drop-shadow(0 2px 2px rgba(0,0,0,.25))' }} />
              </div>
              {/* 金色外圈 */}
              <div className="absolute inset-0 rounded-full bg-gradient-to-br from-amber-300 via-yellow-400 to-amber-600 p-[7px] shadow-[0_12px_32px_rgba(245,158,11,.45)]">
                <div
                  className="relative h-full w-full rounded-full"
                  style={{
                    transform: `rotate(${rotation}deg)`,
                    transition: spinning ? `transform ${SPIN_MS}ms cubic-bezier(.12,.8,.16,1)` : 'none',
                    background: wheelBg,
                  }}
                >
                  {prizes.map((p, i) => {
                    const theta = i * seg + seg / 2;
                    // 下半圆标签翻转 180°，避免文字倒置
                    const flip = theta > 180 ? 180 : 0;
                    return (
                      <span
                        key={p.id}
                        className="absolute left-1/2 top-1/2 block w-[92px] -ml-[46px] -mt-[9px] text-center text-[11px] font-bold leading-tight text-white"
                        style={{ transform: `rotate(${theta}deg) translateY(-108px) rotate(${flip}deg)`, textShadow: '0 1px 2px rgba(0,0,0,.4)' }}
                      >
                        {p.name}
                      </span>
                    );
                  })}
                </div>
              </div>
              {/* 中心抽奖按钮（不随转盘旋转） */}
              <button
                type="button"
                onClick={spin}
                disabled={spinning}
                className="absolute left-1/2 top-1/2 z-10 flex h-20 w-20 -translate-x-1/2 -translate-y-1/2 flex-col items-center justify-center rounded-full bg-gradient-to-br from-amber-300 to-orange-500 text-[13px] font-bold leading-tight text-white shadow-[0_6px_18px_rgba(234,88,12,.55)] ring-4 ring-white/80 transition-transform hover:scale-105 active:scale-95 disabled:cursor-not-allowed disabled:opacity-80"
              >
                {spinning ? (
                  <>
                    <Icon name="refresh" className="size-4 animate-spin" />
                    <span className="mt-0.5">{t('lottery_drawing')}</span>
                  </>
                ) : (
                  <span>{t('lottery_draw_btn')}</span>
                )}
              </button>
            </div>
          </div>

          {/* 右：标题 / 状态 / 奖品预览 / 主 CTA */}
          <div className="min-w-0 flex-1 text-center lg:text-left">
            <div className="flex flex-wrap items-center justify-center gap-2 lg:justify-start">
              {me && remainText && (
                <span className="rounded-full bg-white/10 px-2.5 py-1 text-[11px] font-medium ring-1 ring-white/15">{remainText}</span>
              )}
              <span className="rounded-full bg-white/10 px-2.5 py-1 text-[11px] font-medium ring-1 ring-white/15">{costText}</span>
              {config.mode === 1 && (
                <span className="rounded-full bg-white/10 px-2.5 py-1 text-[11px] font-medium ring-1 ring-white/15">{t('lottery_mode_daily')}</span>
              )}
              {config.mode === 2 && (
                <span className="rounded-full bg-white/10 px-2.5 py-1 text-[11px] font-medium ring-1 ring-white/15">{t('lottery_mode_timed')}</span>
              )}
            </div>

            <h3 className="mt-3 flex items-center justify-center gap-2 text-2xl font-black tracking-wide md:text-[28px] lg:justify-start">
              <Icon name="flame" className="size-6 shrink-0 text-amber-300" />
              <span className="bg-gradient-to-r from-amber-200 via-yellow-100 to-amber-300 bg-clip-text text-transparent">
                {config.title || t('lottery_title')}
              </span>
            </h3>
            <p className="mt-1.5 text-sm leading-6 text-white/70">{config.subtitle || t('lottery_subtitle_default')}</p>

            {/* 奖品预览（类型色点 + 名称，一眼看到奖池） */}
            <div className="mt-4 flex flex-wrap justify-center gap-1.5 lg:justify-start">
              {prizes.map((p) => (
                <span
                  key={p.id}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-white/[.08] px-2.5 py-1 text-[11px] font-medium text-white/90 ring-1 ring-white/10"
                >
                  <span className="size-1.5 shrink-0 rounded-full" style={{ background: prizeDot(p.reward_type) }} />
                  {p.name}
                </span>
              ))}
            </div>

            {/* 主操作区 */}
            <div className="mt-6 flex flex-col items-center gap-3 sm:flex-row lg:justify-start">
              {!me ? (
                <Link
                  to="/login"
                  className="inline-flex items-center justify-center gap-2 rounded-full bg-gradient-to-r from-amber-300 via-yellow-400 to-orange-500 px-8 py-3 text-base font-extrabold text-[#3a1d00] shadow-[0_12px_32px_-8px_rgba(251,191,36,.75)] transition hover:scale-[1.03] hover:brightness-105 active:scale-95"
                >
                  <Icon name="star" className="size-4" />
                  {t('lottery_login_btn')}
                </Link>
              ) : (
                <button
                  type="button"
                  onClick={spin}
                  disabled={spinning || my?.remain === 0}
                  className="inline-flex items-center justify-center gap-2 rounded-full bg-gradient-to-r from-amber-300 via-yellow-400 to-orange-500 px-8 py-3 text-base font-extrabold text-[#3a1d00] shadow-[0_12px_32px_-8px_rgba(251,191,36,.75)] transition hover:scale-[1.03] hover:brightness-105 active:scale-95 disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:scale-100"
                >
                  {spinning ? (
                    <>
                      <Icon name="refresh" className="size-4 animate-spin" />
                      {t('lottery_drawing')}
                    </>
                  ) : (
                    <>
                      <Icon name="ticket" className="size-4" />
                      {t('lottery_draw_btn')}
                    </>
                  )}
                </button>
              )}
              {me && (
                <button
                  type="button"
                  onClick={() => {
                    setRecordsPage(1);
                    setRecordsOpen(true);
                  }}
                  className="inline-flex items-center justify-center gap-1.5 rounded-full border border-white/25 bg-white/5 px-4 py-2.5 text-xs font-medium text-white/85 transition hover:bg-white/10"
                >
                  <Icon name="clock" className="size-3.5" />
                  {t('lottery_my_records')}
                </button>
              )}
            </div>
            <p className="mt-3 text-xs text-white/55">{me ? t('lottery_spin_hint') : t('lottery_login_hint')}</p>
            {err && <p className="mt-1.5 text-xs font-medium text-rose-300">{err}</p>}
          </div>
        </div>
      )}

      {/* 中奖结果弹窗（条件挂载，避免空遮罩常驻） */}
      {result && (
      <Modal
        title={t('lottery_result_title')}
        onClose={() => setResult(null)}
        width="max-w-[420px]"
        footer={
          <>
            {result?.prize.reward_type === 4 && (
              <Link to="/redeem" onClick={() => setResult(null)}>
                <Button size="sm" variant="outline">
                  <Icon name="ticket" className="size-3.5" />
                  {t('lottery_go_redeem')}
                </Button>
              </Link>
            )}
            <Button size="sm" onClick={() => setResult(null)}>{t('lottery_back')}</Button>
          </>
        }
      >
        {result && (
          <div className="flex flex-col items-center py-2 text-center">
            <span className="grid size-16 place-items-center rounded-full bg-gradient-to-br from-amber-300 to-orange-500 text-white shadow-lg">
              <Icon name="trophy" className="size-8" />
            </span>
            <p className="mt-3 text-lg font-bold text-foreground">{result.prize.name}</p>
            <p className="mt-1 text-sm font-medium text-brand">{rewardText(result.prize)}</p>

            {result.prize.reward_type === 4 && result.record.card_code && (
              <div className="mt-4 w-full rounded-[5px] border border-dashed border-amber-400 bg-amber-50 p-3 dark:bg-amber-950/20">
                <p className="text-xs text-lt-grey">{t('lottery_card_tip')}</p>
                <div className="mt-2 flex items-center gap-2">
                  <code className="min-w-0 flex-1 select-all truncate rounded bg-white px-2 py-1.5 font-mono text-sm font-bold tracking-wider text-foreground dark:bg-card">
                    {result.record.card_code}
                  </code>
                  <Button size="sm" variant="outline" onClick={() => void copyCard(result.record.card_code)}>
                    <Icon name="copy" className="size-3.5" />
                    {copied ? t('lottery_copied') : t('lottery_copy')}
                  </Button>
                </div>
              </div>
            )}

            <div className="mt-4 flex w-full items-center justify-center gap-4 text-xs text-lt-grey">
              <span className="inline-flex items-center gap-1"><Icon name="coins" className="size-3.5" />{fmtNum(result.balances.golds)}</span>
              <span className="inline-flex items-center gap-1"><Icon name="star" className="size-3.5" />{fmtNum(result.balances.credits)}</span>
              <span className="inline-flex items-center gap-1"><Icon name="wallet" className="size-3.5" />{(result.balances.rmbs / 100).toFixed(2)}</span>
            </div>
          </div>
        )}
      </Modal>
      )}

      {/* 我的中奖记录弹窗（条件挂载） */}
      {recordsOpen && (
        <LotteryRecordsModal page={recordsPage} onPage={setRecordsPage} onClose={() => setRecordsOpen(false)} />
      )}
    </section>
  );
}

/** 我的中奖记录（分页，每页 20；无 total，靠返回条数判断是否还有下一页）。v19 导出供抽奖专页右栏复用 */
export function LotteryRecordsModal({ page, onPage, onClose }: { page: number; onPage: (p: number) => void; onClose: () => void }) {
  const t = useT();
  const q = useQuery({
    queryKey: ['lottery-my-records', page],
    queryFn: () => getMyLotteryRecords(page, 20),
  });
  const list: LotteryRecordDTO[] = q.data?.list ?? [];
  const hasMore = list.length === 20;

  return (
    <Modal title={t('lottery_my_records')} onClose={onClose} width="max-w-[560px]">
      {q.isLoading ? (
        <p className="py-8 text-center text-sm text-lt-grey">{t('lottery_loading')}</p>
      ) : list.length === 0 ? (
        <p className="py-8 text-center text-sm text-lt-grey">{t('lottery_records_empty')}</p>
      ) : (
        <ul className="max-h-[420px] divide-y divide-zh-line overflow-y-auto">
          {list.map((r) => (
            <li key={r.id} className="flex items-center gap-3 py-2.5 text-xs">
              <span className="shrink-0 text-lt-grey">{fmtDate(r.create_date)}</span>
              <span className="min-w-0 flex-1 truncate font-medium text-foreground">{r.prize_name}</span>
              <span className="shrink-0 text-brand">
                {r.reward_type === 0
                  ? t('lottery_type_none')
                  : r.reward_type === 3
                    ? `+${(r.reward_amount / 100).toFixed(2)}`
                    : `+${fmtNum(r.reward_amount)}`}
              </span>
              {r.card_code && <code className="hidden shrink-0 font-mono text-[11px] text-lt-grey sm:inline">{r.card_code}</code>}
            </li>
          ))}
        </ul>
      )}
      {list.length > 0 && (
        <div className="mt-3 flex items-center justify-between text-xs text-lt-grey">
          <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => onPage(page - 1)}>{t('lottery_prev_page')}</Button>
          <span>{page}</span>
          <Button size="sm" variant="outline" disabled={!hasMore} onClick={() => onPage(page + 1)}>{t('lottery_next_page')}</Button>
        </div>
      )}
    </Modal>
  );
}

/** 奖品池网格（抽奖专页左栏；概率权重不下发，仅展示名称/类型/数额/库存） */
export function LotteryPrizePool({ prizes }: { prizes: LotteryPrizeDTO[] }) {
  const t = useT();
  if (prizes.length === 0) return null;
  return (
    <section className="zh-card mb-4">
      <div className="zh-card-header flex items-center px-4 py-3 text-sm font-medium">
        <Icon name="ticket" className="mr-2 size-4 text-brand" />
        {t('lottery_prize_pool')}
        <span className="ml-auto text-xs font-normal text-lt-grey">{prizes.length}</span>
      </div>
      <div className="grid grid-cols-2 gap-3 p-4 sm:grid-cols-3 xl:grid-cols-4">
        {prizes.map((p) => {
          const soldOut = p.stock === 0;
          const typeLabel = t(PRIZE_TYPE_KEY[p.reward_type] ?? 'lottery_type_none');
          return (
            <div
              key={p.id}
              className={`rounded-xl border border-zh-line bg-card p-3 transition-all duration-200 hover:-translate-y-0.5 hover:border-amber-300/70 hover:shadow-[0_12px_26px_-14px_rgba(245,158,11,0.55)] ${soldOut ? 'opacity-55' : ''}`}
            >
              <div className="flex items-center gap-2.5">
                <span
                  className="grid size-9 shrink-0 place-items-center rounded-full"
                  style={{ backgroundColor: `${prizeDot(p.reward_type)}1f`, color: prizeDot(p.reward_type) }}
                >
                  <Icon name={prizeIcon(p.reward_type)} className="size-5" />
                </span>
                <span className="min-w-0 flex-1 truncate text-[13px] font-bold text-foreground" title={p.name}>
                  {p.name}
                </span>
              </div>
              <p
                className="mt-2 truncate text-[15px] font-black"
                style={{ color: prizeDot(p.reward_type) }}
                title={lotteryRewardText(t, p)}
              >
                {lotteryRewardText(t, p)}
              </p>
              <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-lt-grey">
                <span className="shrink-0">{typeLabel}</span>
                {p.stock >= 0 && (
                  <span className="inline-flex shrink-0 items-center gap-1 tabular-nums">
                    <Icon name="database" className="size-3" />
                    {p.stock}
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

/** 公开大奖捷报横幅（v23；v24 全发奖类型，金额/颜色按奖励类型格式化）：转盘下方主区，达标中奖上榜；空态鼓励参与抽奖 */
export function LotteryBigWinBoard() {
  const t = useT();
  const q = useQuery({ queryKey: ['lottery-big-wins'], queryFn: getLotteryBigWins, staleTime: 30_000 });
  const list: LotteryBigWinDTO[] = q.data?.list ?? [];

  return (
    <section className="zh-card mb-4">
      <div className="zh-card-header flex items-center px-4 py-3 text-sm font-medium">
        <Icon name="trophy" className="mr-2 size-4 text-amber-500" />
        {t('lottery_big_win_title')}
      </div>
      {q.isLoading ? (
        <p className="px-4 pb-4 text-center text-xs text-lt-grey">{t('lottery_loading')}</p>
      ) : list.length === 0 ? (
        <p className="px-4 pb-4 text-center text-xs text-lt-grey">{t('lottery_big_win_empty')}</p>
      ) : (
        <ul className="divide-y divide-zh-line px-4">
          {list.map((w) => (
            <li key={w.id} className="flex items-center gap-3 py-2.5 text-xs">
              <Link to={`/user/${w.uid}`} className="shrink-0" tabIndex={-1} aria-label={w.username}>
                <Avatar uid={w.uid} avatar={w.avatar} username={w.username} size={1} />
              </Link>
              <span className="min-w-0 flex-1 truncate">
                <Link to={`/user/${w.uid}`} className="font-bold text-foreground">
                  {w.username || `UID ${w.uid}`}
                </Link>
                <span className="mx-1.5 text-lt-grey" title={w.prize_name}>{w.prize_name}</span>
              </span>
              <span className="shrink-0 font-black tabular-nums" style={{ color: prizeDot(w.reward_type) }}>
                {lotteryRewardText(t, { reward_type: w.reward_type, amount: w.reward_amount })}
              </span>
              <span className="shrink-0 text-lt-grey">{fmtDate(w.create_date)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
