/**
 * 兑换中心（v8 上线，v9 视觉升级，/redeem）：
 *  - 聚合卡密兑换 POST /api/redeem-code：金币卡 → 等额金币；VIP 卡 → 建单并履约开通 VIP；
 *  - 金币购买 VIP POST /api/vip/buy-with-gold：仅展示 gold_price>0 的套餐，二次确认后扣金币并履约；
 *  - 人民币套餐仍走原 /vip 收银台（本页保留入口，不破坏既有转化链路）。
 * 未登录点击兑换/购买 → 弹登录框（两个写接口均需登录）。
 * v9：Hero 深色渐变主卡 + 金币 VIP 金色主题区 + 人民币横幅，纯展示层改造，接口与状态逻辑不变。
 * 配色用半透明主题色叠加，light / dark 两套模式下均保持对比度。
 */
import { useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { buyVipWithGold, fetchVipPlans, redeemCode, type VipPlan } from '../../../lib/api';
import { apiErrorMessage } from '../../../lib/errors';
import { useAuth } from '../../../store/auth';
import { useAuthModal } from '../../../store/authModal';
import { useT } from '../../../lib/i18n';
import { Breadcrumb } from '../../../components/ui';
import { Icon } from '../../../components/icons';
import { cx } from '../../../lib/cx';
import { fmtGold } from '../../../lib/currency';

interface Msg {
  tone: 'ok' | 'err';
  text: string;
}

/** 兑换/购买结果横幅（成功绿、失败红，浅色实底在 light/dark 下均清晰） */
function Banner({ tone, children }: { tone: Msg['tone']; children: ReactNode }) {
  const ok = tone === 'ok';
  return (
    <div
      role="alert"
      className={cx(
        'flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-sm leading-6',
        ok ? 'border-emerald-200 bg-emerald-50 text-emerald-700' : 'border-red-200 bg-red-50 text-red-600',
      )}
    >
      <Icon name={ok ? 'check' : 'warning_circle'} className="mt-0.5 size-4 shrink-0" />
      <span className="min-w-0 flex-1 break-words">{children}</span>
    </div>
  );
}

export function RedeemPage() {
  const t = useT();
  const me = useAuth((s) => s.me);
  const refresh = useAuth((s) => s.refresh);
  const openAuth = useAuthModal((s) => s.openAuth);

  const [code, setCode] = useState('');
  const [redeeming, setRedeeming] = useState(false);
  const [msg, setMsg] = useState<Msg | null>(null);
  const [busyPlanId, setBusyPlanId] = useState(0);
  const [buyMsg, setBuyMsg] = useState<Msg | null>(null);

  const plansQ = useQuery({ queryKey: ['vip-plans'], queryFn: fetchVipPlans });
  const goldPlans = (plansQ.data?.list ?? []).filter((p) => Number(p.gold_price ?? 0) > 0);
  const golds = Number(me?.golds ?? 0);

  const requireLogin = (): boolean => {
    if (me) return true;
    openAuth('login');
    return false;
  };

  const onRedeem = async () => {
    if (!requireLogin()) return;
    const c = code.trim();
    if (!c) {
      setMsg({ tone: 'err', text: t('redeem_code_placeholder') });
      return;
    }
    setRedeeming(true);
    setMsg(null);
    try {
      const r = await redeemCode(c);
      if (r.kind === 'gold') {
        setMsg({ tone: 'ok', text: t('redeem_success_gold', { amount: r.amount ?? 0, golds: r.golds ?? 0 }) });
      } else {
        setMsg({ tone: 'ok', text: t('redeem_success_vip', { name: r.plan_name ?? '' }) });
      }
      setCode('');
      await refresh();
    } catch (e) {
      setMsg({ tone: 'err', text: apiErrorMessage(e, t('operation_failed')) });
    } finally {
      setRedeeming(false);
    }
  };

  const onBuyGold = async (plan: VipPlan) => {
    if (!requireLogin()) return;
    const price = Number(plan.gold_price ?? 0);
    // 金币扣除不可撤销，必须二次确认（防止误点/双击）
    if (!window.confirm(t('redeem_gold_confirm', { price, name: plan.name }))) return;
    setBusyPlanId(plan.id);
    setBuyMsg(null);
    try {
      const r = await buyVipWithGold(plan.id);
      setBuyMsg({ tone: 'ok', text: t('redeem_gold_success', { name: plan.name, golds: r.golds }) });
      await refresh();
    } catch (e) {
      setBuyMsg({ tone: 'err', text: apiErrorMessage(e, t('operation_failed')) });
    } finally {
      setBusyPlanId(0);
    }
  };

  return (
    <div className="space-y-5">
      <Breadcrumb items={[{ text: t('home'), to: '/' }, { text: t('redeem_title') }]} />

      {/* Hero：聚合卡密兑换（金币卡 / VIP 卡） */}
      <section className="relative overflow-hidden rounded-2xl border border-white/10 bg-gradient-to-br from-[#0b1220] via-[#151a3d] to-[#221647] p-6 shadow-[0_24px_60px_-28px_rgba(20,22,60,0.85)] sm:p-8">
        {/* 氛围光斑 + 细网格 */}
        <div aria-hidden="true" className="pointer-events-none absolute -right-24 -top-28 size-80 rounded-full bg-amber-400/20 blur-3xl" />
        <div aria-hidden="true" className="pointer-events-none absolute -bottom-32 -left-20 size-80 rounded-full bg-sky-500/20 blur-3xl" />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 opacity-[0.13]"
          style={{
            backgroundImage: 'radial-gradient(circle at 1px 1px, rgba(255,255,255,0.7) 1px, transparent 0)',
            backgroundSize: '22px 22px',
          }}
        />

        <div className="relative grid items-center gap-7 lg:grid-cols-[minmax(0,1fr)_240px]">
          <div className="min-w-0">
            <h1 className="text-2xl font-bold tracking-tight text-white sm:text-[28px]">{t('redeem_title')}</h1>
            <p className="mt-2.5 max-w-xl text-[13px] leading-6 text-slate-300/90">{t('redeem_subtitle')}</p>

            <div className="mt-5 flex flex-col gap-3 sm:flex-row">
              <div className="relative min-w-0 flex-1">
                <Icon name="ticket" className="pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
                <input
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void onRedeem();
                  }}
                  placeholder={t('redeem_code_placeholder')}
                  className="h-12 w-full rounded-xl border border-white/15 bg-white/10 pl-11 pr-4 text-sm text-white outline-none backdrop-blur transition placeholder:text-slate-400 focus:border-amber-300/60 focus:bg-white/15 focus:ring-4 focus:ring-amber-300/15"
                />
              </div>
              <button
                type="button"
                onClick={() => void onRedeem()}
                disabled={redeeming}
                className="inline-flex h-12 w-full shrink-0 items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-amber-300 to-yellow-500 px-7 text-sm font-bold text-[#3a2a00] shadow-lg shadow-amber-500/25 transition hover:brightness-105 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto"
              >
                {redeeming ? <Icon name="refresh" className="size-4 animate-spin" /> : <Icon name="gem" className="size-4" />}
                {redeeming ? t('order_loading') : t('redeem_submit')}
              </button>
            </div>

            {msg && (
              <div className="mt-3">
                <Banner tone={msg.tone}>{msg.text}</Banner>
              </div>
            )}

            <p className="mt-3.5 flex items-center gap-1.5 text-xs text-slate-400">
              <Icon name="shield" className="size-3.5 shrink-0 text-amber-300/80" />
              {t('redeem_gold_card_hint')}
            </p>
          </div>

          {/* 右侧装饰：金币 + 卡密 / 皇冠（仅桌面端） */}
          <div className="relative hidden items-center justify-center lg:flex" aria-hidden="true">
            <div className="relative grid place-items-center">
              <div className="absolute size-40 rounded-full bg-amber-400/20 blur-3xl" />
              <div className="relative grid size-32 place-items-center rounded-[28px] border border-amber-200/25 bg-gradient-to-br from-white/15 to-white/5 shadow-2xl backdrop-blur-md">
                <Icon name="coins" className="size-16 text-amber-300 drop-shadow-[0_0_14px_rgba(251,191,36,0.55)]" />
              </div>
              <div className="absolute -right-7 -top-5 grid size-12 place-items-center rounded-2xl border border-white/15 bg-white/10 backdrop-blur-md">
                <Icon name="ticket" className="size-6 text-sky-300" />
              </div>
              <div className="absolute -bottom-5 -left-7 grid size-12 place-items-center rounded-2xl border border-white/15 bg-white/10 backdrop-blur-md">
                <Icon name="crown" className="size-6 text-amber-300" />
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 金币购买 VIP */}
      <section className="overflow-hidden rounded-2xl border border-border bg-card shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-gradient-to-r from-amber-400/20 via-amber-300/5 to-transparent px-5 py-4 sm:px-6">
          <div className="flex items-center gap-3">
            <span className="grid size-10 place-items-center rounded-xl bg-gradient-to-br from-amber-400 to-yellow-500 text-white shadow-md shadow-amber-500/30">
              <Icon name="crown" className="size-5" />
            </span>
            <h2 className="text-base font-bold text-foreground">{t('redeem_gold_buy_title')}</h2>
          </div>
          <div className="flex items-center gap-2 rounded-full border border-amber-400/30 bg-amber-400/10 px-4 py-1.5">
            <Icon name="coins" className="size-4 text-amber-500" />
            <span className="text-xs text-amber-700/90 dark:text-amber-300/80">{t('redeem_gold_balance')}</span>
            <b className="text-base font-extrabold tabular-nums text-amber-600 dark:text-amber-300">{fmtGold(golds)}</b>
          </div>
        </div>

        <div className="p-5 sm:p-6">
          {buyMsg && (
            <div className="mb-4">
              <Banner tone={buyMsg.tone}>{buyMsg.text}</Banner>
            </div>
          )}

          {plansQ.isLoading && (
            <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
              <Icon name="refresh" className="size-4 animate-spin" />
              {t('order_loading')}
            </div>
          )}

          {!plansQ.isLoading && goldPlans.length === 0 && (
            <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-amber-400/30 bg-amber-400/10 px-6 py-10 text-center">
              <span className="grid size-14 place-items-center rounded-2xl bg-amber-400/15 text-amber-600 dark:text-amber-300">
                <Icon name="crown" className="size-7" />
              </span>
              <p className="mt-3 text-sm font-medium text-muted-foreground">{t('redeem_gold_none')}</p>
            </div>
          )}

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {goldPlans.map((p) => {
              const busy = busyPlanId === p.id;
              return (
                <div
                  key={p.id}
                  className="group relative flex flex-col overflow-hidden rounded-xl border border-border bg-gradient-to-b from-card to-amber-400/10 p-5 transition-all duration-200 hover:-translate-y-1 hover:border-amber-400/50 hover:shadow-[0_18px_40px_-18px_rgba(217,160,30,0.55)]"
                >
                  <div className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-amber-300 via-yellow-400 to-amber-300" />
                  <div className="flex items-center gap-2.5">
                    <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-amber-400/15 text-amber-600 dark:text-amber-300">
                      <Icon name="crown" className="size-5" />
                    </span>
                    <div className="min-w-0">
                      <p className="truncate font-bold text-foreground">{p.name}</p>
                      <p className="mt-0.5 text-xs text-muted-foreground">{t('redeem_plan_days', { days: p.duration_days })}</p>
                    </div>
                  </div>
                  <div className="mt-4 flex items-end gap-1.5">
                    <span className="text-[32px] font-extrabold leading-none tabular-nums text-amber-600 dark:text-amber-300">{p.gold_price}</span>
                    <span className="pb-0.5 text-sm font-medium text-amber-700/80 dark:text-amber-300/70">{t('redeem_gold_unit')}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void onBuyGold(p)}
                    disabled={busy}
                    className="mt-4 inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-lg bg-gradient-to-r from-amber-400 to-yellow-500 text-sm font-bold text-[#3a2a00] shadow-md shadow-amber-500/25 transition hover:brightness-105 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {busy ? <Icon name="refresh" className="size-4 animate-spin" /> : <Icon name="gem" className="size-4" />}
                    {busy ? t('order_loading') : t('redeem_gold_buy_btn', { price: p.gold_price })}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* 人民币套餐入口（保留原 /vip 收银台） */}
      <Link
        to="/vip"
        className="group flex items-center justify-between gap-4 overflow-hidden rounded-2xl border border-brand/25 bg-brand/[0.07] px-5 py-4 transition hover:border-brand/45 hover:bg-brand/[0.1] hover:shadow-[0_14px_34px_-18px_rgba(64,158,255,0.55)] sm:px-6"
      >
        <div className="flex min-w-0 items-center gap-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-brand/10 text-brand">
            <Icon name="credit_card" className="size-5" />
          </span>
          <span className="truncate text-sm font-bold text-foreground">{t('redeem_rmb_entry')}</span>
        </div>
        <span className="inline-flex shrink-0 items-center gap-1 text-sm font-medium text-brand transition-transform duration-200 group-hover:translate-x-1">
          <Icon name="arrow_right" className="size-4" />
        </span>
      </Link>
    </div>
  );
}
