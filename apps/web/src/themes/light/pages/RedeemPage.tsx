/**
 * 兑换中心（v8，/redeem）：
 *  - 聚合卡密兑换 POST /api/redeem-code：金币卡 → 等额金币；VIP 卡 → 建单并履约开通 VIP；
 *  - 金币购买 VIP POST /api/vip/buy-with-gold：仅展示 gold_price>0 的套餐，二次确认后扣金币并履约；
 *  - 人民币套餐仍走原 /vip 收银台（本页保留入口，不破坏既有转化链路）。
 * 未登录点击兑换/购买 → 弹登录框（两个写接口均需登录）。
 */
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { buyVipWithGold, fetchVipPlans, redeemCode, type VipPlan } from '../../../lib/api';
import { apiErrorMessage } from '../../../lib/errors';
import { useAuth } from '../../../store/auth';
import { useAuthModal } from '../../../store/authModal';
import { useT } from '../../../lib/i18n';
import { Breadcrumb, Button, Card, inputCls } from '../../../components/ui';
import { Icon } from '../../../components/icons';

interface Msg {
  tone: 'ok' | 'err';
  text: string;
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

  const msgCls = (tone: Msg['tone']): string =>
    tone === 'ok'
      ? 'rounded border border-brand/30 bg-brand/10 px-3 py-2 text-sm text-brand'
      : 'rounded border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive';

  return (
    <div className="space-y-4">
      <Breadcrumb items={[{ text: t('home'), to: '/' }, { text: t('redeem_title') }]} />

      {/* 聚合兑换：金币卡 / VIP 卡 */}
      <Card header={<span className="font-bold">{t('redeem_title')}</span>}>
        <p className="mb-3 text-sm text-muted-foreground">{t('redeem_subtitle')}</p>
        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            className={inputCls}
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder={t('redeem_code_placeholder')}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void onRedeem();
            }}
          />
          <Button loading={redeeming} loadingText={t('order_loading')} onClick={() => void onRedeem()}>
            <Icon name="gem" className="size-4" />
            {t('redeem_submit')}
          </Button>
        </div>
        {msg && <p className={`mt-3 ${msgCls(msg.tone)}`}>{msg.text}</p>}
        <p className="mt-3 text-xs text-muted-foreground">{t('redeem_gold_card_hint')}</p>
      </Card>

      {/* 金币购买 VIP */}
      <Card header={<span className="font-bold">{t('redeem_gold_buy_title')}</span>}>
        <div className="mb-3 flex items-center justify-between">
          <span className="text-sm text-muted-foreground">{t('redeem_gold_balance')}</span>
          <span className="text-lg font-bold tabular-nums text-brand">{golds}</span>
        </div>
        {buyMsg && <p className={`mb-3 ${msgCls(buyMsg.tone)}`}>{buyMsg.text}</p>}
        {plansQ.isLoading && <p className="py-4 text-center text-sm text-muted-foreground">{t('order_loading')}</p>}
        {!plansQ.isLoading && goldPlans.length === 0 && (
          <p className="py-4 text-center text-sm text-muted-foreground">{t('redeem_gold_none')}</p>
        )}
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {goldPlans.map((p) => (
            <div key={p.id} className="rounded border border-border p-5">
              <div className="flex items-center gap-2">
                <Icon name="gem" className="size-5 text-brand" />
                <p className="font-bold">{p.name}</p>
              </div>
              <p className="mt-2 text-sm text-muted-foreground">{t('redeem_plan_days', { days: p.duration_days })}</p>
              <p className="mt-3 text-2xl font-bold tabular-nums">
                {p.gold_price} <span className="text-sm font-normal">{t('redeem_gold_unit')}</span>
              </p>
              <Button block className="mt-4" loading={busyPlanId === p.id} loadingText={t('order_loading')} onClick={() => void onBuyGold(p)}>
                {t('redeem_gold_buy_btn', { price: p.gold_price })}
              </Button>
            </div>
          ))}
        </div>
      </Card>

      {/* 人民币套餐入口（保留原 /vip 收银台） */}
      <Card>
        <Link to="/vip" className="inline-flex items-center gap-1.5 text-sm text-brand hover:underline">
          <Icon name="gem" className="size-4" />
          {t('redeem_rmb_entry')}
        </Link>
      </Card>
    </div>
  );
}
