/**
 * 用户徽章（0042）：
 *  - UserBadge：单枚徽章（emoji 或图片图标 + 可选名称），彩色描边/柔光，所有人可见。
 *  - BadgeWall：个人主页徽章墙（图标 + 名称 + 档位 + 描述）。
 * 徽章数据来自 bootstrap me / /api/users/:uid / 帖子与楼层作者字段 badge。
 */
import type { BadgeProgress, BadgeView, MedalProgress } from '@freeidx/shared';
import { useT } from '../lib/i18n';
import { fmtGold } from '../lib/currency';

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

/** 军职勋章大卡：当前最高勋章 + 下一级金币进度，侧栏/详情作者卡醒目展示 */
export function MedalCard({ medal, progress }: { medal?: BadgeView | null; progress?: MedalProgress | null }) {
  const t = useT();
  if (!medal) return null;
  const color = medal.color || '#f59e0b';
  const next = progress?.next ?? null;
  const pct = next && progress && next.needGold > 0
    ? Math.max(2, Math.min(100, Math.round((progress.currentGold / next.needGold) * 100)))
    : 100;
  return (
    <div
      className="mt-2 w-full rounded-xl border px-3 py-2.5"
      style={{
        borderColor: `${color}66`,
        background: `linear-gradient(135deg, ${color}26, ${color}0a)`,
        boxShadow: `0 0 18px ${color}2e inset`,
      }}
    >
      <div className="flex items-center gap-2.5">
        <span
          className="grid size-11 shrink-0 place-items-center rounded-full bg-card/85"
          style={{ boxShadow: `0 0 16px ${color}88`, border: `1px solid ${color}88` }}
        >
          <BadgeIcon icon={medal.icon} size={30} />
        </span>
        <span className="min-w-0 flex-1 text-left">
          <span className="flex items-center gap-1.5">
            <b className="truncate text-[13px] font-bold" style={{ color }}>{medal.name}</b>
            <span
              className="shrink-0 rounded px-1 py-px text-[10px] font-bold leading-tight text-white"
              style={{ backgroundColor: color }}
            >
              {t('medal_rank_tag', { level: medal.level })}
            </span>
          </span>
          <span className="mt-0.5 block truncate text-[10px] text-muted-foreground">
            {medal.description || t('medal_current')}
          </span>
        </span>
      </div>
      {next && progress ? (
        <div className="mt-2">
          <div className="mb-1 flex items-center justify-between gap-1 text-[10px] text-muted-foreground">
            <span className="truncate">{t('medal_next_label', { name: next.name })}</span>
            <span className="shrink-0 tabular-nums">{t('medal_need_gold', { n: progress.needGold })}</span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-[#e9ecef]">
            <div
              className="h-full rounded-full"
              style={{ width: `${pct}%`, background: `linear-gradient(90deg, ${color}, #fbbf24)` }}
            />
          </div>
        </div>
      ) : (
        <div className="mt-1.5 text-right text-[10px] font-semibold" style={{ color }}>
          {t('medal_max')}
        </div>
      )}
    </div>
  );
}

/** 个人主页勋章墙：全部军职勋章（金币链） */
export function MedalWall({ medals }: { medals?: BadgeView[] }) {
  const t = useT();
  if (!medals || medals.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-2">
      {medals.map((m) => {
        const color = m.color || '#f59e0b';
        return (
          <span
            key={m.badgeId}
            className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px] font-semibold"
            style={{
              color,
              background: `linear-gradient(135deg, ${color}22, ${color}08)`,
              border: `1px solid ${color}66`,
              boxShadow: `0 0 12px ${color}33`,
            }}
            title={m.description || m.name}
          >
            <BadgeIcon icon={m.icon} size={20} />
            <span className="flex flex-col leading-tight">
              <span className="whitespace-nowrap">{m.name}</span>
              <span className="text-[10px] font-normal opacity-70">{t('medal_rank_tag', { level: m.level })}</span>
            </span>
          </span>
        );
      })}
    </div>
  );
}

/** 帖内作者行军职小章：发光胶囊（图标+名称），桌面/移动作者行共用，点击可进个人页 */
export function MedalPill({ medal, size = 'xs' }: { medal?: BadgeView | null; size?: 'xs' | 'sm' }) {
  const t = useT();
  if (!medal) return null;
  const color = medal.color || '#f59e0b';
  return (
    <span
      className="inline-flex max-w-full items-center gap-0.5 rounded-full border px-1.5 py-px font-bold leading-tight"
      style={{
        color,
        borderColor: `${color}99`,
        background: `linear-gradient(135deg, ${color}26, ${color}0a)`,
        boxShadow: `0 0 8px ${color}33`,
        fontSize: size === 'xs' ? 10 : 11,
      }}
      title={`${medal.name} · ${t('medal_rank_tag', { level: medal.level })}`}
    >
      <BadgeIcon icon={medal.icon} size={size === 'xs' ? 12 : 14} />
      <span className="truncate">{medal.name}</span>
    </span>
  );
}

/** 详情页右侧作者卡：经验徽章 + 军职勋章 + 金币/积分 + 经验进度（紧凑，285px 侧栏） */
export function AuthorBadgePanel(props: {
  topBadge?: BadgeView | null;
  badgeProgress?: BadgeProgress | null;
  topMedal?: BadgeView | null;
  medalProgress?: MedalProgress | null;
  golds?: number;
  credits?: number;
}) {
  const t = useT();
  const { topBadge, badgeProgress: bp, topMedal, medalProgress, golds = 0, credits = 0 } = props;
  const expPct = bp?.next
    ? Math.max(2, Math.min(100, Math.round((bp.currentExp / bp.next.needExp) * 100)))
    : 100;
  return (
    <div className="mt-3 space-y-2 border-t border-zh-line pt-3">
      {topBadge && (
        <div
          className="flex items-center justify-center gap-2 rounded-lg border px-2 py-1.5"
          style={{
            borderColor: `${topBadge.color}55`,
            background: `linear-gradient(135deg, ${topBadge.color}1a, ${topBadge.color}06)`,
          }}
        >
          <BadgeIcon icon={topBadge.icon} size={22} />
          <b className="truncate text-[12px] font-bold" style={{ color: topBadge.color }}>{topBadge.name}</b>
          <span
            className="shrink-0 rounded px-1 py-px text-[10px] font-bold text-white"
            style={{ backgroundColor: topBadge.color }}
          >
            Lv.{topBadge.level}
          </span>
        </div>
      )}
      <MedalCard medal={topMedal} progress={medalProgress} />
      <div className="grid grid-cols-2 gap-1.5">
        <div className="flex items-center justify-center gap-1 rounded-md bg-zh-stat-bg px-1.5 py-1.5">
          <span className="text-[11px] text-muted-foreground">{t('credits_gold')}</span>
          <b className="text-[13px] font-semibold tabular-nums text-foreground">{fmtGold(golds)}</b>
        </div>
        <div className="flex items-center justify-center gap-1 rounded-md bg-zh-stat-bg px-1.5 py-1.5">
          <span className="text-[11px] text-muted-foreground">{t('credits_label')}</span>
          <b className="text-[13px] font-semibold tabular-nums text-foreground">{credits}</b>
        </div>
      </div>
      {bp && (
        <div>
          <div className="mb-1 flex items-center justify-between gap-1 text-[10px] text-muted-foreground">
            <span className="tabular-nums">{t('credits_label')} {credits}</span>
            {bp.next ? (
              <span className="truncate">{t('badge_next_hint', { n: bp.needExp, name: bp.next.name })}</span>
            ) : (
              <span>{t('badge_max_level')}</span>
            )}
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-[#e9ecef]">
            <div
              className="h-full rounded-full"
              style={{ width: `${bp.next ? expPct : 100}%`, backgroundColor: topBadge?.color || '#409EFF' }}
            />
          </div>
        </div>
      )}
    </div>
  );
}
