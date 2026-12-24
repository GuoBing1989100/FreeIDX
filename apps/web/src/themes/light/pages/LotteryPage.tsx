/**
 * 抽奖独立专页（v19，路由 /lottery）。
 * 与发现页同构的 light 骨架（左主区 + 285px 右栏）：主视觉复用 LotteryWheel 深色霓虹转盘，
 * 下方为奖品池网格；右栏为「我的中奖记录」入口 / 热门版块 / 活跃榜，保持站内一致的饱满度。
 * 活动停用（config.enabled=0）时转盘组件自身不渲染，本页给出友好占位；时间窗关闭由转盘内横幅提示。
 * 概率只在服务端按 weight 归一随机，前端不持有权重。
 */
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import { getLotteryState } from '../../../lib/lottery';
import { useAuth } from '../../../store/auth';
import { useForumName, useT } from '../../../lib/i18n';
import { Icon } from '../../../components/icons';
import { CardTitle, LinkButton, SidePanel } from '../../../components/ui';
import { PageLoading } from '../../../components/PageLoading';
import { LotteryBigWinBoard, LotteryWheel, LotteryPrizePool, LotteryRecordsModal } from './LotteryWheel';
import { UserRankCard } from './DiscoveryPage';

/** 右栏：我的中奖记录入口 + 热门版块 + 活跃榜（与发现页右栏同一套卡片/榜单） */
function LotterySide({ showRecords }: { showRecords: boolean }) {
  const t = useT();
  const navigate = useNavigate();
  const me = useAuth((s) => s.me);
  const forumlist = useAuth((s) => s.forumlist);
  const fname = useForumName();
  const [recordsOpen, setRecordsOpen] = useState(false);
  const [recordsPage, setRecordsPage] = useState(1);

  const hotForums = useMemo(
    () => [...forumlist].sort((a, b) => b.threads - a.threads).slice(0, 6),
    [forumlist],
  );

  const openRecords = () => {
    if (!me) {
      navigate('/login');
      return;
    }
    setRecordsPage(1);
    setRecordsOpen(true);
  };

  return (
    <aside className="hidden w-[285px] shrink-0 self-start lg:block">
      {showRecords && (
        <SidePanel pad="p-4">
          <CardTitle>
            <Icon name="clock" className="size-4 text-brand" />
            {t('lottery_my_records')}
          </CardTitle>
          <button
            type="button"
            onClick={openRecords}
            className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-md bg-brand/10 px-3 py-2 text-xs font-medium text-brand transition-colors hover:bg-brand/15"
          >
            <Icon name="ticket" className="size-3.5" />
            {t('lottery_my_records')}
          </button>
          {!me && <p className="mt-2 text-[11px] leading-4 text-lt-grey">{t('lottery_login_hint')}</p>}
        </SidePanel>
      )}

      <SidePanel pad="p-4">
        <CardTitle>
          <Icon name="flame" className="size-4 text-brand" />
          {t('hot_forums')}
        </CardTitle>
        <ul className="mt-2">
          {hotForums.map((f) => (
            <li key={f.fid} className="zh-rank-row flex items-center gap-2">
              <Link to={`/forum/${f.fid}`} className="flex min-w-0 flex-1 items-center gap-2">
                {f.iconUrl ? (
                  <img src={f.iconUrl} alt="" className="size-6 shrink-0 rounded-full object-contain" />
                ) : (
                  <span className="grid size-6 shrink-0 place-items-center rounded-full bg-lt-soft">
                    <Icon name="folder" className="size-3.5 text-zh-grey" />
                  </span>
                )}
                <span
                  className="min-w-0 truncate text-xs text-foreground"
                  style={f.nameColor ? { color: f.nameColor } : undefined}
                >
                  {fname(f)}
                </span>
              </Link>
              <span className="shrink-0 text-[12px] tabular-nums text-lt-grey">{f.threads}</span>
            </li>
          ))}
        </ul>
      </SidePanel>

      <UserRankCard type="active" title={t('active_rank')} icon="trending_up" />

      {recordsOpen && (
        <LotteryRecordsModal page={recordsPage} onPage={setRecordsPage} onClose={() => setRecordsOpen(false)} />
      )}
    </aside>
  );
}

/** 活动停用（后台 enabled=0）占位：转盘不渲染，给用户明确反馈与回流入口 */
function LotteryClosedCard() {
  const t = useT();
  return (
    <section className="zh-card flex flex-col items-center gap-3 px-6 py-16 text-center">
      <span className="grid size-16 place-items-center rounded-full bg-lt-soft">
        <Icon name="ticket" className="size-7 text-zh-grey" />
      </span>
      <h2 className="text-lg font-bold text-foreground">{t('lottery_closed')}</h2>
      <p className="max-w-md text-sm leading-6 text-lt-grey">{t('lottery_closed_hint')}</p>
      <div className="mt-2 flex flex-wrap justify-center gap-3">
        <LinkButton to="/" variant="primary">
          {t('back_to_home')}
        </LinkButton>
        <LinkButton to="/discovery" variant="outline">
          {t('discovery')}
        </LinkButton>
      </div>
    </section>
  );
}

export function LotteryPage() {
  const t = useT();
  /* 与 LotteryWheel 共用同一 queryKey，React Query 去重，不会重复请求 */
  const q = useQuery({ queryKey: ['lottery-state'], queryFn: getLotteryState, staleTime: 30_000 });

  if (q.isLoading) return <PageLoading />;
  const state = q.data;
  if (!state) {
    return (
      <section className="zh-card flex flex-col items-center gap-3 px-6 py-16 text-center">
        <Icon name="ticket" className="size-10 text-zh-grey" />
        <p className="text-sm text-lt-grey">{t('lottery_loading')}</p>
        <LinkButton to="/" variant="primary">
          {t('back_to_home')}
        </LinkButton>
      </section>
    );
  }

  const enabled = state.config?.enabled === 1;

  return (
    <div>
      {/* 主视觉：深色霓虹转盘横幅（抽奖 / 结果 / 我的记录弹窗均在组件内） */}
      <LotteryWheel />

      <div className="flex flex-col gap-4 lg:flex-row">
        <div className="min-w-0 flex-1">
          {enabled ? (
            <>
              <LotteryBigWinBoard />
              <LotteryPrizePool prizes={state.prizes} />
            </>
          ) : (
            <LotteryClosedCard />
          )}
        </div>
        <LotterySide showRecords={enabled} />
      </div>
    </div>
  );
}
