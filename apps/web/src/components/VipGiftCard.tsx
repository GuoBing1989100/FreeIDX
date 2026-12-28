/**
 * VIP 每日礼包卡：固定奖励经验+2、金币+2、狗币+0.01，每日一次。
 * 状态/领取走 GET/POST /api/me/vip-gift；未登录引导登录，非 VIP 引导开通。
 */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { getVipGift, claimVipGift } from '../lib/api';
import { apiErrorMessage } from '../lib/errors';
import { useAuth } from '../store/auth';
import { useAuthModal } from '../store/authModal';
import { useT } from '../lib/i18n';
import { Button, cx } from './ui';
import { Icon } from './icons';

export function VipGiftCard() {
  const t = useT();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const me = useAuth((s) => s.me);
  const refresh = useAuth((s) => s.refresh);
  const openAuth = useAuthModal((s) => s.openAuth);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const q = useQuery({
    queryKey: ['vip-gift'],
    queryFn: getVipGift,
    enabled: !!me,
    staleTime: 30_000,
  });

  const gift = q.data;
  const rewards = gift?.rewards;

  const claim = async () => {
    setBusy(true);
    setErr('');
    try {
      await claimVipGift();
      await qc.invalidateQueries({ queryKey: ['vip-gift'] });
      await refresh();
    } catch (e) {
      setErr(apiErrorMessage(e, t('operation_failed')));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mb-5 rounded-xl border border-[#f59e0b]/30 bg-gradient-to-br from-[#fbbf24]/10 to-transparent p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 font-bold text-[#b45309]">
            <Icon name="crown" className="size-5" />
            {t('vip_gift_title')}
          </div>
          <p className="mt-1 text-sm text-muted-foreground">{t('vip_gift_desc')}</p>
          {rewards && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              <span className="rounded-full bg-[#f59e0b]/10 px-2.5 py-1 text-xs text-[#b45309]">+{rewards.exp} {t('credits_experience')}</span>
              <span className="rounded-full bg-[#f59e0b]/10 px-2.5 py-1 text-xs text-[#b45309]">+{rewards.gold} {t('credits_gold')}</span>
              <span className="rounded-full bg-[#f59e0b]/10 px-2.5 py-1 text-xs text-[#b45309]">+{rewards.rmb} {t('credits_rmb')}</span>
            </div>
          )}
          {err && <p className="mt-1 text-xs text-destructive">{err}</p>}
        </div>
        {!me ? (
          <Button variant="outline" onClick={() => openAuth('login')}>{t('vip_gift_login')}</Button>
        ) : !gift?.isVip ? (
          <Button
            style={{ background: 'linear-gradient(135deg,#fbbf24,#f59e0b)' }}
            onClick={() => navigate('/vip')}
          >
            {t('vip_gift_open')}
          </Button>
        ) : (
          <Button
            loading={busy}
            disabled={gift.claimed}
            className={cx(gift.claimed && 'opacity-60')}
            style={{ background: 'linear-gradient(135deg,#fbbf24,#f59e0b)' }}
            onClick={() => void claim()}
          >
            {gift.claimed ? t('vip_gift_claimed') : t('vip_gift_claim')}
          </Button>
        )}
      </div>
    </div>
  );
}
