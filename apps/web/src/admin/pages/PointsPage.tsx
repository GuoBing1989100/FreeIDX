/**
 * 积分管理页（本项目新增）：设置 / 用户积分 / 流水三档，按子路径切换（/admin/points[/users|/logs]）。
 *  - 积分设置：credit_thread / credit_reply / credit_daily_first 三键（PUT /api/admin/setting 白名单合并，
 *    只提交这三键，其余键服务端原样保留），grantForPost 在发帖/回帖时消费；
 *  - 用户积分：台账（uid/username 精确搜索）+ 手工 ±——走 applyPointChange（reason='admin'），余额与流水同批事务；
 *  - 积分流水：全站积分账本（发帖/回帖/每日首帖/附件买卖/会员订单/管理员调整），可按 uid、reason 过滤。
 * 表头列名用中文字面量（新增页约定，与「用户列表」等页的处理一致）。
 */
import { useState, type ReactNode } from 'react';
import { Navigate, useLocation, useSearchParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { adjustPoint, getGroups, getPointLogs, getPointUsers, getRegisterCredits, getSetting, putRegisterCredits, putSetting } from '../api';
import { uiLocale } from '../../lib/api';
import type { AdminUserRow } from '../types';
import { useAdminT } from '../t';
import { useGroupName } from '../../lib/i18n';
import { fmtGold } from '../../lib/currency';
import { useAdminAction } from '../use-action';
import { POINT_TABS } from '../tabs';
import { PageTitle, TabBar, Card, Table, Badge, Button, Input, Select, Field, Alert, ErrorState, useHydrateOnce } from '../ui';
import { BalanceCard, BountyConfigCard, PaylogCard, RankCard, RulesCard, SellGroupsCard, TipConfigCard, ToolsCard, TransferConfigCard } from './points-extra';

const PAGE_SIZE = 20;

const fmtDate = (ts: number) => (ts > 0 ? new Date(ts * 1000).toLocaleString(uiLocale(), { hour12: false }) : '—');
const fmtChange = (n: number) => (n > 0 ? `+${n}` : String(n));

/** point_log.reason 是存库枚举，无 lang 键，直接给中文映射。
 *  与实际写入点对齐（批次 3E）：补 v_apply/checkin；移除幽灵枚举 exchange（兑换只动 golds/rmbs 不写 point_log） */
const REASON_KEYS = [
  'thread', 'reply', 'daily_first', 'attach_purchase', 'attach_income',
  'order', 'admin', 'register', 'thread_purchase', 'thread_income',
  'transfer_out', 'transfer_in', 'digest', 'checkin', 'v_apply',
] as const;
const asInt = (v: string): number | null => (/^-?\d+$/.test(v.trim()) ? Number(v.trim()) : null);
/** 经验奖励允许一位小数（0.2/0.5）；空串/非法/负数返回 null */
const asDecimal = (v: string): number | null => {
  const s = v.trim();
  if (!/^\d+(\.\d)?$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 10) / 10 : null;
};

/** setSearchParams 的对象写法不接受 undefined（RR v7 类型收紧），统一走 URLSearchParams 增删 */
function useSetQuery(): [URLSearchParams, (patch: Record<string, string | undefined>) => void] {
  const [sp, setSp] = useSearchParams();
  const set = (patch: Record<string, string | undefined>) => {
    const next = new URLSearchParams(sp);
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined || v === '') next.delete(k);
      else next.set(k, v);
    }
    setSp(next);
  };
  return [sp, set];
}

function useActiveTab(): 'setting' | 'users' | 'log' {
  const { pathname } = useLocation();
  if (pathname.startsWith('/admin/points/users')) return 'users';
  if (pathname.startsWith('/admin/points/logs')) return 'log';
  return 'setting';
}

function PointsTabs() {
  const t = useAdminT();
  const active = useActiveTab();
  return <TabBar active={active} items={POINT_TABS.map((x) => ({ k: x.k, to: x.to, text: t(x.textKey, x.fallback) }))} />;
}

/* ---------------- 积分设置 ---------------- */

function SettingTab() {
  const t = useAdminT();
  // queryKey 与 SettingPage/NavBarSettingPage 统一为 ['admin','setting']：
  // 三页读的是同一份 /api/admin/setting，键不一致会形成互不失效的双缓存（改完再进另一页读到旧值）。
  const q = useQuery({ queryKey: ['admin', 'setting'], queryFn: getSetting });
  const [thread, setThread] = useState('');
  const [reply, setReply] = useState('');
  const [daily, setDaily] = useState('');
  /* 回帖奖励防刷：每日次数上限 / 同帖仅首次 / 最小有效字数 */
  const [replyDaily, setReplyDaily] = useState('');
  const [replyFirst, setReplyFirst] = useState('0');
  const [replyMinChars, setReplyMinChars] = useState('');
  /* 精华有效期（天）：一级 / 二级 / 三级，0 = 该档不过期 */
  const [dig1, setDig1] = useState('');
  const [dig2, setDig2] = useState('');
  const [dig3, setDig3] = useState('');

  useHydrateOnce(q.data, (d) => {
    const s = d as Record<string, unknown>;
    setThread(String(Number(s.credit_thread ?? 0)));
    setReply(String(Number(s.credit_reply ?? 0)));
    setDaily(String(Number(s.credit_daily_first ?? 0)));
    setReplyDaily(String(Number(s.reply_daily_limit ?? 0)));
    setReplyFirst(String(Number(s.reply_first_per_thread ?? 0) === 1 ? 1 : 0));
    setReplyMinChars(String(Number(s.reply_min_chars ?? 0)));
    setDig1(String(Number(s.digest_days_1 ?? 30)));
    setDig2(String(Number(s.digest_days_2 ?? 15)));
    setDig3(String(Number(s.digest_days_3 ?? 7)));
  });

  const save = useAdminAction(
    () =>
      putSetting({
        credit_thread: Number(thread),
        credit_reply: Number(reply),
        credit_daily_first: Number(daily),
        reply_daily_limit: Number(replyDaily),
        reply_first_per_thread: Number(replyFirst) === 1 ? 1 : 0,
        reply_min_chars: Number(replyMinChars),
        digest_days_1: Number(dig1),
        digest_days_2: Number(dig2),
        digest_days_3: Number(dig3),
      }),
    { ok: t('point_saved_tip', '已保存，下一次发帖/回帖即按新值发放'), invalidate: [['admin', 'setting']] },
  );

  const submit = () => {
    // 经验奖励三项允许一位小数（0.2/0.5）
    for (const [key, v] of [
      ['point_reward_thread', thread],
      ['point_reward_reply', reply],
      ['point_reward_daily', daily],
    ] as const) {
      if (asDecimal(v) === null) {
        save.setFlash({ tone: 'warn', text: t('point_reward_invalid_decimal', '{label}需为非负数字（最多一位小数）', { label: t(key) }) });
        return;
      }
    }
    // 其余为非负整数（精华天数、回帖防刷阈值）
    for (const [key, v] of [
      ['digest_days_label', dig1],
      ['digest_days_label', dig2],
      ['digest_days_label', dig3],
      ['point_reply_daily_limit', replyDaily],
      ['point_reply_min_chars', replyMinChars],
    ] as const) {
      const n = asInt(v);
      if (n === null || n < 0) {
        save.setFlash({ tone: 'warn', text: t('point_reward_invalid', '{label}需为非负整数', { label: t(key) }) });
        return;
      }
    }
    save.mutate();
  };

  return (
    <div className="space-y-3">
      {q.isError && <ErrorState error={q.error} />}
      {save.flash && <Alert tone={save.flash.tone}>{save.flash.text}</Alert>}
      <Card title={t('point_reward_card', '奖励发放')}>
        {q.isLoading ? (
          <p className="py-6 text-center text-sm text-muted">{t('loading')}</p>
        ) : (
          <>
            <Field label={t('point_reward_thread', '发帖奖励')} hint={t('point_reward_thread_hint', '每发布一个主题发放的经验积分，支持 0.2/0.5 一位小数，0 = 关闭')}>
              <Input type="number" min={0} step="0.1" value={thread} onChange={(e) => setThread(e.target.value)} className="w-[160px]" />
            </Field>
            <Field label={t('point_reward_reply', '回帖奖励')} hint={t('point_reward_reply_hint', '每发布一个回复发放的经验积分，支持 0.2/0.5 一位小数，0 = 关闭')}>
              <Input type="number" min={0} step="0.1" value={reply} onChange={(e) => setReply(e.target.value)} className="w-[160px]" />
            </Field>
            <Field label={t('point_reward_daily', '每日首帖奖励')} hint={t('point_reward_daily_hint', '每天第一个主题额外发放的经验积分，支持 0.2/0.5 一位小数，0 = 关闭')}>
              <Input type="number" min={0} step="0.1" value={daily} onChange={(e) => setDaily(e.target.value)} className="w-[160px]" />
            </Field>
            <div className="mt-4 border-t border-zh-line pt-3">
              <div className="mb-2 text-sm font-semibold text-foreground">{t('point_reply_guard_title', '回帖奖励防刷（经验/金币/狗币）')}</div>
              <p className="mb-2 text-xs text-muted">{t('point_reply_guard_hint', '命中后跳过本次回帖的经验、金币、狗币常规奖励（不阻止正常回帖）；数值 0 表示关闭该项。')}</p>
              <div className="flex flex-wrap gap-3">
                <Field label={t('point_reply_daily_limit', '每日奖励次数上限')} hint={t('point_reply_daily_limit_hint', '每人每天前 N 次回帖发放经验/金币/狗币奖励，超出后回帖不再发奖；0 = 不限')}>
                  <Input type="number" min={0} step={1} value={replyDaily} onChange={(e) => setReplyDaily(e.target.value)} className="w-[140px]" />
                </Field>
                <Field label={t('point_reply_first_per_thread', '同帖仅首次回复发奖')} hint={t('point_reply_first_per_thread_hint', '同一用户在同一帖子只在首次回复时发放经验/金币/狗币奖励')}>
                  <Select value={replyFirst} onChange={(e) => setReplyFirst(e.target.value)} className="w-[140px]">
                    <option value="0">{t('no_label', '否')}</option>
                    <option value="1">{t('yes_label', '是')}</option>
                  </Select>
                </Field>
                <Field label={t('point_reply_min_chars', '最小有效字数')} hint={t('point_reply_min_chars_hint', '回复去空白后少于该字数不发放经验/金币/狗币奖励；0 = 不过滤')}>
                  <Input type="number" min={0} step={1} value={replyMinChars} onChange={(e) => setReplyMinChars(e.target.value)} className="w-[140px]" />
                </Field>
              </div>
            </div>
            <div className="mt-4 border-t border-zh-line pt-3">
              <div className="mb-2 text-sm font-semibold text-foreground">{t('digest_days_title', '精华有效期（天）')}</div>
              <p className="mb-2 text-xs text-muted">
                {t('digest_days_page_hint', '设精华时按级别写入到期时间，到期由系统每 5 分钟自动取消；填 0 = 该档不过期。')}
              </p>
              <div className="flex flex-wrap gap-3">
                <Field label={t('digest_level_1', '一级精华')}>
                  <Input type="number" min={0} value={dig1} onChange={(e) => setDig1(e.target.value)} className="w-[110px]" />
                </Field>
                <Field label={t('digest_level_2', '二级精华')}>
                  <Input type="number" min={0} value={dig2} onChange={(e) => setDig2(e.target.value)} className="w-[110px]" />
                </Field>
                <Field label={t('digest_level_3', '三级精华')}>
                  <Input type="number" min={0} value={dig3} onChange={(e) => setDig3(e.target.value)} className="w-[110px]" />
                </Field>
              </div>
            </div>
            <div className="mt-3">
              <Button onClick={submit} loading={save.pending}>
                {t('point_save_setting', '保存设置')}
              </Button>
            </div>
          </>
        )}
      </Card>
      <RegisterCreditsCard />
      <TipConfigCard />
      <BountyConfigCard />
      <TransferConfigCard />
      <RulesCard />
      <SellGroupsCard />
    </div>
  );
}

/** 注册默认积分（新用户注册即发放 经验/金币/人民币 三项初始值） */
function RegisterCreditsCard() {
  const t = useAdminT();
  const q = useQuery({ queryKey: ['register-credits'], queryFn: getRegisterCredits });
  const [credits, setCredits] = useState('');
  const [golds, setGolds] = useState('');
  const [rmbs, setRmbs] = useState('');

  useHydrateOnce(q.data, (d) => {
    setCredits(String(d.credits));
    setGolds(String(d.golds));
    setRmbs(String(d.rmbs));
  });

  const save = useAdminAction(() => putRegisterCredits({ credits: Number(credits), golds: Number(golds), rmbs: Number(rmbs) }), {
    ok: t('point_register_saved_tip', '已保存，新用户注册即按此发放'),
    invalidate: [['register-credits']],
  });

  const submit = () => {
    for (const [key, v] of [['credits_experience', credits], ['credits_gold', golds], ['point_register_rmbs_label', rmbs]] as const) {
      const n = asInt(v);
      if (n === null || n < 0) {
        save.setFlash({ tone: 'warn', text: t('point_reward_invalid', '{label}需为非负整数', { label: t(key) }) });
        return;
      }
    }
    save.mutate();
  };

  return (
    <Card title={t('point_register_card', '注册默认积分')}>
      {q.isError && <ErrorState error={q.error} />}
      {save.flash && <Alert tone={save.flash.tone}>{save.flash.text}</Alert>}
      {q.isLoading ? (
        <p className="py-6 text-center text-sm text-muted">{t('loading')}</p>
      ) : (
        <>
          <Field label={t('credits_experience', '经验')} hint={t('point_register_credits_hint', '新用户注册即发放的经验值')}>
            <Input type="number" min={0} value={credits} onChange={(e) => setCredits(e.target.value)} className="w-[160px]" />
          </Field>
          <Field label={t('credits_gold', '金币')} hint={t('point_register_golds_hint', '新用户注册即发放的金币数')}>
            <Input type="number" min={0} value={golds} onChange={(e) => setGolds(e.target.value)} className="w-[160px]" />
          </Field>
          <Field label={t('point_register_rmbs_unit', '狗币(单位:分)')} hint={t('point_register_rmbs_hint', '新用户注册即发放的狗币（分），100 分 = 1 狗币')}>
            <Input type="number" min={0} value={rmbs} onChange={(e) => setRmbs(e.target.value)} className="w-[160px]" />
          </Field>
          <div className="mt-3">
            <Button onClick={submit} loading={save.pending}>
              {t('point_save_setting', '保存设置')}
            </Button>
          </div>
        </>
      )}
    </Card>
  );
}

/* ---------------- 用户积分 ---------------- */

function UsersTab() {
  const t = useAdminT();
  const gn = useGroupName();
  const [sp, setQ] = useSetQuery();
  const page = Math.max(1, Number(sp.get('page') ?? 1) || 1);
  const type = sp.get('type') === 'uid' ? 'uid' : 'username';
  const keyword = sp.get('keyword') ?? '';
  const [searchType, setSearchType] = useState(type);
  const [searchKw, setSearchKw] = useState(keyword);

  const q = useQuery({
    queryKey: ['point-users', type, keyword, page],
    queryFn: () => getPointUsers({ type, keyword, page, size: PAGE_SIZE }),
  });
  const gq = useQuery({ queryKey: ['point-user-groups'], queryFn: getGroups });
  const groupName = (gid: number) => {
    const g = gq.data?.groups.find((x) => x.gid === gid);
    return g ? gn(g.gid, g.name) : String(gid);
  };

  const [target, setTarget] = useState<AdminUserRow | null>(null);
  const [amount, setAmount] = useState('');
  const adjust = useAdminAction(
    () => adjustPoint(target!.uid, Number(amount)),
    {
      ok: (d) => t('point_adjust_ok', '已调整「{name}」，当前余额 {credits}', { name: target?.username ?? target?.uid ?? '', credits: d.credits }),
      invalidate: [['point-users'], ['point-logs']],
    },
  );

  const submitAdjust = () => {
    if (!target) return;
    const n = asInt(amount);
    if (n === null || n === 0) {
      adjust.setFlash({ tone: 'warn', text: t('point_adjust_invalid', '变动值需为非零整数') });
      return;
    }
    adjust.mutate();
  };

  const search = () => setQ({ type: searchType, keyword: searchKw, page: '1' });
  const rows = q.data?.list ?? [];
  const totalPage = q.data?.totalPage ?? 1;

  return (
    <div className="space-y-3">
      {q.isError && <ErrorState error={q.error} />}
      {adjust.flash && <Alert tone={adjust.flash.tone}>{adjust.flash.text}</Alert>}

      {target && (
        <Card title={t('point_adjust_card', '调整积分 — {username}（UID {uid}，当前 {credits}）', { username: target.username ?? '', uid: target.uid, credits: target.credits })}>
          <Field label={t('point_adjust_amount_label', '变动值')} hint={t('point_adjust_amount_hint', '正数 = 增加积分，负数 = 扣减积分；将记一条「管理员调整」流水')}>
            <Input
              type="number"
              value={amount}
              placeholder={t('point_adjust_placeholder', '如 +100 或 -50')}
              onChange={(e) => setAmount(e.target.value)}
              className="w-[160px]"
            />
          </Field>
          <div className="mt-3 flex gap-2">
            <Button onClick={submitAdjust} loading={adjust.pending}>
              {t('point_adjust_confirm', '确认调整')}
            </Button>
            <Button variant="default" onClick={() => { setTarget(null); setAmount(''); }}>
              {t('cancel', '取消')}
            </Button>
          </div>
        </Card>
      )}

      <Card title={t('admin_credit_users', '用户积分')}>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <Select value={searchType} onChange={(e) => setSearchType(e.target.value)} className="w-[120px]">
            <option value="username">{t('username', '用户名')}</option>
            <option value="uid">UID</option>
          </Select>
          <Input
            value={searchKw}
            placeholder={searchType === 'uid' ? t('point_search_uid', '按 UID 精确查询') : t('point_search_username', '按用户名精确查询')}
            className="w-[200px]"
            onChange={(e) => setSearchKw(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && search()}
          />
          <Button onClick={search}>{t('search', '搜索')}</Button>
        </div>
        <Table head={[t('admin_group_id', 'ID'), t('username', '用户名'), t('user_group', '用户组'), t('thread', '主题'), t('reply', '回复'), t('credits_label', '经验'), t('golds_label', '金币'), t('operation', '操作')]} minWidth="min-w-[840px]">
          {rows.map((r) => (
            <tr key={r.uid}>
              <td className="tabular-nums">{r.uid}</td>
              <td>{r.username}</td>
              <td>{groupName(r.gid)}</td>
              <td className="tabular-nums">{r.threads}</td>
              <td className="tabular-nums">{r.posts}</td>
              <td className="tabular-nums">{r.credits}</td>
              <td className="tabular-nums">{fmtGold(r.golds)}</td>
              <td className="whitespace-nowrap">
                <Button
                  size="sm"
                  variant="default"
                  onClick={() => { setTarget(r); setAmount(''); }}
                >
                  {t('point_adjust_btn', '调整')}
                </Button>
              </td>
            </tr>
          ))}
        </Table>
        {rows.length === 0 && !q.isFetching && <p className="py-6 text-center text-sm text-muted">{t('point_no_match_users', '没有符合条件的用户。')}</p>}
        {totalPage > 1 && (
          <div className="mt-3 flex justify-end">
            <Pagination page={page} totalPage={totalPage} toPage={(p) => setQ({ type, keyword: keyword || undefined, page: String(p) })} />
          </div>
        )}
      </Card>
      <BalanceCard />
      <ToolsCard />
    </div>
  );
}

/* ---------------- 积分流水 ---------------- */

function Pagination({ page, totalPage, toPage }: { page: number; totalPage: number; toPage: (p: number) => void }) {
  const t = useAdminT();
  const btn = (p: number, text: string, disabled = false) => (
    <Button key={`${text}-${p}`} size="sm" variant="default" disabled={disabled} onClick={() => toPage(p)}>
      {text}
    </Button>
  );
  const parts: ReactNode[] = [];
  parts.push(btn(page - 1, t('last_page', '上一页'), page <= 1));
  parts.push(btn(page, `${page} / ${totalPage}`, true));
  parts.push(btn(page + 1, t('next_page', '下一页'), page >= totalPage));
  return <div className="flex gap-1">{parts}</div>;
}

function LogsTab() {
  const t = useAdminT();
  const [sp, setQ] = useSetQuery();
  const page = Math.max(1, Number(sp.get('page') ?? 1) || 1);
  const fUid = sp.get('uid') ?? '';
  const fReason = sp.get('reason') ?? '';
  const [uidInput, setUidInput] = useState(fUid);
  const [reasonInput, setReasonInput] = useState(fReason);

  const q = useQuery({
    queryKey: ['point-logs', fUid, fReason, page],
    queryFn: () => getPointLogs({ uid: Number(fUid) || undefined, reason: fReason || undefined, page, size: PAGE_SIZE }),
  });
  const rows = q.data?.list ?? [];
  const totalPage = q.data?.totalPage ?? 1;

  const reasonLabel = (reason: string): string => {
    switch (reason) {
      case 'thread': return t('create_thread', '发帖');
      case 'reply': return t('reply_btn', '回帖');
      case 'daily_first': return t('point_reason_daily_first', '每日首帖');
      case 'attach_purchase': return t('point_reason_attach_purchase', '购买附件');
      case 'attach_income': return t('point_reason_attach_income', '附件收益');
      case 'order': return t('point_reason_order', '会员订单');
      case 'admin': return t('point_reason_admin', '管理员调整');
      case 'register': return t('point_reason_register', '注册赠送');
      case 'thread_purchase': return t('point_reason_thread_purchase', '购买主题');
      case 'thread_income': return t('point_reason_thread_income', '主题收益');
      case 'transfer_out': return t('point_reason_transfer_out', '转出');
      case 'transfer_in': return t('point_reason_transfer_in', '转入');
      case 'digest': return t('digest_label', '精华');
      case 'checkin': return t('point_reason_checkin', '每日签到');
      case 'v_apply': return t('point_reason_v_apply', '加V申请');
      default: return reason;
    }
  };

  const search = () =>
    setQ({ uid: uidInput.trim() || undefined, reason: reasonInput || undefined, page: '1' });

  return (
    <div className="space-y-3">
      {q.isError && <ErrorState error={q.error} />}
      <Card title={t('admin_credit_logs', '积分流水')}>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <Input
            value={uidInput}
            placeholder={t('point_log_filter_uid', '按 UID 过滤')}
            className="w-[140px]"
            onChange={(e) => setUidInput(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && search()}
          />
          <Select value={reasonInput} onChange={(e) => setReasonInput(e.target.value)} className="w-[140px]">
            <option value="">{t('point_log_all_source', '全部来源')}</option>
            {REASON_KEYS.map((k) => (
              <option key={k} value={k}>
                {reasonLabel(k)}
              </option>
            ))}
          </Select>
          <Button onClick={search}>{t('point_filter_btn', '筛选')}</Button>
        </div>
        <Table head={[t('point_log_no', '流水号'), t('time_label', '时间'), 'UID', t('username', '用户名'), t('point_log_change', '变动'), t('point_log_balance', '变动后余额'), t('point_log_source', '来源')]} minWidth="min-w-[820px]">
          {rows.map((r) => (
            <tr key={r.logid}>
              <td className="tabular-nums">{r.logid}</td>
              <td className="whitespace-nowrap">{fmtDate(r.create_date)}</td>
              <td className="tabular-nums">{r.uid}</td>
              <td>{r.username ?? '—'}</td>
              <td>
                <Badge tone={r.change > 0 ? 'success' : 'secondary'}>{fmtChange(r.change)}</Badge>
              </td>
              <td className="tabular-nums">{r.balance}</td>
              <td>{reasonLabel(r.reason)}</td>
            </tr>
          ))}
        </Table>
        {rows.length === 0 && !q.isFetching && <p className="py-6 text-center text-sm text-muted">{t('point_no_match_logs', '没有符合条件的流水。')}</p>}
        {totalPage > 1 && (
          <div className="mt-3 flex justify-end">
            <Pagination
              page={page}
              totalPage={totalPage}
              toPage={(p) => setQ({ uid: fUid || undefined, reason: fReason || undefined, page: String(p) })}
            />
          </div>
        )}
      </Card>
      <PaylogCard />
      <RankCard />
    </div>
  );
}

export function PointsPage() {
  const t = useAdminT();
  const active = useActiveTab();
  const { pathname } = useLocation();
  /* 旧入口 /admin/points/income 已并入侧栏「收入」页：重定向，避免书签打开成空白积分设置 */
  if (pathname.startsWith('/admin/points/income')) return <Navigate to="/admin/income" replace />;
  return (
    <div className="space-y-3">
      <PageTitle>{POINT_TABS.find((x) => x.k === active)?.fallback ?? t('credits_label', '积分')}</PageTitle>
      <PointsTabs />
      {active === 'users' ? <UsersTab /> : active === 'log' ? <LogsTab /> : <SettingTab />}
    </div>
  );
}
