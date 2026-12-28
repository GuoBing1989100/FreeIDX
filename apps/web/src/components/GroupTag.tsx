/**
 * 用户组身份标签：VIP（gid=106）走土豪金渐变胶囊 + 皇冠角标；其余组沿用调用方原色。
 * 列表/楼层随行只下发 gid（组名文字缺省），VIP 标签固定用「VIP」文案；个人主页等带组名处传入 groupName。
 */
import { GroupId } from '@freeidx/shared';
import { cx } from '../lib/cx';
import { Icon } from './icons';
import { useT } from '../lib/i18n';

/** 是否 VIP 组（gid=106）；缺省 gid 视为非 VIP */
export const isVipGroup = (gid?: number): boolean => gid === GroupId.VIP;

/** VIP 昵称金色（深棕金，浅底上可读） */
export const vipNameClass = (gid?: number): string =>
  isVipGroup(gid) ? 'text-[#b45309]' : '';

export function GroupTag({
  gid,
  groupName,
  className,
  title,
}: {
  gid?: number;
  groupName?: string;
  className?: string;
  title?: string;
}) {
  const t = useT();
  const vip = isVipGroup(gid);
  if (!vip && !groupName) return null;
  const label = vip ? groupName ?? t('vip_tag') : groupName ?? '';
  if (vip) {
    return (
      <span
        className={cx(
          'inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-[12px] font-bold leading-none text-white',
          className,
        )}
        style={{
          background: 'linear-gradient(135deg,#fbbf24,#f59e0b)',
          boxShadow: '0 0 8px rgba(245,158,11,0.45)',
        }}
        title={title ?? label}
      >
        <Icon name="crown" className="size-3" />
        {label}
      </span>
    );
  }
  return (
    <span
      className={cx(
        'inline-flex rounded-full px-2 py-0.5 text-[12px] leading-none text-white',
        className ?? 'bg-info',
      )}
    >
      {label}
    </span>
  );
}
