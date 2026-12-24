/**
 * 积分管理扩展卡片（批次 3B）：接入后端既有 10 个 admin/points 端点。
 *  - RulesCard     积分规则矩阵（6 动作 × 三币）+ 兑换参数（GET/PUT /api/admin/points/rules）
 *  - SellGroupsCard 可发收费帖用户组（GET/PUT /api/admin/points/groups）
 *  - BalanceCard   按用户名查/改三币余额（GET/PUT /api/admin/points/balance）
 *  - ToolsCard     模拟购买 + 强制重算等级组（POST simulate / upgrade）
 *  - PaylogCard    购买主题消费记录（GET /api/admin/points/paylog）
 *  - RankCard      三币排行（GET /api/admin/points/rank）
 * 卡片挂在 PointsPage 三个既有 Tab 下（设置/用户积分/流水），不新增路由。
 */
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import {
  forceUpgradeGroup,
  getPayIncome,
  getPointBalance,
  getPointPaylog,
  getPointRank,
  getPointRules,
  getPointSellGroups,
  getBountyConfig,
  getTipConfig,
  getTransferConfig,
  putPointBalance,
  putPointRules,
  putPointSellGroups,
  putBountyConfig,
  putTipConfig,
  putTransferConfig,
  simulatePurchase,

} from '../api';
import { useAdminT } from '../t';
import { uiLocale } from '../../lib/api';
import { useGroupName } from '../../lib/i18n';
import { fmtGold } from '../../lib/currency';
import { useAdminAction } from '../use-action';
import { Alert, Badge, Button, Card, ErrorState, Field, Input, Select, Table, AdminPagination, useHydrateOnce } from '../ui';

const asInt = (v: string): number | null => (/^-?\d+$/.test(v.trim()) ? Number(v.trim()) : null);
/** 经验规则允许一位小数（0.2/0.5）；金币/狗币仍为整数 */
const asDecimal = (v: string): number | null => {
  const s = v.trim();
  if (!/^-?\d+(\.\d)?$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n * 10) / 10 : null;
};
const fmtDate = (ts: number) => (ts > 0 ? new Date(ts * 1000).toLocaleString(uiLocale(), { hour12: false }) : '—');

/* ---------------- 积分规则矩阵 ---------------- */

/** 6 动作 × 3 币 = 18 键（与后端 CREDIT_RULE_KEYS 一一对应） */
const RULE_ROWS = [
  { k: 'digest1', label: (t: ReturnType<typeof useAdminT>) => `${t('digest_label')} Lv.1` },
  { k: 'digest2', label: (t: ReturnType<typeof useAdminT>) => `${t('digest_label')} Lv.2` },
  { k: 'digest3', label: (t: ReturnType<typeof useAdminT>) => `${t('digest_label')} Lv.3` },
  { k: 'thread', label: (t: ReturnType<typeof useAdminT>) => t('point_reason_thread') },
  { k: 'post', label: (t: ReturnType<typeof useAdminT>) => t('reply_btn') },
  { k: 'down', label: (t: ReturnType<typeof useAdminT>) => t('download_dots').replace('· ', '') },
] as const;
const RULE_COLS = [
  { k: 'exp', label: 'credits_experience' },
  { k: 'gold', label: 'credits_gold' },
  { k: 'rmb', label: 'credits_rmb' },
] as const;

export function RulesCard() {
  const t = useAdminT();
  const q = useQuery({ queryKey: ['point-rules'], queryFn: getPointRules });
  const [vals, setVals] = useState<Record<string, string>>({});

  useHydrateOnce(q.data, (d) => {
    const next: Record<string, string> = {};
    for (const row of RULE_ROWS) for (const col of RULE_COLS) next[`${row.k}_${col.k}`] = String(Number(d[`${row.k}_${col.k}`] ?? 0));
    for (const k of ['limit', 'min', 'exchange_n', 'exchange_c', 'convert_exchange']) next[k] = String(Number(d[k] ?? 0));
    setVals(next);
  });

  const save = useAdminAction(
    () => {
    const out: Record<string, number> = {};
    for (const row of RULE_ROWS) for (const col of RULE_COLS) {
      const raw = vals[`${row.k}_${col.k}`] ?? '';
      // 经验列与回帖金币（post_gold）允许一位小数（0.2/0.5）；其余金币/狗币保持整数
      const decimalCol = col.k === 'exp' || (row.k === 'post' && col.k === 'gold');
      out[`${row.k}_${col.k}`] = decimalCol ? asDecimal(raw) ?? 0 : asInt(raw) ?? 0;
    }
    for (const k of ['limit', 'min', 'exchange_n', 'exchange_c'] as const) out[k] = asInt(vals[k] ?? '') ?? 0;
    out.convert_exchange = Number(vals.convert_exchange ?? '0') === 1 ? 1 : 0;
    return putPointRules(out);
    },
    { ok: t('point_rules_saved_tip', '规则已保存，下一次结算即按新值发放'), invalidate: [['point-rules']] },
  );

  const set = (k: string, v: string) => setVals((prev) => ({ ...prev, [k]: v }));

  return (
    <Card title={t('point_rules_card', '积分规则矩阵')}>
        <p className="mb-3 text-xs leading-relaxed text-muted">{t('point_rules_gold_decimal_hint', '回帖金币支持一位小数（如 0.2 / 0.5，回 5 次约得 1 金币）；发帖、精华、下载等其余金币仍为整数。')}</p>
      {q.isError && <ErrorState error={q.error} />}
      {save.flash && <Alert tone={save.flash.tone}>{save.flash.text}</Alert>}
      {q.isLoading ? (
        <p className="py-6 text-center text-sm text-muted">{t('loading')}</p>
      ) : (
        <>
          <div className="overflow-x-auto">
            <Table head={[t('point_log_source'), t('credits_experience'), t('credits_gold'), t('credits_rmb')]} minWidth="min-w-[560px]">
              {RULE_ROWS.map((row) => (
                <tr key={row.k}>
                  <td className="whitespace-nowrap">{row.label(t)}</td>
                  {RULE_COLS.map((col) => (
                    <td key={col.k}>
                      <Input
                        type="number"
                        step={col.k === 'exp' || (row.k === 'post' && col.k === 'gold') ? '0.1' : 1}
                        value={vals[`${row.k}_${col.k}`] ?? ''}
                        onChange={(e) => set(`${row.k}_${col.k}`, e.target.value)}
                        className="w-[120px]"
                      />
                    </td>
                  ))}
                </tr>
              ))}
            </Table>
          </div>
          <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <Field label={t('point_rules_limit_label', '每日发放上限')} hint={t('point_rules_limit_hint', '每人每日正向发放总上限（经验），0 = 不限')}>
              <Input type="number" min={0} value={vals.limit ?? ''} onChange={(e) => set('limit', e.target.value)} className="w-[120px]" />
            </Field>
            <Field label={t('point_rules_min_label', '兑换起步额（分）')} hint={t('point_rules_min_hint', '低于该金额的兑换请求直接拒绝')}>
              <Input type="number" min={0} value={vals.min ?? ''} onChange={(e) => set('min', e.target.value)} className="w-[120px]" />
            </Field>
            <Field label={t('point_rules_exchange_n_label', '兑入比例（分/金币）')} hint={t('point_rules_exchange_n_hint', '狗币兑金币：每 1 金币消耗的分')}>
              <Input type="number" min={1} value={vals.exchange_n ?? ''} onChange={(e) => set('exchange_n', e.target.value)} className="w-[120px]" />
            </Field>
            <Field label={t('point_rules_exchange_c_label', '兑出比例（金币/分）')} hint={t('point_rules_exchange_c_hint', '金币兑狗币：每 1 分消耗的金币')}>
              <Input type="number" min={1} value={vals.exchange_c ?? ''} onChange={(e) => set('exchange_c', e.target.value)} className="w-[120px]" />
            </Field>
            <Field label={t('point_rules_convert_label', '开放金币→狗币')}>
              <Select value={vals.convert_exchange ?? '0'} onChange={(e) => set('convert_exchange', e.target.value)} className="w-[120px]">
                <option value="0">{t('no_label')}</option>
                <option value="1">{t('yes_label')}</option>
              </Select>
            </Field>
          </div>
          <div className="mt-3">
            <Button onClick={() => save.mutate()} loading={save.pending}>
              {t('point_save_setting')}
            </Button>
          </div>
        </>
      )}
    </Card>
  );
}

/* ---------------- 可发收费帖组 ---------------- */

export function SellGroupsCard() {
  const t = useAdminT();
  const gn = useGroupName();
  const q = useQuery({ queryKey: ['point-sell-groups'], queryFn: getPointSellGroups });
  const [checked, setChecked] = useState<number[]>([]);

  useHydrateOnce(q.data, (d) => {
    setChecked(d.list.filter((g) => Number(g.allowsell) === 1).map((g) => g.gid));
  });

  const save = useAdminAction(() => putPointSellGroups(checked), {
    ok: t('point_sell_groups_saved_tip', '已保存，前台收费发帖权限即时生效'),
    invalidate: [['point-sell-groups']],
  });

  const toggle = (gid: number) => setChecked((prev) => (prev.includes(gid) ? prev.filter((x) => x !== gid) : [...prev, gid]));
  const rows = q.data?.list ?? [];

  return (
    <Card title={t('point_sell_groups_card', '可发收费帖用户组')}>
      {q.isError && <ErrorState error={q.error} />}
      {save.flash && <Alert tone={save.flash.tone}>{save.flash.text}</Alert>}
      {q.isLoading ? (
        <p className="py-6 text-center text-sm text-muted">{t('loading')}</p>
      ) : (
        <>
          <div className="flex flex-wrap gap-2">
            {rows.map((g) => (
              <label key={g.gid} className="flex cursor-pointer items-center gap-1.5 rounded-[4px] border border-border px-2.5 py-1.5 text-sm">
                <input type="checkbox" checked={checked.includes(g.gid)} onChange={() => toggle(g.gid)} />
                {gn(g.gid, g.name)}
              </label>
            ))}
          </div>
          <div className="mt-3">
            <Button onClick={() => save.mutate()} loading={save.pending}>
              {t('point_save_setting')}
            </Button>
          </div>
        </>
      )}
    </Card>
  );
}

/* ---------------- 按用户名查/改三币余额 ---------------- */

export function BalanceCard() {
  const t = useAdminT();
  const [username, setUsername] = useState('');
  const [lookup, setLookup] = useState('');
  const [exp, setExp] = useState('');
  const [golds, setGolds] = useState('');
  const [rmbs, setRmbs] = useState('');
  const q = useQuery({
    queryKey: ['point-balance', lookup],
    queryFn: () => getPointBalance(lookup),
    enabled: lookup !== '',
  });

  useHydrateOnce(q.data, (d) => {
    setExp(String(d.exp));
    setGolds(String(d.golds));
    setRmbs(String(d.rmbs));
  });

  const save = useAdminAction(() => putPointBalance({ username: lookup, exp: Number(exp) || 0, golds: Number(golds) || 0, rmbs: Number(rmbs) || 0 }), {
    ok: t('point_balance_saved_tip', '余额已按绝对值覆盖（经验差额会记一条「管理员调整」流水）'),
    invalidate: [['point-balance'], ['point-users'], ['point-logs']],
  });

  return (
    <Card title={t('point_balance_card', '按用户名修改三币余额')}>
      {q.isError && <ErrorState error={q.error} />}
      {save.flash && <Alert tone={save.flash.tone}>{save.flash.text}</Alert>}
      <div className="flex flex-wrap items-end gap-2">
        <Field label={t('username')}>
          <Input value={username} onChange={(e) => setUsername(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && setLookup(username.trim())} className="w-[200px]" />
        </Field>
        <Button onClick={() => setLookup(username.trim())} loading={q.isLoading}>
          {t('point_filter_btn')}
        </Button>
      </div>
      {q.data && (
        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          <Field label={t('credits_experience')} hint={`UID ${q.data.uid}`}>
            <Input type="number" min={0} step="0.1" value={exp} onChange={(e) => setExp(e.target.value)} className="w-[160px]" />
          </Field>
          <Field label={t('credits_gold')}>
            <Input type="number" min={0} step="0.1" value={golds} onChange={(e) => setGolds(e.target.value)} className="w-[160px]" />
          </Field>
          <Field label={t('point_register_rmbs_unit')}>
            <Input type="number" value={rmbs} onChange={(e) => setRmbs(e.target.value)} className="w-[160px]" />
          </Field>
          <div className="sm:col-span-3">
            <Button onClick={() => save.mutate()} loading={save.pending}>
              {t('point_save_setting')}
            </Button>
          </div>
        </div>
      )}
    </Card>
  );
}

/* ---------------- 维护工具：模拟购买 + 强制升组 ---------------- */

export function ToolsCard() {
  const t = useAdminT();
  const [simUid, setSimUid] = useState('');
  const [simTid, setSimTid] = useState('');
  const [upName, setUpName] = useState('');

  const sim = useAdminAction(() => simulatePurchase(Number(simUid) || 0, Number(simTid) || 0), {
    ok: t('point_simulate_done_tip', '已写入购买记录（已购则跳过）'),
    invalidate: [['point-users']],
  });
  const up = useAdminAction(() => forceUpgradeGroup(upName.trim()), {
    ok: (d) => (d ? t('point_upgrade_done_tip', '已从 Lv.{old} 升至 Lv.{new}', { old: d.oldGid, new: d.newGid }) : t('point_upgrade_none_tip', '当前经验无需调整组别')),
    invalidate: [['point-users']],
  });

  return (
    <Card title={t('point_tools_card', '维护工具')}>
      {sim.flash && <Alert tone={sim.flash.tone}>{sim.flash.text}</Alert>}
      {up.flash && <Alert tone={up.flash.tone}>{up.flash.text}</Alert>}
      <Field label={t('point_simulate_label', '模拟购买（UID / TID）')} hint={t('point_simulate_hint', '为用户写入一条 0 狗币购买记录，解锁付费主题阅读权')}>
        <div className="flex items-center gap-2">
          <Input type="number" value={simUid} onChange={(e) => setSimUid(e.target.value)} className="w-[120px]" />
          <Input type="number" value={simTid} onChange={(e) => setSimTid(e.target.value)} className="w-[120px]" />
          <Button onClick={() => sim.mutate()} loading={sim.pending} disabled={!simUid || !simTid}>
            {t('point_filter_btn')}
          </Button>
        </div>
      </Field>
      <Field label={t('point_upgrade_label', '强制重算等级组')} hint={t('point_upgrade_hint', '按当前经验重新判定该用户所属等级组')}>
        <div className="flex items-center gap-2">
          <Input value={upName} onChange={(e) => setUpName(e.target.value)} className="w-[200px]" />
          <Button onClick={() => up.mutate()} loading={up.pending} disabled={!upName.trim()}>
            {t('point_filter_btn')}
          </Button>
        </div>
      </Field>
    </Card>
  );
}

/* ---------------- 购买主题消费记录 ---------------- */

export function PaylogCard() {
  const t = useAdminT();
  const [search] = useSearchParams();
  const page = Math.max(1, Number(search.get('pp') ?? 1) || 1);
  const q = useQuery({ queryKey: ['point-paylog', page], queryFn: () => getPointPaylog(page) });
  const rows = q.data?.list ?? [];

  return (
    <Card title={t('point_paylog_card', '购买主题消费记录')}>
      {q.isError && <ErrorState error={q.error} />}
      <Table head={[t('point_log_no'), t('time_label'), 'UID', t('username_label'), t('subject'), t('point_log_change')]} minWidth="min-w-[760px]">
        {rows.map((r) => (
          <tr key={r.plid}>
            <td className="tabular-nums">{r.plid}</td>
            <td className="whitespace-nowrap">{fmtDate(r.paytime)}</td>
            <td className="tabular-nums">{r.uid}</td>
            <td>{r.username ?? '—'}</td>
            <td className="max-w-[16rem] truncate">{r.subject ?? '—'}</td>
            <td>
              <Badge tone="secondary">{r.num}</Badge>
            </td>
          </tr>
        ))}
      </Table>
      {!q.isError && !q.isLoading && rows.length === 0 && <p className="py-6 text-center text-sm text-muted">{t('point_no_match_logs')}</p>}
      <AdminPagination page={page} totalPage={q.data?.totalPage ?? 1} href={(p) => `/admin/points/logs${p > 1 ? `?pp=${p}` : ''}`} />
    </Card>
  );
}

/* ---------------- 三币排行 ---------------- */

const RANK_TYPES = ['credits', 'golds', 'rmbs'] as const;

export function RankCard() {
  const t = useAdminT();
  const [search] = useSearchParams();
  const page = Math.max(1, Number(search.get('rp') ?? 1) || 1);
  const type = (RANK_TYPES.includes(search.get('rt') as never) ? search.get('rt') : 'rmbs') as (typeof RANK_TYPES)[number];
  const q = useQuery({ queryKey: ['point-rank', type, page], queryFn: () => getPointRank(type, page) });
  const rows = q.data?.list ?? [];
  const href = (p: number) => `/admin/points/logs?rt=${type}${p > 1 ? `&rp=${p}` : ''}`;
  const col = (k: 'credits' | 'golds' | 'rmbs') => (k === 'credits' ? t('credits_experience') : k === 'golds' ? t('credits_gold') : t('credits_rmb'));

  return (
    <Card title={t('point_rank_card', '三币排行')}>
      {q.isError && <ErrorState error={q.error} />}
      <div className="mb-3 flex gap-1">
        {RANK_TYPES.map((k) => (
          <a
            key={k}
            href={`/admin/points/logs?rt=${k}`}
            className={`rounded-[4px] px-2.5 py-1 text-sm transition-colors ${k === type ? 'bg-brand text-white' : 'border border-border text-muted hover:border-brand hover:text-brand'}`}
          >
            {col(k)}
          </a>
        ))}
      </div>
      <Table head={['#', 'UID', t('username_label'), t('credits_experience'), t('credits_gold'), t('credits_rmb')]} minWidth="min-w-[680px]">
        {rows.map((r, i) => (
          <tr key={r.uid}>
            <td className="tabular-nums">{(page - 1) * 20 + i + 1}</td>
            <td className="tabular-nums">{r.uid}</td>
            <td>{r.username}</td>
            <td className="tabular-nums">{r.credits}</td>
            <td className="tabular-nums">{fmtGold(r.golds)}</td>
            <td className="tabular-nums">{r.rmbs / 100}</td>
          </tr>
        ))}
      </Table>
      {!q.isError && !q.isLoading && rows.length === 0 && <p className="py-6 text-center text-sm text-muted">{t('point_no_match_logs')}</p>}
      <AdminPagination page={page} totalPage={q.data?.totalPage ?? 1} href={href} />
    </Card>
  );
}
/* ---------------- 付费帖收入面板 ---------------- */

/** 币种展示：credit_type 1=积分 2=金币 3=人民币（与 content_buy_type 同口径） */
const CURRENCY_ROWS = [
  { k: 1, label: 'credits_experience' },
  { k: 2, label: 'credits_gold' },
  { k: 3, label: 'credits_rmb' },
] as const;

export function IncomeCard() {
  const t = useAdminT();
  const [days, setDays] = useState('7');
  const [tidInput, setTidInput] = useState('');
  const [tid, setTid] = useState(0);
  const q = useQuery({ queryKey: ['pay-income', days, tid], queryFn: () => getPayIncome(Number(days), tid) });
  const d = q.data;
  const curName = (k: number) => {
    const row = CURRENCY_ROWS.find((x) => x.k === k);
    return row ? t(row.label) : `#${k}`;
  };
  const sumOf = (rows: { credit_type: number; cnt: number; amount: number }[], k: number) => {
    const r = rows.find((x) => x.credit_type === k);
    return { cnt: Number(r?.cnt ?? 0), amount: Number(r?.amount ?? 0) };
  };

  return (
    <div className="space-y-3">
      <Card title={t('admin_credit_income')}>
        <p className="mb-3 text-xs text-muted">{t('income_tip')}</p>
        <div className="mb-3 flex flex-wrap items-end gap-3">
          <Field label={t('income_sales')}>
            <Select value={days} onChange={(e) => setDays(e.target.value)}>
              <option value="7">{t('income_period_7')}</option>
              <option value="30">{t('income_period_30')}</option>
              <option value="90">{t('income_period_90')}</option>
            </Select>
          </Field>
          <Field label={t('income_thread_query')}>
            <div className="flex items-center gap-2">
              <Input
                value={tidInput}
                onChange={(e) => setTidInput(e.target.value.replace(/[^\d]/g, ''))}
                placeholder={t('income_thread_ph')}
                className="w-32"
              />
              <Button variant="secondary" onClick={() => setTid(Number(tidInput) || 0)}>
                {t('income_query')}
              </Button>
            </div>
          </Field>
        </div>
        {q.isError && <ErrorState error={q.error} />}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          {CURRENCY_ROWS.map((row) => {
            const v = sumOf(d?.sales ?? [], row.k);
            return (
              <div key={row.k} className="rounded-lg border border-zh-line px-3 py-2">
                <div className="text-xs text-muted">{t(row.label)}</div>
                <div className="mt-1 text-lg font-bold tabular-nums text-foreground">{v.amount.toLocaleString()}</div>
                <div className="text-xs text-muted">
                  {t('income_orders_cnt')} <span className="tabular-nums">{v.cnt}</span>
                </div>
              </div>
            );
          })}
        </div>
      </Card>

      <Card title={t('income_top')}>
        {(d?.top ?? []).length === 0 ? (
          <p className="py-6 text-center text-sm text-muted">{t('income_no_data')}</p>
        ) : (
        <Table head={[t('admin_subject_comment'), t('income_credit_type'), t('income_orders_cnt'), t('income_amount')]}>
          {(d?.top ?? []).map((r) => (
            <tr key={`${r.tid}-${r.credit_type}`}>
              <td className="max-w-[420px] truncate">
                <span className="mr-1 tabular-nums text-muted">#{r.tid}</span>
                {r.subject ?? '—'}
              </td>
              <td>{curName(r.credit_type)}</td>
              <td className="tabular-nums">{Number(r.cnt)}</td>
              <td className="tabular-nums font-semibold">{Number(r.amount).toLocaleString()}</td>
            </tr>
          ))}
        </Table>
        )}
      </Card>

      {tid > 0 && d?.thread && (
        <Card title={`${t('income_thread_total')} · #${d.thread.tid} ${d.thread.subject}`}>
          <div className="mb-3 flex flex-wrap gap-2">
            {CURRENCY_ROWS.map((row) => {
              const v = sumOf(d.thread!.total, row.k);
              return (
                <Badge key={row.k} tone="secondary">
                  {t(row.label)}: <span className="ml-1 tabular-nums">{v.amount.toLocaleString()}</span>
                  <span className="ml-1 text-muted">
                    ({t('income_orders_cnt')} {v.cnt})
                  </span>
                </Badge>
              );
            })}
          </div>
          {d.thread.orders.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted">{t('income_no_data')}</p>
          ) : (
          <Table head={[t('income_buyer'), t('income_credit_type'), t('income_amount'), t('income_time')]}>
            {d.thread.orders.map((o, i) => (
              <tr key={`${o.uid}-${o.paytime}-${i}`}>
                <td>
                  {o.username ?? '—'} <span className="tabular-nums text-muted">#{o.uid}</span>
                </td>
                <td>{curName(o.credit_type)}</td>
                <td className="tabular-nums">{Number(o.num).toLocaleString()}</td>
                <td className="tabular-nums">{fmtDate(o.paytime)}</td>
              </tr>
            ))}
          </Table>
          )}
        </Card>
      )}
    </div>
  );
}

/* ---------------- 金币打赏配置（v20；GET/PUT /api/admin/points/tip-config） ---------------- */

export function TipConfigCard() {
  const t = useAdminT();
  const q = useQuery({ queryKey: ['tip-config'], queryFn: getTipConfig });
  const [enabled, setEnabled] = useState('1');
  const [min, setMin] = useState('1');
  const [max, setMax] = useState('10000');
  const [feeRate, setFeeRate] = useState('0');
  const [dailyLimit, setDailyLimit] = useState('50');
  const [dailyAmount, setDailyAmount] = useState('5000');

  useHydrateOnce(q.data, (d) => {
    setEnabled(String(Number(d.enabled ?? 1)));
    setMin(String(Number(d.min ?? 1)));
    setMax(String(Number(d.max ?? 10000)));
    setFeeRate(String(Number(d.feeRate ?? 0)));
    setDailyLimit(String(Number(d.dailyLimit ?? 50)));
    setDailyAmount(String(Number(d.dailyAmount ?? 5000)));
  });

  const save = useAdminAction(
    () =>
      putTipConfig({
        enabled: Number(enabled) === 1 ? 1 : 0,
        min: Number(min),
        max: Number(max),
        feeRate: Number(feeRate),
        dailyLimit: Number(dailyLimit),
        dailyAmount: Number(dailyAmount),
      }),
    { ok: t('tip_config_saved', '打赏设置已保存'), invalidate: [['tip-config']] },
  );

  const submit = () => {
    const checks = [
      ['tip_config_min', min, 1, 1_000_000],
      ['tip_config_max', max, 1, 100_000_000],
      ['tip_config_fee_rate', feeRate, 0, 50],
      ['tip_config_daily_limit', dailyLimit, 0, 10_000],
      ['tip_config_daily_amount', dailyAmount, 0, 100_000_000],
    ] as const;
    for (const [labelKey, v, lo, hi] of checks) {
      const n = asInt(v);
      if (n === null || n < lo || n > hi) {
        save.setFlash({
          tone: 'warn',
          text: t('tip_config_invalid', '{label}需为 {lo}-{hi} 的整数', { label: t(labelKey), lo, hi }),
        });
        return;
      }
    }
    if (Number(min) > Number(max)) {
      save.setFlash({ tone: 'warn', text: t('tip_config_min_max', '单笔最小金币不能大于最大金币') });
      return;
    }
    save.mutate();
  };

  return (
    <Card title={t('tip_config_card', '金币打赏设置')}>
      <p className="mb-3 text-xs leading-relaxed text-muted">
        {t('tip_config_desc', '普通用户可在帖子详情页对作者打赏金币；保存后前台即时生效。打赏仅使用站内金币，不涉及人民币。')}
      </p>
      {q.isError && <ErrorState error={q.error} />}
      {save.flash && <Alert tone={save.flash.tone}>{save.flash.text}</Alert>}
      {q.isLoading ? (
        <p className="py-6 text-center text-sm text-muted">{t('loading')}</p>
      ) : (
        <>
          <div className="flex flex-wrap gap-3">
            <Field label={t('tip_config_enabled', '开启金币打赏')}>
              <Select value={enabled} onChange={(e) => setEnabled(e.target.value)} className="w-[140px]">
                <option value="1">{t('yes_label', '是')}</option>
                <option value="0">{t('no_label', '否')}</option>
              </Select>
            </Field>
            <Field label={t('tip_config_min', '单笔最小金币')}>
              <Input type="number" min={1} step={1} value={min} onChange={(e) => setMin(e.target.value)} className="w-[130px]" />
            </Field>
            <Field label={t('tip_config_max', '单笔最大金币')}>
              <Input type="number" min={1} step={1} value={max} onChange={(e) => setMax(e.target.value)} className="w-[130px]" />
            </Field>
            <Field label={t('tip_config_fee_rate', '平台抽成比例（%，0-50）')} hint={t('tip_config_fee_hint', '抽成进入平台账户（uid=1），作者实得=总额−抽成；0=全额给作者')}>
              <Input type="number" min={0} max={50} step={1} value={feeRate} onChange={(e) => setFeeRate(e.target.value)} className="w-[130px]" />
            </Field>
            <Field label={t('tip_config_daily_limit', '每日笔数上限（0=不限）')}>
              <Input type="number" min={0} step={1} value={dailyLimit} onChange={(e) => setDailyLimit(e.target.value)} className="w-[130px]" />
            </Field>
            <Field label={t('tip_config_daily_amount', '每日总额上限（0=不限）')}>
              <Input type="number" min={0} step={1} value={dailyAmount} onChange={(e) => setDailyAmount(e.target.value)} className="w-[130px]" />
            </Field>
          </div>
          <div className="mt-3">
            <Button onClick={submit} loading={save.pending}>
              {t('tip_config_save', '保存打赏设置')}
            </Button>
          </div>
        </>
      )}
    </Card>
  );
}

/* ---------------- 悬赏帖配置（v21；GET/PUT /api/admin/points/bounty-config） ---------------- */

export function BountyConfigCard() {
  const t = useAdminT();
  const q = useQuery({ queryKey: ['bounty-config'], queryFn: getBountyConfig });
  const [enabled, setEnabled] = useState('1');
  const [min, setMin] = useState('1');
  const [max, setMax] = useState('10000');
  const [feeRate, setFeeRate] = useState('0');
  const [expireDays, setExpireDays] = useState('7');
  const [allowStaffAccept, setAllowStaffAccept] = useState('1');

  useHydrateOnce(q.data, (d) => {
    setEnabled(String(Number(d.enabled ?? 1)));
    setMin(String(Number(d.min ?? 1)));
    setMax(String(Number(d.max ?? 10000)));
    setFeeRate(String(Number(d.feeRate ?? 0)));
    setExpireDays(String(Number(d.expireDays ?? 7)));
    setAllowStaffAccept(String(Number(d.allowStaffAccept ?? 1)));
  });

  const save = useAdminAction(
    () =>
      putBountyConfig({
        enabled: Number(enabled) === 1 ? 1 : 0,
        min: Number(min),
        max: Number(max),
        feeRate: Number(feeRate),
        expireDays: Number(expireDays),
        allowStaffAccept: Number(allowStaffAccept) === 1 ? 1 : 0,
      }),
    { ok: t('bounty_config_saved', '悬赏设置已保存'), invalidate: [['bounty-config']] },
  );

  const submit = () => {
    const checks = [
      ['bounty_config_min', min, 1, 1_000_000],
      ['bounty_config_max', max, 1, 100_000_000],
      ['bounty_config_fee_rate', feeRate, 0, 50],
      ['bounty_config_expire_days', expireDays, 1, 30],
    ] as const;
    for (const [labelKey, v, lo, hi] of checks) {
      const n = asInt(v);
      if (n === null || n < lo || n > hi) {
        save.setFlash({
          tone: 'warn',
          text: t('bounty_config_invalid', '{label}需为 {lo}-{hi} 的整数', { label: t(labelKey), lo, hi }),
        });
        return;
      }
    }
    if (Number(min) > Number(max)) {
      save.setFlash({ tone: 'warn', text: t('bounty_config_min_max', '悬赏最小金币不能大于最大金币') });
      return;
    }
    save.mutate();
  };

  return (
    <Card title={t('bounty_config_card', '悬赏帖设置')}>
      <p className="mb-3 text-xs leading-relaxed text-muted">
        {t('bounty_config_desc', '用户发帖时可冻结金币作为悬赏，采纳最佳回复后结算给答主；取消或过期自动全额退款。悬赏仅使用站内金币。')}
      </p>
      {q.isError && <ErrorState error={q.error} />}
      {save.flash && <Alert tone={save.flash.tone}>{save.flash.text}</Alert>}
      {q.isLoading ? (
        <p className="py-6 text-center text-sm text-muted">{t('loading')}</p>
      ) : (
        <>
          <div className="flex flex-wrap gap-3">
            <Field label={t('bounty_config_enabled', '开启悬赏帖')}>
              <Select value={enabled} onChange={(e) => setEnabled(e.target.value)} className="w-[140px]">
                <option value="1">{t('yes_label', '是')}</option>
                <option value="0">{t('no_label', '否')}</option>
              </Select>
            </Field>
            <Field label={t('bounty_config_min', '单笔最小悬赏金币')}>
              <Input type="number" min={1} step={1} value={min} onChange={(e) => setMin(e.target.value)} className="w-[130px]" />
            </Field>
            <Field label={t('bounty_config_max', '单笔最大悬赏金币')}>
              <Input type="number" min={1} step={1} value={max} onChange={(e) => setMax(e.target.value)} className="w-[130px]" />
            </Field>
            <Field
              label={t('bounty_config_fee_rate', '平台抽成比例（%，0-50）')}
              hint={t('bounty_config_fee_hint', '采纳时从赏金中扣除并进入平台账户（uid=1）；0=全额给答主')}
            >
              <Input type="number" min={0} max={50} step={1} value={feeRate} onChange={(e) => setFeeRate(e.target.value)} className="w-[130px]" />
            </Field>
            <Field
              label={t('bounty_config_expire_days', '悬赏有效期（天，1-30）')}
              hint={t('bounty_config_expire_hint', '到期未采纳由系统自动全额退款给楼主')}
            >
              <Input type="number" min={1} max={30} step={1} value={expireDays} onChange={(e) => setExpireDays(e.target.value)} className="w-[130px]" />
            </Field>
            <Field
              label={t('bounty_config_staff_accept', '允许版主代采纳')}
              hint={t('bounty_config_staff_hint', '版主可代楼主采纳他人回复；楼主本人始终不能采纳自己的回复')}
            >
              <Select value={allowStaffAccept} onChange={(e) => setAllowStaffAccept(e.target.value)} className="w-[140px]">
                <option value="1">{t('yes_label', '是')}</option>
                <option value="0">{t('no_label', '否')}</option>
              </Select>
            </Field>
          </div>
          <div className="mt-3">
            <Button onClick={submit} loading={save.pending}>
              {t('bounty_config_save', '保存悬赏设置')}
            </Button>
          </div>
        </>
      )}
    </Card>
  );
}

/* ---------------- 用户间转账开关（v25；GET/PUT /api/admin/points/transfer-config） ---------------- */

export function TransferConfigCard() {
  const t = useAdminT();
  const q = useQuery({ queryKey: ['transfer-config'], queryFn: getTransferConfig });
  const [enabled, setEnabled] = useState('1');

  useHydrateOnce(q.data, (d) => {
    setEnabled(String(Number(d.enabled ?? 1)));
  });

  const save = useAdminAction(
    () => putTransferConfig({ enabled: Number(enabled) === 1 ? 1 : 0 }),
    { ok: t('transfer_config_saved', '转账设置已保存'), invalidate: [['transfer-config']] },
  );

  return (
    <Card title={t('transfer_config_card', '用户间转账设置')}>
      <p className="mb-3 text-xs leading-relaxed text-muted">
        {t('transfer_config_desc', '用户可在「我的」页面把经验、金币或狗币转给其他用户；关闭后前台隐藏转账入口，转账请求将被拒绝。保存后即时生效。')}
      </p>
      {q.isError && <ErrorState error={q.error} />}
      {save.flash && <Alert tone={save.flash.tone}>{save.flash.text}</Alert>}
      {q.isLoading ? (
        <p className="py-6 text-center text-sm text-muted">{t('loading')}</p>
      ) : (
        <>
          <div className="flex flex-wrap gap-3">
            <Field label={t('transfer_config_enabled', '开启用户转账')}>
              <Select value={enabled} onChange={(e) => setEnabled(e.target.value)} className="w-[140px]">
                <option value="1">{t('yes_label', '是')}</option>
                <option value="0">{t('no_label', '否')}</option>
              </Select>
            </Field>
          </div>
          <div className="mt-3">
            <Button onClick={() => save.mutate()} loading={save.pending}>
              {t('transfer_config_save', '保存转账设置')}
            </Button>
          </div>
        </>
      )}
    </Card>
  );
}
