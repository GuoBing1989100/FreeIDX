/**
 * 用户徽章（0042）：
 *  - UserBadge：单枚徽章（emoji 或图片图标 + 可选名称），彩色描边/柔光，所有人可见。
 *  - BadgeWall：个人主页徽章墙（图标 + 名称 + 档位 + 描述）。
 * 徽章数据来自 bootstrap me / /api/users/:uid / 帖子与楼层作者字段 badge。
 */
import type { BadgeView } from '@freeidx/shared';

/** 轻量 class 拼接（避免与 ui.tsx 形成循环依赖） */
const cx = (...parts: Array<string | false | null | undefined>): string => parts.filter(Boolean).join(' ');

/** 图标：http(s)、/files、/ 开头视为图片 URL，否则按 emoji/文本渲染 */
export function BadgeIcon({ icon, size }: { icon: string; size: number }) {
  const src = String(icon ?? '');
  if (/^https?:\/\//i.test(src) || src.startsWith('/')) {
    return (
      <img
        src={src}
        alt=""
        width={size}
        height={size}
        loading="lazy"
        className="shrink-0 rounded-[4px] object-cover"
        style={{ width: size, height: size }}
      />
    );
  }
  return (
    <span className="shrink-0 select-none" style={{ fontSize: Math.round(size * 0.92), lineHeight: 1 }}>
      {src || '🏅'}
    </span>
  );
}

const SIZE_DIM: Record<string, number> = { xs: 13, sm: 15, md: 18, lg: 26 };

export function UserBadge(props: {
  badge?: BadgeView | null;
  size?: 'xs' | 'sm' | 'md' | 'lg';
  /** 是否显示徽章名称（帖子/楼层作者旁默认只显图标，侧栏/主页显名称） */
  showName?: boolean;
  className?: string;
}) {
  const { badge, size = 'sm', showName = false, className } = props;
  if (!badge) return null;
  const dim = SIZE_DIM[size] ?? 15;
  const color = badge.color || '#f59e0b';
  return (
    <span
      className={cx(
        'inline-flex max-w-full items-center gap-1 rounded-full font-medium leading-none',
        showName ? 'px-1.5 py-[3px] text-[11px]' : 'p-[2px]',
        className,
      )}
      style={{
        color,
        backgroundColor: `${color}1a`,
        border: `1px solid ${color}66`,
        boxShadow: `0 0 8px ${color}33`,
      }}
      title={badge.description || badge.name}
      aria-label={badge.name}
    >
      <BadgeIcon icon={badge.icon} size={dim} />
      {showName && <span className="truncate whitespace-nowrap">{badge.name}</span>}
    </span>
  );
}

/** 徽章墙：个人主页展示该用户获得的全部徽章（按档位降序） */
export function BadgeWall({ badges, className }: { badges?: BadgeView[]; className?: string }) {
  if (!badges || badges.length === 0) return null;
  return (
    <div className={cx('flex flex-wrap gap-2', className)}>
      {badges.map((b) => {
        const color = b.color || '#f59e0b';
        return (
          <span
            key={b.badgeId}
            className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px] font-semibold"
            style={{
              color,
              backgroundColor: `${color}14`,
              border: `1px solid ${color}55`,
              boxShadow: `0 0 10px ${color}26`,
            }}
            title={b.description || b.name}
          >
            <BadgeIcon icon={b.icon} size={20} />
            <span className="flex flex-col leading-tight">
              <span className="whitespace-nowrap">{b.name}</span>
              <span className="text-[10px] font-normal opacity-70">Lv.{b.level}</span>
            </span>
          </span>
        );
      })}
    </div>
  );
}
