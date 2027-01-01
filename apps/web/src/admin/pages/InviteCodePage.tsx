/**
 * 邀请码管理（0054 /api/admin/invite，站点设置第三档 Tab）。
 *  - 批量生成 1-100 个 `FI-XXXXXXXX` 一次一用码，明文只在生成后展示一次，可一键复制；
 *  - 列表按「全部 / 未使用 / 已使用」筛选，未使用码可勾选作废（已用码保留「谁用哪个码注册」的追溯）；
 *  - 注册模式开关不在这里：站点设置 → 注册模式（开放 / 邀请码 / 关闭），本页只管码本身。
 */
import { useEffect, useMemo, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { generateInviteCodes, getInviteCodes, voidInviteCodes } from '../api';
import { useAdminT } from '../t';
import { useAdminAction } from '../use-action';
import { fmtDate } from '../../lib/api';
import { posInt } from '../../lib/params';
import { SETTING_TABS } from '../tabs';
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
const USED_VALUES = ['', '0', '1'] as const;

export function InviteCodePage() {
  const t = useAdminT();
  const [sp, setSp] = useSearchParams();
  const used = sp.get('used') ?? '';
  const page = posInt(sp.get('page'));

  const q = useQuery({
    queryKey: ['admin', 'invite', { used, page }],
    queryFn: () => getInviteCodes({ used: used || undefined, page, size: SIZE }),
    placeholderData: keepPreviousData,
  });

  const { toast, show, close } = useToast();
  const [form, setForm] = useState({ count: '10', note: '' });
  const [generated, setGenerated] = useState<string[] | null>(null);
  const [sel, setSel] = useState<ReadonlySet<number>>(new Set());

  const usedLabel = (v: string): string =>
    v === '0' ? t('invite_status_unused', '未使用') : v === '1' ? t('invite_status_used', '已使用') : t('invite_status_all', '全部状态');

  const gen = useAdminAction(
    async () => {
      const r = await generateInviteCodes({ count: Math.trunc(Number(form.count || 0)), note: form.note.trim() || undefined });
      setGenerated(r.codes);
      return r;
    },
    {
      ok: (r) => t('invite_gen_ok', '已生成 {count} 个邀请码，明文仅此一次展示，请立即复制保存。', { count: r.count }),
      invalidate: [['admin', 'invite']],
    },
  );

  const rows = useMemo(() => q.data?.list ?? [], [q.data]);
  const hasNext = rows.length === SIZE;
  useEffect(() => setSel(new Set()), [q.data]);

  /* 可作废行：只有未使用码才给勾（已用码删掉会丢追溯） */
  const selectable = useMemo(() => rows.filter((c) => c.used_by === 0).map((c) => c.id), [rows]);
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
      const r = await voidInviteCodes([...sel]);
      setSel(new Set());
      return r;
    },
    {
      ok: (r) => t('invite_void_ok', '已作废 {count} 个邀请码（已使用的码会被跳过）。', { count: r.voided }),
      invalidate: [['admin', 'invite']],
    },
  );

  const goto = (nextUsed: string, nextPage: number) => {
    const params = new URLSearchParams();
    if (nextUsed) params.set('used', nextUsed);
    if (nextPage > 1) params.set('page', String(nextPage));
    setSp(params);
  };

  const doGenerate = () => {
    const count = Math.trunc(Number(form.count || 0));
    if (!Number.isFinite(count) || count < 1 || count > 100) {
      gen.setFlash({ tone: 'warn', text: t('invite_count_invalid', '数量需为 1-100') });
      return;
    }
    gen.setFlash(null);
    gen.mutate();
  };

  const doVoid = () => {
    if (!sel.size) return;
    if (!window.confirm(t('invite_void_confirm', '确定作废选中的 {count} 个邀请码吗？作废后不可再用于注册。', { count: sel.size }))) return;
    voidAct.mutate();
  };

  const copyAll = async () => {
    if (!generated?.length) return;
    try {
      await navigator.clipboard.writeText(generated.join('\n'));
      show(t('invite_copy_ok', '已复制全部邀请码'));
    } catch {
      show(t('invite_copy_fail', '复制失败，请手动全选复制'), 'warn');
    }
  };

  const stats = q.data?.stats;

  return (
    <div className="space-y-3">
      <PageTitle>{t('admin_invite_codes', '邀请码')}</PageTitle>
      <TabBar active="invite" items={SETTING_TABS.map((x) => ({ k: x.k, to: x.to, text: t(x.textKey, x.fallback) }))} />
      {toast && <ToastView text={toast.text} tone={toast.tone} onDone={close} />}

      <Alert tone="ok">
        {t('invite_mode_note', '邀请码只在站点设置的注册模式为「邀请码注册」时生效；一码一用，注册成功后自动标记为已使用。')}
        {' '}
        <Link className="text-brand hover:underline" to="/admin/setting">
          {t('invite_mode_goto', '去设置注册模式')}
        </Link>
      </Alert>

      <Card title={t('invite_gen_title', '批量生成邀请码')}>
        {gen.flash && <Alert tone={gen.flash.tone}>{gen.flash.text}</Alert>}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            doGenerate();
          }}
        >
          <Field label={t('quantity', '数量')} htmlFor="invite-count" hint={t('invite_count_hint', '每次可生成 1-100 个')}>
            <Input id="invite-count" type="number" min={1} max={100} value={form.count} onChange={(e) => setForm((f) => ({ ...f, count: e.target.value }))} />
          </Field>
          <Field label={t('invite_note_label', '备注')} htmlFor="invite-note" hint={t('invite_note_hint', '记录这批码发给谁/哪次活动，便于事后追溯（≤40 字）')}>
            <Input id="invite-note" maxLength={40} value={form.note} onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))} />
          </Field>
          <SubmitRow>
            <Button type="submit" loading={gen.pending}>
              <Icon name="key" />
              {t('invite_gen_btn', '生成邀请码')}
            </Button>
          </SubmitRow>
        </form>
      </Card>

      {generated && (
        <Card
          title={t('invite_result_title', '本次生成的邀请码（{count} 个）', { count: generated.length })}
          tools={
            <Button size="sm" variant="default" onClick={() => void copyAll()}>
              <Icon name="copy" />
              {t('invite_copy_btn', '复制全部')}
            </Button>
          }
        >
          <Alert tone="warn">{t('invite_plaintext_warn', '邀请码的完整明文只在生成时返回一次，之后列表里同样可见，但请尽快分发保存。')}</Alert>
          <Textarea readOnly className="h-40 font-mono text-sm" value={generated.join('\n')} onFocus={(e) => e.currentTarget.select()} />
        </Card>
      )}

      {q.isError && <ErrorState error={q.error} />}
      {voidAct.flash && <Alert tone={voidAct.flash.tone}>{voidAct.flash.text}</Alert>}

      <Card
        title={
          stats
            ? t('invite_list_title', '邀请码列表（未使用 {unused} · 已使用 {used}）', { unused: stats.unused, used: stats.used })
            : t('admin_invite_codes', '邀请码')
        }
        tools={
          <div className="w-[10rem]">
            <Select aria-label={t('invite_filter_status', '按使用状态筛选')} value={used} onChange={(e) => goto(e.target.value, 1)}>
              {USED_VALUES.map((v) => (
                <option key={v} value={v}>
                  {usedLabel(v)}
                </option>
              ))}
            </Select>
          </div>
        }
        footer={
          sel.size > 0 ? (
            <div className="relative flex min-h-[2rem] flex-wrap items-center gap-2">
              <div className="z-0 flex flex-wrap items-center gap-2">
                <span className="text-sm text-muted">{t('invite_selected', '已选 {count} 个', { count: sel.size })}</span>
                <Button size="sm" variant="danger" loading={voidAct.pending} onClick={doVoid}>
                  <Icon name="close" />
                  {t('invite_void_btn', '作废')}
                </Button>
              </div>
              <div className="pointer-events-none absolute inset-x-0 z-10 flex justify-center">
                <div className="pointer-events-auto bg-surface">
                  <AdminCursorPager page={page} hasPrev={page > 1} hasNext={hasNext} onPrev={() => goto(used, page - 1)} onNext={() => goto(used, page + 1)} />
                </div>
              </div>
            </div>
          ) : (
            <AdminCursorPager page={page} hasPrev={page > 1} hasNext={hasNext} onPrev={() => goto(used, page - 1)} onNext={() => goto(used, page + 1)} />
          )
        }
      >
        <Table
          head={[
            <Checkbox key="all" title={t('invite_select_all', '全选本页未使用码')} checked={allChecked} onChange={toggleAll} disabled={!selectable.length} />,
            t('invite_col_code', '邀请码'),
            t('invite_note_label', '备注'),
            t('invite_col_status', '状态'),
            t('invite_col_user', '使用者'),
            t('create_date', '创建时间'),
            t('invite_col_used_date', '使用时间'),
          ]}
          headCls={['w-[2.25rem]']}
          minWidth="min-w-[760px]"
        >
          {rows.map((c) => (
            <tr key={c.id}>
              <td>{c.used_by === 0 && <Checkbox title={t('invite_select_one', '选择 {code}', { code: c.code })} checked={sel.has(c.id)} onChange={(on) => toggleOne(c.id, on)} />}</td>
              <td className="font-mono text-xs">{c.code}</td>
              <td className="text-xs text-muted">{c.note || '—'}</td>
              <td>{c.used_by === 0 ? <Badge tone="success">{t('invite_status_unused', '未使用')}</Badge> : <Badge tone="secondary">{t('invite_status_used', '已使用')}</Badge>}</td>
              <td className="tabular-nums">
                {c.used_by > 0 ? (
                  <Link className="text-brand hover:underline" to={`/user/${c.used_by}`}>
                    #{c.used_by}
                  </Link>
                ) : (
                  '—'
                )}
              </td>
              <td className="tabular-nums text-xs">{fmtDate(c.create_date)}</td>
              <td className="tabular-nums text-xs">{c.used_date > 0 ? fmtDate(c.used_date) : '—'}</td>
            </tr>
          ))}
        </Table>
      </Card>
    </div>
  );
}
