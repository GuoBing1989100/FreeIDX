/**
 * 帖子金币奖励公开记录（0043）：
 * 管理员通过「发放金币奖励」给主题作者发奖后，详情页正文上方醒目展示
 * 发放人头像/用户名、奖励金币数、备注与时间，所有进帖访客可见。
 * 数据来自 GET /api/threads/:tid 的 rewards 字段（无记录时返回 null，零残留）。
 */
import type { ThreadRewardView } from '@freeidx/shared';
import { Avatar } from './Avatar';
import { Icon } from './icons';
import { fmtDate } from '../lib/api';
import { useT } from '../lib/i18n';

export function ThreadRewards({ rewards }: { rewards?: ThreadRewardView[] }) {
  const t = useT();
  if (!rewards || rewards.length === 0) return null;
  return (
    <div
      className="mb-3 rounded-xl border p-3"
      style={{
        borderColor: 'rgba(217,119,6,0.38)',
        background: 'linear-gradient(135deg, rgba(232,163,23,0.13), rgba(232,163,23,0.04))',
      }}
    >
      <div className="mb-2 flex items-center gap-1.5 text-[13px] font-bold text-[#b8860b]">
        <Icon name="coins" className="size-4 shrink-0" />
        <span>{t('thread_reward_title')}</span>
        <span className="text-[11px] font-normal opacity-75">{t('thread_reward_hint')}</span>
      </div>
      <ul className="space-y-2">
        {rewards.map((r) => (
          <li key={r.rewardId} className="flex items-start gap-2.5 rounded-lg bg-card/80 px-2.5 py-2">
            <Avatar uid={r.uid} avatar={r.avatar} username={r.username} size={2} />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                <b className="font-semibold text-foreground">{r.username}</b>
                {r.bizKey ? (
                  <span className="inline-flex items-center rounded bg-[#e8a317]/15 px-1.5 py-0.5 text-[10px] font-bold text-[#b8860b]">
                    {t('tip_reward_badge')}
                  </span>
                ) : null}
                {Number(r.gold) > 0 && (
                  <span className="inline-flex items-center gap-0.5 font-bold text-[#e8a317]">
                    <Icon name="coins" className="size-3.5" />+{r.gold}
                  </span>
                )}
                <span className="text-lt-grey">{fmtDate(r.createDate)}</span>
              </div>
              {r.note && (
                <p className="mt-0.5 break-words text-xs leading-relaxed text-ink-soft">
                  <span className="text-lt-grey">{t('thread_reward_note')}：</span>
                  {r.note}
                </p>
              )}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
