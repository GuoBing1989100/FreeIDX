/**
 * 金币卡管理（v8，0047 /api/admin/gold-cards，支付分组第四个 Tab）。
 * 与 VIP 卡（CardAdminPage）版式同族，差异记账：
 *  - 面额固定 10/20/50/100（服务端 GOLD_CARD_AMOUNTS 白名单二次校验），无所属计划下拉；
 *  - 生成接口返回的明文卡密仅本次回显，之后列表不再强调；列表 {list,page,size} 无 total，用 AdminCursorPager 翻页；
 *  - 筛选 batch/status；勾选未使用/已作废卡批量作废/删除，已使用卡服务端按状态跳过并回告实际张数。
 */
import { useEffect, useMemo, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { deleteGoldCards, generateGoldCards, getGoldCards, voidGoldCards } from '../api';
import type { GoldCardGenResult } from '../types';
import { useAdminT } from '../t';
import { useAdminAction } from '../use-action';
import { fmtDate } from '../../lib/api';
import { posInt } from '../../lib/params';
import { PAY_TABS } from '../tabs';
import {
  AdminCursorPager,
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  ErrorState,
  Field,
  Input,
  PageTitle,
  Select,
  SubmitRow,
  TabBar,
  Table,
  Textarea,
  Toast as ToastView,
  useToast,
} from '../ui';
import { Icon } from '../../components/icons';

const SIZE = 50;
/** 与服务端 GOLD_CARD_AMOUNTS 保持一致的固定面额档位 */
const AMOUNTS = [10, 20, 50, 100] as const;
const STATUS_VALUES = ['', '0', '1', '2'] as const;

/** date 输入的 YYYY-MM-DD → unix 秒（UTC 日界，与 VIP 卡页同口径） */
const dayStart = (v: string): number | undefined => (v ? Math.floor(Date.parse(`${v}T00:00:00Z`) / 1000) : undefined);

export function GoldCardAdminPage() {
  const t = useAdminT();
  const [sp, setSp] = useSearchParams();
  const batchParam = sp.get('batch') ?? '';
  const status = sp.get('status') ?? '';
  const page = posInt(sp.get('page'));

  const q = useQuery({
    queryKey: ['admin', 'gold-cards', { batch: batchParam, status, page }],
    queryFn: () => getGoldCards({ batch: batchParam || undefined, status, page, size: SIZE }),
    placeholderData: keepPreviousData,
  });

  const { toast, show, close } = useToast();
  const [form, setForm] = useState({ amount: '10', count: '10', batchNo: '', expire: '' });
  const [formBatch, setFormBatch] = useState(batchParam);
  const [generated, setGenerated] = useState<GoldCardGenResult | null>(null);
  const [sel, setSel] = useState<ReadonlySet<number>>(new Set());
  useEffect(() => setFormBatch(batchParam), [batchParam]);

  const statusLabel = (v: string): string => {
    switch (v) {
      case '': return t('card_status_all', '全部状态');
      case '0': return t('card_status_unused', '未使用');
      case '1': return t('card_status_used', '已使用');
      case '2': return t('card_status_void', '已作废');
      default: return v;
    }
  };

  /* 生成是写操作，需拿返回的明文卡密：mutationFn 里落状态，ok 只负责提示文案 */
  const gen = useAdminAction(
    async () => {
      const r = await generateGoldCards({
        amount: Number(form.amount),
        count: Math.trunc(Number(form.count || 0)),
        batch_no: form.batchNo.trim() || undefined,
        expire_date: dayStart(form.expire) ?? 0,
      });
      setGenerated(r);
      return r;
    },
    {
      ok: (r) =>
        t('gold_card_gen_ok', '已生成 {count} 张金币卡（面额 {amount} 金币，批次 {batch}），明文仅此一次展示，请立即复制保存。', {
          count: r.count,
          amount: r.cards[0]?.amount ?? form.amount,
          batch: r.batch_no,
        }),
      invalidate: [['admin', 'gold-cards']],
    },
  );

  const rows = useMemo(() => q.data?.list ?? [], [q.data]);
  const hasNext = rows.length === SIZE;

  /* 数据变化（翻页/筛选/写后失效刷新）即清空勾选，避免跨页勾选误操作 */
  useEffect(() => setSel(new Set()), [q.data]);
  /** 可勾选行：未使用/已作废；已使用卡不可作废也不可删除，直接不给勾 */
  const selectable = useMemo(() => rows.filter((c) => c.status !== 1).map((c) => c.id), [rows]);
  const allChecked = selectable.length > 0 && selectable.every((id) => sel.has(id));
  const toggleAll = () => setSel(allChecked ? new Set() : new Set(selectable));
  const toggleOne = (id: number, on: boolean) =>
    setSel((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  const voidAct = useAdminAction(
    async () => {
      const r = await voidGoldCards([...sel]);
      setSel(new Set());
      return r;
    },
    { ok: (r) => t('card_void_ok', '已作废 {count} 张卡密（已使用的卡会被跳过）。', { count: r.voided }), invalidate: [['admin', 'gold-cards']] },
  );
  const delAct = useAdminAction(
    async () => {
      const r = await deleteGoldCards([...sel]);
      setSel(new Set());
      return r;
    },
    { ok: (r) => t('card_del_ok', '已删除 {count} 张卡密（已使用的卡不可删除，会自动跳过）。', { count: r.deleted }), invalidate: [['admin', 'gold-cards']] },
  );

  const doVoid = () => {
    if (!sel.size) return;
    if (!window.confirm(t('card_void_confirm', '确定作废选中的 {count} 张卡密吗？作废后不可再兑换，且不可恢复。', { count: sel.size }))) return;
    voidAct.mutate();
  };
  const doDelete = () => {
    if (!sel.size) return;
    if (!window.confirm(t('card_del_confirm', '确定删除选中的 {count} 张卡密吗？删除后不可恢复（已使用的卡不会被删除）。', { count: sel.size }))) return;
    delAct.mutate();
  };

  /** 只把非默认值写进 URL：改筛选回到第 1 页，翻页保留筛选 */
  const goto = (nextBatch: string, nextStatus: string, nextPage: number) => {
    const params = new URLSearchParams();
    if (nextBatch) params.set('batch', nextBatch);
    if (nextStatus) params.set('status', nextStatus);
    if (nextPage > 1) params.set('page', String(nextPage));
    setSp(params);
  };

  const doGenerate = () => {
    const amount = Number(form.amount);
    if (!AMOUNTS.includes(amount as (typeof AMOUNTS)[number])) {
      gen.setFlash({ tone: 'warn', text: t('gold_card_amount_invalid', '请选择有效面额（10 / 20 / 50 / 100）') });
      return;
    }
    const count = Math.trunc(Number(form.count || 0));
    if (!Number.isFinite(count) || count < 1 || count > 200) {
      gen.setFlash({ tone: 'warn', text: t('card_count_invalid', '数量需为 1-200') });
      return;
    }
    gen.setFlash(null);
    gen.mutate();
  };

  const copyAll = async () => {
    if (!generated) return;
    const text = generated.cards.map((c) => c.code).join('\n');
    try {
      await navigator.clipboard.writeText(text);
      show(t('card_copy_ok', '已复制全部卡号到剪贴板'));
    } catch {
      show(t('card_copy_fail', '复制失败，请手动全选复制'), 'warn');
    }
  };

  return (
    <div className="space-y-3">
      <PageTitle>{t('admin_gold_cards', '金币卡')}</PageTitle>
      <TabBar active="goldcard" items={PAY_TABS.map((x) => ({ k: x.k, to: x.to, text: t(x.textKey, x.fallback) }))} />
      {toast && <ToastView text={toast.text} tone={toast.tone} onDone={close} />}

      <Card title={t('gold_card_gen_title', '批量生成金币卡')}>
        {gen.flash && <Alert tone={gen.flash.tone}>{gen.flash.text}</Alert>}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            doGenerate();
          }}
        >
          <Field label={t('gold_card_amount_label', '面额（金币）')} htmlFor="gold-card-amount" hint={t('gold_card_amount_hint', '固定档位：10 / 20 / 50 / 100 金币，兑换后等额入账')}>
            <Select id="gold-card-amount" value={form.amount} onChange={(e) => setForm((f) => ({ ...f, amount: e.target.value }))}>
              {AMOUNTS.map((a) => (
                <option key={a} value={String(a)}>
                  {t('gold_card_amount_option', '{amount} 金币', { amount: a })}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t('quantity', '数量')} htmlFor="gold-card-count" hint={t('card_count_hint', '每次可生成 1-200 张')}>
            <Input id="gold-card-count" type="number" min={1} max={200} value={form.count} onChange={(e) => setForm((f) => ({ ...f, count: e.target.value }))} />
          </Field>
          <Field label={t('card_batch_label', '批次号')} htmlFor="gold-card-batch" hint={t('card_batch_hint', '留空由服务端自动生成')}>
            <Input id="gold-card-batch" value={form.batchNo} onChange={(e) => setForm((f) => ({ ...f, batchNo: e.target.value }))} />
          </Field>
          <Field label={t('card_expire_label', '过期时间')} htmlFor="gold-card-expire" hint={t('card_expire_hint', '留空表示永久有效')}>
            <Input id="gold-card-expire" type="date" value={form.expire} onChange={(e) => setForm((f) => ({ ...f, expire: e.target.value }))} />
          </Field>
          <SubmitRow>
            <Button type="submit" loading={gen.pending}>
              <Icon name="key" />
              {t('gold_card_gen_btn', '生成金币卡')}
            </Button>
          </SubmitRow>
        </form>
      </Card>

      {generated && (
        <Card
          title={t('gold_card_result_title', '本次生成的金币卡（批次 {batch}）', { batch: generated.batch_no })}
          tools={
            <Button size="sm" variant="default" onClick={() => void copyAll()}>
              <Icon name="copy" />
              {t('card_copy_btn', '复制全部')}
            </Button>
          }
        >
          <Alert tone="warn">{t('card_plaintext_warn', '明文卡号仅在生成时返回一次，刷新或离开页面后不可再查看，请立即复制保存。')}</Alert>
          <Textarea
            readOnly
            className="h-48 font-mono text-sm"
            value={generated.cards.map((c) => c.code).join('\n')}
            onFocus={(e) => e.currentTarget.select()}
          />
        </Card>
      )}

      {q.isError && <ErrorState error={q.error} />}
      {voidAct.flash && <Alert tone={voidAct.flash.tone}>{voidAct.flash.text}</Alert>}
      {delAct.flash && <Alert tone={delAct.flash.tone}>{delAct.flash.text}</Alert>}

      <Card
        title={t('admin_gold_cards', '金币卡')}
        tools={
          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              goto(formBatch.trim(), status, 1);
            }}
          >
            <div className="w-[10rem]">
              <Select aria-label={t('card_filter_status', '按状态筛选')} value={status} onChange={(e) => goto(formBatch.trim(), e.target.value, 1)}>
                {STATUS_VALUES.map((v) => (
                  <option key={v} value={v}>
                    {statusLabel(v)}
                  </option>
                ))}
              </Select>
            </div>
            <div className="w-[13rem]">
              <Input
                aria-label={t('card_filter_batch', '按批次号筛选')}
                placeholder={t('card_batch_placeholder', '批次号')}
                value={formBatch}
                onChange={(e) => setFormBatch(e.target.value)}
              />
            </div>
            <Button type="submit" size="sm" loading={q.isFetching}>
              <Icon name="search" />
              {t('card_filter_btn', '筛选')}
            </Button>
          </form>
        }
        footer={
          sel.size > 0 ? (
            <div className="relative flex min-h-[2rem] flex-wrap items-center gap-2">
              <div className="z-0 flex flex-wrap items-center gap-2">
                <span className="text-sm text-muted">{t('card_selected', '已选 {count} 张', { count: sel.size })}</span>
                <Button size="sm" variant="default" loading={voidAct.pending} onClick={doVoid}>
                  <Icon name="close" />
                  {t('card_void_btn', '作废')}
                </Button>
                <Button size="sm" variant="danger" loading={delAct.pending} onClick={doDelete}>
                  <Icon name="trash" />
                  {t('delete', '删除')}
                </Button>
              </div>
              <div className="pointer-events-none absolute inset-x-0 z-10 flex justify-center">
                <div className="pointer-events-auto bg-surface">
                  <AdminCursorPager page={page} hasPrev={page > 1} hasNext={hasNext} onPrev={() => goto(batchParam, status, page - 1)} onNext={() => goto(batchParam, status, page + 1)} />
                </div>
              </div>
            </div>
          ) : (
            <AdminCursorPager page={page} hasPrev={page > 1} hasNext={hasNext} onPrev={() => goto(batchParam, status, page - 1)} onNext={() => goto(batchParam, status, page + 1)} />
          )
        }
      >
        <Table
          head={[
            <Checkbox key="all" title={t('card_select_all', '全选本页可操作卡密')} checked={allChecked} onChange={toggleAll} disabled={!selectable.length} />,
            t('card_col_code', '卡号'),
            t('gold_card_col_amount', '面额'),
            t('card_col_batch', '批次'),
            t('card_col_status', '状态'),
            t('card_col_redeemer', '兑换用户'),
            t('create_date', '创建时间'),
            t('card_col_expire', '过期时间'),
          ]}
          headCls={['w-[2.25rem]']}
          minWidth="min-w-[880px]"
        >
          {rows.map((c) => (
            <tr key={c.id}>
              <td>{c.status !== 1 && <Checkbox title={t('card_select_one', '选择 {code}', { code: c.code })} checked={sel.has(c.id)} onChange={(on) => toggleOne(c.id, on)} />}</td>
              <td className="font-mono text-xs">{c.code}</td>
              <td className="tabular-nums">
                <Badge tone="warning">{c.amount} {t('gold_card_amount_unit', '金币')}</Badge>
              </td>
              <td className="font-mono text-xs">{c.batch_no}</td>
              <td>
                {c.status === 1 ? <Badge tone="secondary">{t('card_status_used', '已使用')}</Badge> : c.status === 2 ? <Badge tone="danger">{t('card_status_void', '已作废')}</Badge> : <Badge tone="success">{t('card_status_unused', '未使用')}</Badge>}
              </td>
              <td className="tabular-nums">
                {c.redeemed_uid > 0 ? (
                  <Link className="text-brand hover:underline" to={`/user/${c.redeemed_uid}`}>
                    {c.redeemed_uid}
                  </Link>
                ) : (
                  '-'
                )}
              </td>
              <td className="whitespace-nowrap text-xs text-muted">{fmtDate(c.create_date) || '-'}</td>
              <td className="whitespace-nowrap text-xs text-muted">{c.expire_date ? fmtDate(c.expire_date) : t('card_forever', '永久')}</td>
            </tr>
          ))}
        </Table>
        {rows.length === 0 && !q.isFetching && <p className="py-6 text-center text-sm text-muted">{t('card_no_match', '没有符合条件的卡密。')}</p>}
      </Card>
    </div>
  );
}
