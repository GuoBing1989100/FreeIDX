/**
 * 抽奖轮盘管理（v16，0048，独立侧栏菜单 /admin/lottery）。
 * 三块：活动配置（开关 / 开放模式 / 每日次数 / 消耗 / 时间窗 / 文案）、
 *       奖品 CRUD（权重概率 / 库存 / 金币卡面额白名单）、全部中奖记录（筛选 + 分页）。
 * 概率仅服务端按 weight 归一随机；金币卡中奖即生成 status=0 卡密，用户自行到 /redeem 兑换。
 */
import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createAdminLotteryPrize,
  deleteAdminLotteryPrize,
  getAdminLotteryConfig,
  getAdminLotteryPrizes,
  getAdminLotteryRecords,
  saveAdminLotteryConfig,
  updateAdminLotteryPrize,
} from '../api';
import type { AdminLotteryConfig, AdminLotteryPrize, AdminLotteryRecord } from '../types';
import { useAdminT } from '../t';
import { useAdminAction } from '../use-action';
import { fmtDate } from '../../lib/api';
import { apiErrorMessage } from '../../lib/errors';
import { Icon } from '../../components/icons';
import {
  AdminCursorPager,
  Alert,
  Badge,
  Button,
  Card,
  ErrorState,
  Field,
  Input,
  Modal,
  PageTitle,
  Select,
  SubmitRow,
  Switch,
  Table,
  Toast as ToastView,
  useToast,
} from '../ui';

const REC_SIZE = 50;

/* ---------------- 时间字段转换（每日时段秒 ↔ HH:MM；限时 unix 秒 ↔ datetime-local） ---------------- */
const hhmmToSec = (v: string): number => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(v.trim());
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 : 0;
};
const secToHhmm = (s: number): string => {
  if (s >= 86400) return '23:59';
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
};
const dtToSec = (v: string): number => (v ? Math.floor(new Date(v).getTime() / 1000) : 0);
const secToDt = (s: number): string => {
  if (!s) return '';
  const d = new Date(s * 1000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};

interface CfgForm {
  enabled: string;
  mode: string;
  daily_limit: string;
  cost_credit_type: string;
  cost_amount: string;
  daily_start: string;
  daily_end: string;
  start_at: string;
  end_at: string;
  title: string;
  subtitle: string;
  big_win_threshold: string;
  big_win_limit: string;
}
const emptyCfgForm = (): CfgForm => ({
  enabled: '0', mode: '0', daily_limit: '1', cost_credit_type: '2', cost_amount: '0',
  daily_start: '00:00', daily_end: '23:59', start_at: '', end_at: '', title: '', subtitle: '',
  big_win_threshold: '50', big_win_limit: '10',
});
const formFromConfig = (c: AdminLotteryConfig): CfgForm => ({
  enabled: c.enabled === 1 ? '1' : '0',
  mode: String(c.mode),
  daily_limit: String(c.daily_limit),
  cost_credit_type: String(c.cost_credit_type),
  cost_amount: String(c.cost_amount),
  daily_start: secToHhmm(c.daily_start),
  daily_end: secToHhmm(c.daily_end),
  start_at: secToDt(c.start_at),
  end_at: secToDt(c.end_at),
  title: c.title,
  subtitle: c.subtitle,
  big_win_threshold: String(c.big_win_threshold ?? 50),
  big_win_limit: String(c.big_win_limit ?? 10),
});

interface PrizeForm {
  name: string;
  reward_type: string;
  amount: string;
  weight: string;
  icon: string;
  sort: string;
  enabled: string;
  stock: string;
}
const emptyPrizeForm = (): PrizeForm => ({
  name: '', reward_type: '1', amount: '1', weight: '10', icon: '', sort: '0', enabled: '1', stock: '-1',
});
const formFromPrize = (p: AdminLotteryPrize): PrizeForm => ({
  name: p.name, reward_type: String(p.reward_type), amount: String(p.amount), weight: String(p.weight),
  icon: p.icon, sort: String(p.sort), enabled: String(p.enabled), stock: String(p.stock),
});

export function LotteryAdminPage() {
  const t = useAdminT();
  const qc = useQueryClient();
  const { toast, show, close } = useToast();

  const cfgQ = useQuery({ queryKey: ['admin', 'lottery-config'], queryFn: getAdminLotteryConfig });
  const prizesQ = useQuery({ queryKey: ['admin', 'lottery-prizes'], queryFn: getAdminLotteryPrizes });

  const [cfgForm, setCfgForm] = useState<CfgForm>(emptyCfgForm);
  const cfgInit = useRef(false);
  useEffect(() => {
    if (cfgQ.data && !cfgInit.current) {
      cfgInit.current = true;
      setCfgForm(formFromConfig(cfgQ.data));
    }
  }, [cfgQ.data]);

  const [prizeModal, setPrizeModal] = useState<{ open: boolean; id: number | null }>({ open: false, id: null });
  const [pf, setPf] = useState<PrizeForm>(emptyPrizeForm());

  const [recUid, setRecUid] = useState('');
  const [recPrize, setRecPrize] = useState('');
  const [recPage, setRecPage] = useState(1);
  const recQ = useQuery({
    queryKey: ['admin', 'lottery-records', recUid, recPrize, recPage],
    queryFn: () =>
      getAdminLotteryRecords({
        uid: recUid ? Number(recUid) : undefined,
        prize_id: recPrize ? Number(recPrize) : undefined,
        page: recPage,
        size: REC_SIZE,
      }),
    placeholderData: keepPreviousData,
  });

  /* 保存活动配置 */
  const saveCfg = useAdminAction(
    async () =>
      saveAdminLotteryConfig({
        enabled: cfgForm.enabled === '1' ? 1 : 0,
        mode: Number(cfgForm.mode),
        daily_limit: Math.trunc(Number(cfgForm.daily_limit) || 0),
        cost_credit_type: Number(cfgForm.cost_credit_type),
        cost_amount: Number(cfgForm.cost_amount) || 0,
        daily_start: hhmmToSec(cfgForm.daily_start),
        daily_end: hhmmToSec(cfgForm.daily_end),
        start_at: dtToSec(cfgForm.start_at),
        end_at: dtToSec(cfgForm.end_at),
        title: cfgForm.title.trim(),
        subtitle: cfgForm.subtitle.trim(),
        big_win_threshold: Math.trunc(Number(cfgForm.big_win_threshold) || 50),
        big_win_limit: Math.trunc(Number(cfgForm.big_win_limit) || 10),
      }),
    { ok: t('lottery_config_saved', '配置已保存'), invalidate: [['admin', 'lottery-config']] },
  );

  /* 新增 / 编辑奖品 */
  const savePrize = useAdminAction(
    async () => {
      const input = {
        name: pf.name.trim(),
        reward_type: Number(pf.reward_type),
        amount: Number(pf.amount) || 0,
        weight: Math.trunc(Number(pf.weight) || 1),
        icon: pf.icon.trim(),
        sort: Math.trunc(Number(pf.sort) || 0),
        enabled: pf.enabled === '1' ? 1 : 0,
        stock: Math.trunc(Number(pf.stock) ?? -1),
      };
      if (prizeModal.id != null) return updateAdminLotteryPrize(prizeModal.id, input);
      return createAdminLotteryPrize(input);
    },
    {
      ok: () => (prizeModal.id != null ? t('lottery_prize_updated', '奖品已更新') : t('lottery_prize_created', '奖品已新增')),
      invalidate: [['admin', 'lottery-prizes']],
      onData: () => setPrizeModal({ open: false, id: null }),
    },
  );

  const doDeletePrize = async (p: AdminLotteryPrize) => {
    if (!window.confirm(t('lottery_prize_delete_confirm', '确定删除奖品「{name}」吗？历史中奖记录会保留奖品名称快照。', { name: p.name }))) return;
    try {
      await deleteAdminLotteryPrize(p.id);
      show(t('lottery_prize_deleted', '奖品已删除'));
      await qc.invalidateQueries({ queryKey: ['admin', 'lottery-prizes'] });
    } catch (e) {
      show(apiErrorMessage(e), 'warn');
    }
  };

  const openCreate = () => {
    setPf(emptyPrizeForm());
    setPrizeModal({ open: true, id: null });
  };
  const openEdit = (p: AdminLotteryPrize) => {
    setPf(formFromPrize(p));
    setPrizeModal({ open: true, id: p.id });
  };

  const prizeList = prizesQ.data?.list ?? [];
  const recList: AdminLotteryRecord[] = recQ.data?.list ?? [];
  const recHasNext = recList.length === REC_SIZE;

  const typeLabel = (ty: number): string => {
    switch (ty) {
      case 0: return t('lottery_prize_type_0', '谢谢参与');
      case 1: return t('lottery_prize_type_1', '金币');
      case 2: return t('lottery_prize_type_2', '经验');
      case 3: return t('lottery_prize_type_3', '狗币');
      case 4: return t('lottery_prize_type_4', '金币卡密');
      default: return String(ty);
    }
  };
  const rewardCell = (r: AdminLotteryRecord): string => {
    if (r.reward_type === 0) return t('lottery_prize_type_0', '谢谢参与');
    if (r.reward_type === 3) return `${(r.reward_amount / 100).toFixed(2)} ${t('lottery_type_rmb')}`;
    if (r.reward_type === 4) return `${r.reward_amount} ${t('lottery_type_card')}`;
    return `+${r.reward_amount}`;
  };

  const setCfg = (k: keyof CfgForm) => (e: ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setCfgForm((f) => ({ ...f, [k]: e.target.value }));
  const onPf = (k: keyof PrizeForm) => (e: ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setPf((f) => ({ ...f, [k]: e.target.value }));

  return (
    <div className="space-y-3">
      <PageTitle>{t('admin_lottery', '抽奖管理')}</PageTitle>
      {toast && <ToastView text={toast.text} tone={toast.tone} onDone={close} />}

      {/* 活动配置 */}
      <Card title={t('lottery_config_title', '活动配置')}>
        {saveCfg.flash && <Alert tone={saveCfg.flash.tone}>{saveCfg.flash.text}</Alert>}
        {cfgQ.isError && <ErrorState error={cfgQ.error} />}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            saveCfg.mutate();
          }}
        >
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <Field label={t('lottery_enabled', '启用活动')}>
              <Switch
                checked={cfgForm.enabled === '1'}
                onChange={(v) => setCfgForm((f) => ({ ...f, enabled: v ? '1' : '0' }))}
                label={cfgForm.enabled === '1' ? t('lottery_enabled_on', '已开启') : t('lottery_enabled_off', '已关闭')}
              />
            </Field>
            <Field label={t('lottery_mode', '开放模式')}>
              <Select value={cfgForm.mode} onChange={setCfg('mode')}>
                <option value="0">{t('lottery_mode_0', '永久开放')}</option>
                <option value="1">{t('lottery_mode_1', '每日时段')}</option>
                <option value="2">{t('lottery_mode_2', '限时开放')}</option>
              </Select>
            </Field>
            <Field label={t('lottery_daily_limit', '每日抽奖次数（0=不限）')} hint={t('lottery_daily_limit_hint', '按北京时间日界统计，超出后当日不可再抽')}>
              <Input type="number" min={0} max={999} value={cfgForm.daily_limit} onChange={setCfg('daily_limit')} />
            </Field>
            <Field label={t('lottery_cost_type', '每次消耗币种')}>
              <Select value={cfgForm.cost_credit_type} onChange={setCfg('cost_credit_type')}>
                <option value="2">{t('lottery_cost_type_gold', '金币')}</option>
                <option value="3">{t('lottery_cost_type_rmb', '狗币（分）')}</option>
              </Select>
            </Field>
            <Field
              label={t('lottery_cost_amount', '每次消耗数额（0=免费）')}
              hint={cfgForm.cost_credit_type === '3' ? t('lottery_cost_amount_rmb_hint', '狗币单位为分，100=1 狗币') : t('lottery_cost_amount_gold_hint', '金币支持一位小数，如 0.5')}
            >
              <Input type="number" step="0.1" min={0} value={cfgForm.cost_amount} onChange={setCfg('cost_amount')} />
            </Field>

            {cfgForm.mode === '1' && (
              <Field label={t('lottery_daily_window', '每日开放时段（北京时间，支持跨零点）')} hint={t('lottery_daily_window_hint', '如 22:00 - 02:00 表示夜间开放；开始=结束表示全天')}>
                <div className="flex items-center gap-2">
                  <Input type="time" value={cfgForm.daily_start} onChange={setCfg('daily_start')} />
                  <span className="text-muted">-</span>
                  <Input type="time" value={cfgForm.daily_end} onChange={setCfg('daily_end')} />
                </div>
              </Field>
            )}
            {cfgForm.mode === '2' && (
              <>
                <Field label={t('lottery_start_at', '开始时间')}>
                  <Input type="datetime-local" value={cfgForm.start_at} onChange={setCfg('start_at')} />
                </Field>
                <Field label={t('lottery_end_at', '结束时间')}>
                  <Input type="datetime-local" value={cfgForm.end_at} onChange={setCfg('end_at')} />
                </Field>
              </>
            )}

            <Field label={t('lottery_title_label', '前台标题')}>
              <Input maxLength={40} value={cfgForm.title} onChange={setCfg('title')} placeholder={t('lottery_title_ph', '幸运大转盘')} />
            </Field>
            <Field label={t('lottery_subtitle_label', '前台副标题')}>
              <Input maxLength={120} value={cfgForm.subtitle} onChange={setCfg('subtitle')} />
            </Field>
            <Field
              label={t('lottery_big_win_threshold', '大奖上榜门槛')}
              hint={t('lottery_big_win_threshold_hint', '达到该数额的中奖才公示；金币/经验为数值，狗币按分，金币卡为面额')}
            >
              <Input type="number" min={1} max={999999} value={cfgForm.big_win_threshold} onChange={setCfg('big_win_threshold')} />
            </Field>
            <Field
              label={t('lottery_big_win_limit', '公示条数')}
              hint={t('lottery_big_win_limit_hint', '捷报榜单最多展示的中奖条数，1-50')}
            >
              <Input type="number" min={1} max={50} value={cfgForm.big_win_limit} onChange={setCfg('big_win_limit')} />
            </Field>
          </div>
          <SubmitRow>
            <Button type="submit" loading={saveCfg.pending}>
              <Icon name="check" />
              {t('lottery_save_config', '保存配置')}
            </Button>
          </SubmitRow>
        </form>
      </Card>

      {/* 奖品管理 */}
      <Card
        title={t('lottery_prize_title', '奖品管理')}
        tools={
          <Button size="sm" onClick={openCreate}>
            <Icon name="plus" />
            {t('lottery_prize_add', '新增奖品')}
          </Button>
        }
      >
        {prizesQ.isError && <ErrorState error={prizesQ.error} />}
        <Table
          minWidth="min-w-[920px]"
          head={[
            t('lottery_prize_col_name', '奖品'),
            t('lottery_prize_col_type', '类型'),
            t('lottery_prize_col_amount', '数额'),
            t('lottery_prize_col_weight', '权重'),
            t('lottery_prize_col_stock', '库存'),
            t('lottery_prize_col_sort', '排序'),
            t('lottery_prize_col_status', '状态'),
            t('lottery_prize_col_win', '累计中奖'),
            t('lottery_prize_col_actions', '操作'),
          ]}
        >
          {prizeList.map((p) => (
            <tr key={p.id}>
              <td className="font-medium text-ink">{p.name}</td>
              <td><Badge tone="secondary">{typeLabel(p.reward_type)}</Badge></td>
              <td className="tabular-nums">{p.reward_type === 3 ? (p.amount / 100).toFixed(2) : p.amount}</td>
              <td className="tabular-nums">{p.weight}</td>
              <td className="tabular-nums">{p.stock === -1 ? t('lottery_stock_unlimited', '无限') : p.stock}</td>
              <td className="tabular-nums">{p.sort}</td>
              <td>
                {p.enabled === 1 ? <Badge tone="success">{t('lottery_enabled_on', '启用')}</Badge> : <Badge tone="danger">{t('lottery_enabled_off', '停用')}</Badge>}
              </td>
              <td className="tabular-nums">{p.win_count}</td>
              <td>
                <div className="flex gap-1">
                  <Button size="sm" variant="default" onClick={() => openEdit(p)} aria-label={t('lottery_prize_edit', '编辑奖品')}>
                    <Icon name="edit" />
                  </Button>
                  <Button size="sm" variant="danger" onClick={() => void doDeletePrize(p)} aria-label={t('lottery_prize_delete', '删除奖品')}>
                    <Icon name="trash" />
                  </Button>
                </div>
              </td>
            </tr>
          ))}
        </Table>
        {prizeList.length === 0 && !prizesQ.isFetching && (
          <p className="py-6 text-center text-sm text-muted">{t('lottery_prize_empty', '暂无奖品，点击右上角「新增奖品」配置')}</p>
        )}
      </Card>

      {/* 中奖记录 */}
      <Card
        title={t('lottery_records_title', '中奖记录')}
        tools={
          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              setRecPage(1);
            }}
          >
            <Input className="w-28" placeholder={t('lottery_filter_uid', '用户 UID')} value={recUid} onChange={(e) => setRecUid(e.target.value)} />
            <Input className="w-32" placeholder={t('lottery_filter_prize', '奖品 ID')} value={recPrize} onChange={(e) => setRecPrize(e.target.value)} />
            <Button type="submit" size="sm" loading={recQ.isFetching}>
              <Icon name="search" />
              {t('lottery_filter_query', '查询')}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="default"
              onClick={() => {
                setRecUid('');
                setRecPrize('');
                setRecPage(1);
              }}
            >
              {t('lottery_filter_reset', '重置')}
            </Button>
          </form>
        }
        footer={
          <AdminCursorPager
            page={recPage}
            hasPrev={recPage > 1}
            hasNext={recHasNext}
            onPrev={() => setRecPage((p) => Math.max(1, p - 1))}
            onNext={() => setRecPage((p) => p + 1)}
          />
        }
      >
        <Table
          minWidth="min-w-[880px]"
          head={[
            t('lottery_rec_col_id', 'ID'),
            t('lottery_rec_col_uid', '用户'),
            t('lottery_rec_col_prize', '奖品'),
            t('lottery_rec_col_type', '类型'),
            t('lottery_rec_col_reward', '奖励'),
            t('lottery_rec_col_card', '卡密'),
            t('lottery_rec_col_cost', '消耗'),
            t('lottery_rec_col_time', '时间'),
          ]}
        >
          {recList.map((r) => (
            <tr key={r.id}>
              <td className="tabular-nums text-muted">{r.id}</td>
              <td className="tabular-nums">{r.uid}</td>
              <td className="font-medium text-ink">{r.prize_name}</td>
              <td><Badge tone="secondary">{typeLabel(r.reward_type)}</Badge></td>
              <td className="tabular-nums">{rewardCell(r)}</td>
              <td className="font-mono text-xs">{r.card_code || '-'}</td>
              <td className="tabular-nums">{r.cost > 0 ? r.cost : '-'}</td>
              <td className="whitespace-nowrap text-xs text-muted">{fmtDate(r.create_date)}</td>
            </tr>
          ))}
        </Table>
        {recList.length === 0 && !recQ.isFetching && (
          <p className="py-6 text-center text-sm text-muted">{t('lottery_record_empty', '暂无中奖记录')}</p>
        )}
      </Card>

      {/* 奖品新增 / 编辑弹窗 */}
      <Modal
        open={prizeModal.open}
        title={prizeModal.id != null ? t('lottery_prize_edit', '编辑奖品') : t('lottery_prize_add', '新增奖品')}
        onClose={() => setPrizeModal((m) => ({ ...m, open: false }))}
        footer={
          <>
            <Button variant="default" onClick={() => setPrizeModal((m) => ({ ...m, open: false }))}>
              {t('cancel', '取消')}
            </Button>
            <Button loading={savePrize.pending} onClick={() => savePrize.mutate()}>
              {t('lottery_prize_save', '保存奖品')}
            </Button>
          </>
        }
      >
        {savePrize.flash && <Alert tone={savePrize.flash.tone}>{savePrize.flash.text}</Alert>}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <Field label={t('lottery_prize_name', '奖品名称')}>
            <Input value={pf.name} onChange={onPf('name')} maxLength={30} />
          </Field>
          <Field label={t('lottery_prize_type', '奖品类型')}>
            <Select value={pf.reward_type} onChange={onPf('reward_type')}>
              <option value="0">{t('lottery_prize_type_0', '谢谢参与（不发奖）')}</option>
              <option value="1">{t('lottery_prize_type_1', '金币')}</option>
              <option value="2">{t('lottery_prize_type_2', '经验')}</option>
              <option value="3">{t('lottery_prize_type_3', '狗币（分）')}</option>
              <option value="4">{t('lottery_prize_type_4', '金币卡密')}</option>
            </Select>
          </Field>
          <Field
            label={t('lottery_prize_amount', '数额')}
            hint={
              pf.reward_type === '4'
                ? t('lottery_prize_amount_card_hint', '固定 10 / 20 / 50 / 100')
                : pf.reward_type === '3'
                  ? t('lottery_prize_amount_rmb_hint', '单位分，100=1 狗币')
                  : t('lottery_prize_amount_gold_hint', '金币/经验支持一位小数；谢谢参与填 0')
            }
          >
            <Input type="number" step="0.1" min={0} value={pf.amount} onChange={onPf('amount')} />
          </Field>
          <Field label={t('lottery_prize_weight', '权重（概率）')} hint={t('lottery_prize_weight_hint', '权重越大中奖概率越高，服务端按权重归一随机')}>
            <Input type="number" min={1} max={100000} value={pf.weight} onChange={onPf('weight')} />
          </Field>
          <Field label={t('lottery_prize_stock', '库存（-1 无限）')} hint={t('lottery_prize_stock_hint', '有限库存抽完后该奖品不再中出')}>
            <Input type="number" min={-1} value={pf.stock} onChange={onPf('stock')} />
          </Field>
          <Field label={t('lottery_prize_sort', '排序（小在前）')}>
            <Input type="number" min={0} value={pf.sort} onChange={onPf('sort')} />
          </Field>
          <Field label={t('lottery_prize_icon', '图标 URL（可选）')}>
            <Input value={pf.icon} onChange={onPf('icon')} maxLength={200} placeholder="https://..." />
          </Field>
          <Field label={t('lottery_prize_enabled', '启用')}>
            <Switch checked={pf.enabled === '1'} onChange={(v) => setPf((f) => ({ ...f, enabled: v ? '1' : '0' }))} />
          </Field>
        </div>
      </Modal>
    </div>
  );
}
