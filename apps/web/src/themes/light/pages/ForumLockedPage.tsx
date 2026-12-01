/**
 * 「看得到、进不去」的版块落地页（0039 show_locked）。
 *
 * 版块在导航里照常显示（bootstrap 下发 locked=1 的入口占位），点进来后版块页接口按
 * allowread 返回 NO_PERMISSION —— 这里不再是一行红字，而是完整的解释页：
 * 「此版块仅对会员开放 / 你还不是 VIP，无法进入该版块」+ 返回首页 / 了解会员。
 *
 * 为什么要单独一页：直接报错会让人以为是站点坏了；整块隐藏又会让版块"消失"，
 * 站长没法把 VIP 权益展示出来。这一页就是"门"。
 */
import { Link } from 'react-router';
import { useT } from '../../../lib/i18n';
import { Icon } from '../../../components/icons';

export function ForumLockedPage({ name, iconUrl, color }: { name: string; iconUrl?: string; color?: string }) {
  const t = useT();
  return (
    <div className="zh-card mx-auto my-6 max-w-[520px] px-6 py-10 text-center">
      <div className="mx-auto mb-5 flex size-20 items-center justify-center rounded-full bg-lt-soft">
        {iconUrl ? (
          <img src={iconUrl} alt="" className="size-12 rounded-full object-contain opacity-60" />
        ) : (
          <Icon name="lock" className="size-8 text-zh-grey" />
        )}
      </div>
      <div className="mb-2 flex items-center justify-center gap-1.5 text-xs text-lt-grey">
        <Icon name="lock" className="size-3.5" />
        {t('forum_locked_kicker')}
      </div>
      <h1 className="text-lg font-medium">
        <span style={color ? { color } : undefined}>{name}</span>
      </h1>
      <p className="mx-auto mt-3 max-w-[380px] text-sm leading-[1.9] text-zh-grey">{t('forum_locked_desc')}</p>
      <div className="mt-7 flex flex-wrap items-center justify-center gap-2">
        <Link
          to="/"
          className="inline-flex h-9 items-center rounded-[5px] border border-zh-line px-4 text-sm text-foreground transition-colors hover:bg-lt-hover"
        >
          {t('forum_locked_back')}
        </Link>
        <Link
          to="/vip"
          className="inline-flex h-9 items-center rounded-[5px] bg-brand px-4 text-sm font-medium text-white transition-colors hover:bg-brand-hover"
        >
          {t('forum_locked_vip')}
        </Link>
      </div>
    </div>
  );
}
