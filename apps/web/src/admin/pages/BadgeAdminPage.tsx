/**
 * 徽章管理（0042）：
 *  - 徽章定义 CRUD：名称 / 图标(emoji 或图片 URL) / 颜色 / 等级 / 经验阈值 / 类型 / 注册默认 / 排序 / 启用。
 *  - 经验链（kind=exp）按 need_exp 自动授予；手动徽章（kind=manual）由管理员派发。
 *  - UserBadgeManager：用户编辑页内嵌的派发/收回面板。
 * 后台文案统一走 useAdminT（admin 命名空间，缺失时第二参中文兜底）。
 */
import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  createBadge,
  deleteBadge,
  getBadges,
  getUserBadges,
  grantUserBadge,
  revokeUserBadge,
  updateBadge,
  uploadBadgeIcon,
  type AdminBadgeRow,
  type BadgeInput,
} from '../api';
import { useAdminAction } from '../use-action';
import { useAdminT } from '../t';
import { Alert, Button, Card, Checkbox, ConfirmModal, Field, Input, Modal, PageTitle, Select, Table, Textarea } from '../ui';

interface BadgeForm {
  badgeId?: number;
  name: string;
  icon: string;
  color: string;
  level: string;
  needExp: string;
  needGold: string;
  description: string;
  kind: 'exp' | 'gold' | 'manual';
  isDefault: boolean;
  sort: string;
  enabled: boolean;
}

const EMPTY_FORM: BadgeForm = {
  name: '',
  icon: '🏅',
  color: '#f59e0b',
  level: '1',
  needExp: '0',
  needGold: '0',
  description: '',
  kind: 'manual',
  isDefault: false,
  sort: '0',
  enabled: true,
};

function toForm(b?: AdminBadgeRow): BadgeForm {
  if (!b) return { ...EMPTY_FORM };
  return {
    badgeId: b.badgeId,
    name: b.name,
    icon: b.icon,
    color: b.color,
    level: String(b.level),
    needExp: String(b.needExp),
    needGold: String(b.needGold ?? 0),
    description: b.description,
    kind: b.kind,
    isDefault: b.isDefault === 1,
    sort: String(b.sort),
    enabled: b.enabled === 1,
  };
}

function BadgeIcon({ icon, size = 22 }: { icon: string; size?: number }) {
  const src = String(icon ?? '');
  if (/^https?:\/\//i.test(src) || src.startsWith('/')) {
    return <img src={src} alt="" width={size} height={size} className="rounded object-cover" style={{ width: size, height: size }} />;
  }
  return <span style={{ fontSize: size, lineHeight: 1 }}>{src || '🏅'}</span>;
}

export function BadgeAdminPage() {
  const t = useAdminT();
  const q = useQuery({ queryKey: ['admin', 'badges'], queryFn: getBadges });
  const [editing, setEditing] = useState<BadgeForm | null>(null);
  const [deleting, setDeleting] = useState<AdminBadgeRow | null>(null);

  const saveAct = useAdminAction<{ badgeId: number }>(
    () => {
      if (!editing) return Promise.resolve({ badgeId: 0 });
      const payload: BadgeInput = {
        name: editing.name.trim(),
        icon: editing.icon.trim(),
        color: editing.color.trim(),
        level: Number(editing.level) || 0,
        needExp: Number(editing.needExp) || 0,
        needGold: Number(editing.needGold) || 0,
        description: editing.description.trim(),
        kind: editing.kind,
        isDefault: editing.isDefault ? 1 : 0,
        sort: Number(editing.sort) || 0,
        enabled: editing.enabled ? 1 : 0,
      };
      return editing.badgeId ? updateBadge(editing.badgeId, payload) : createBadge(payload);
    },
    { ok: t('admin_badge_saved', '保存成功'), invalidate: [['admin', 'badges']], onData: () => setEditing(null) },
  );

  const delAct = useAdminAction<{ badgeId: number }>(
    () => (deleting ? deleteBadge(deleting.badgeId) : Promise.resolve({ badgeId: 0 })),
    {
      ok: t('admin_badge_deleted', '删除成功'),
      invalidate: [['admin', 'badges']],
      onData: () => setDeleting(null),
    },
  );

  /* 徽章图标本地上传：选图 → dataURL → R2 site/badge/ → 回填 /files 直链（仅管理员） */
  const iconFileRef = useRef<HTMLInputElement>(null);
  const [iconUploading, setIconUploading] = useState(false);
  const [iconUploadErr, setIconUploadErr] = useState('');
  const onPickIcon = (file: File | undefined | null) => {
    if (!file) return;
    if (!/^image\/(png|jpe?g|gif|webp)$/.test(file.type)) {
      setIconUploadErr(t('admin_badge_upload_format', '仅支持 PNG / JPG / GIF / WebP 图片'));
      return;
    }
    if (file.size > 512 * 1024) {
      setIconUploadErr(t('admin_badge_upload_size', '图片需小于 512KB'));
      return;
    }
    setIconUploadErr('');
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        setIconUploading(true);
        const res = await uploadBadgeIcon(String(reader.result ?? ''));
        setEditing((prev) => (prev ? { ...prev, icon: res.url } : prev));
      } catch (e) {
        setIconUploadErr((e as Error).message || t('admin_badge_upload_failed', '上传失败'));
      } finally {
        setIconUploading(false);
        if (iconFileRef.current) iconFileRef.current.value = '';
      }
    };
    reader.readAsDataURL(file);
  };

  const list = q.data?.list ?? [];

  return (
    <div>
      <PageTitle>
        <span className="flex items-center justify-between gap-3">
          <span>{t('admin_badge_title', '徽章管理')}</span>
          <Button size="sm" onClick={() => setEditing({ ...EMPTY_FORM })}>
            + {t('admin_badge_create', '新建徽章')}
          </Button>
        </span>
      </PageTitle>

      {q.isError && <Alert tone="warn">{(q.error as Error).message}</Alert>}
      {saveAct.flash && <Alert tone={saveAct.flash.tone}>{saveAct.flash.text}</Alert>}
      {delAct.flash && <Alert tone={delAct.flash.tone}>{delAct.flash.text}</Alert>}

      <Card
        title={
          <span className="flex flex-wrap items-center justify-between gap-3">
            <span>{t('admin_badge_list_hint', '徽章列表（经验链 / 金币勋章按阈值自动授予；手动徽章在用户编辑页派发）')}</span>
            <Button size="sm" onClick={() => setEditing({ ...EMPTY_FORM })}>
              + {t('admin_badge_create', '新建徽章 / 勋章')}
            </Button>
          </span>
        }
      >
        <Table
          head={[
            t('admin_badge_col_icon', '图标'),
            t('admin_badge_col_name', '名称'),
            t('admin_badge_col_level', '等级'),
            t('admin_badge_col_need_exp', '阈值（经验/金币）'),
            t('admin_badge_col_kind', '类型'),
            t('admin_badge_col_default', '注册默认'),
            t('admin_badge_col_enabled', '启用'),
            t('admin_badge_col_count', '持有数'),
            t('admin_badge_col_sort', '排序'),
            t('admin_badge_col_action', '操作'),
          ]}
          minWidth="min-w-[980px]"
        >
          {list.map((b) => (
            <tr key={b.badgeId}>
              <td><BadgeIcon icon={b.icon} /></td>
              <td>
                <span className="font-medium" style={{ color: b.color }}>{b.name}</span>
                {b.description && <div className="mt-0.5 max-w-[260px] truncate text-xs text-muted-2" title={b.description}>{b.description}</div>}
              </td>
              <td className="tabular-nums">Lv.{b.level}</td>
              <td className="tabular-nums">{b.kind === 'gold' ? (b.needGold > 0 ? b.needGold : '—') : b.needExp > 0 ? b.needExp : '—'}</td>
              <td>{b.kind === 'exp' ? t('admin_badge_kind_exp', '经验链') : b.kind === 'gold' ? t('admin_badge_kind_gold', '金币勋章') : t('admin_badge_kind_manual', '手动')}</td>
              <td>{b.isDefault === 1 ? t('admin_badge_yes', '是') : t('admin_badge_no', '否')}</td>
              <td>{b.enabled === 1 ? t('admin_badge_yes', '是') : t('admin_badge_no', '否')}</td>
              <td className="tabular-nums">{b.userCount}</td>
              <td className="tabular-nums">{b.sort}</td>
              <td className="whitespace-nowrap">
                <Button size="sm" variant="default" onClick={() => setEditing(toForm(b))}>{t('admin_badge_edit', '编辑')}</Button>
                <Button size="sm" variant="danger" className="ml-1" onClick={() => setDeleting(b)}>{t('admin_badge_delete', '删除')}</Button>
              </td>
            </tr>
          ))}
          {list.length === 0 && (
            <tr><td colSpan={10} className="py-8 text-center text-muted">{t('admin_badge_empty', '暂无徽章，点击右上角「新建徽章」。')}</td></tr>
          )}
        </Table>
      </Card>

      <Modal
        open={!!editing}
        title={editing?.badgeId ? t('admin_badge_edit_title', '编辑徽章') : t('admin_badge_create_title', '新建徽章')}
        onClose={() => setEditing(null)}
        wide
        footer={
          <>
            <Button variant="default" onClick={() => setEditing(null)}>{t('cancel', '取消')}</Button>
            <Button loading={saveAct.pending} onClick={() => saveAct.mutate()}>{t('confirm', '确定')}</Button>
          </>
        }
      >
        {editing && (
          <div>
            <Field label={t('admin_badge_field_name', '徽章名称')} hint={t('admin_badge_field_name_hint', '≤30 字，前台徽章上显示')}>
              <Input value={editing.name} maxLength={30} onChange={(e) => setEditing({ ...editing, name: e.target.value })} placeholder={t('admin_badge_name_placeholder', '如：论坛达人')} />
            </Field>
            <Field label={t('admin_badge_field_icon', '图标')} hint={t('admin_badge_field_icon_hint', 'emoji（如 🏅）、粘贴图片 URL，或直接上传本地图片（PNG/JPG/GIF/WebP，≤512KB）')}>
              <div className="flex items-center gap-2">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded border border-line-soft bg-surface">
                  <BadgeIcon icon={editing.icon} size={22} />
                </span>
                <Input className="flex-1" value={editing.icon} onChange={(e) => setEditing({ ...editing, icon: e.target.value })} placeholder="🏅 https://…" />
                <input
                  ref={iconFileRef}
                  type="file"
                  accept="image/png,image/jpeg,image/gif,image/webp"
                  className="hidden"
                  onChange={(e) => onPickIcon(e.target.files?.[0])}
                />
                <Button type="button" size="sm" loading={iconUploading} onClick={() => iconFileRef.current?.click()}>
                  {t('admin_badge_upload', '上传图片')}
                </Button>
              </div>
              {iconUploadErr && <p className="mt-1 text-xs text-destructive">{iconUploadErr}</p>}
            </Field>
            <Field label={t('admin_badge_field_color', '主题色')} hint={t('admin_badge_field_color_hint', '#rrggbb，用于徽章描边/柔光/进度条')}>
              <div className="flex items-center gap-2">
                <input type="color" value={editing.color} onChange={(e) => setEditing({ ...editing, color: e.target.value })} className="h-9 w-12 cursor-pointer rounded border border-line-soft bg-transparent p-0.5" />
                <Input className="w-32" value={editing.color} onChange={(e) => setEditing({ ...editing, color: e.target.value })} />
              </div>
            </Field>
            <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-2">
              <Field label={t('admin_badge_field_level', '等级档位')} hint={t('admin_badge_field_level_hint', '越大越高；侧栏/帖子旁展示最高一枚')}>
                <Input type="number" min={0} max={999} value={editing.level} onChange={(e) => setEditing({ ...editing, level: e.target.value })} />
              </Field>
              {editing.kind === 'gold' ? (
                <Field label={t('admin_badge_field_need_gold', '金币阈值')} hint={t('admin_badge_field_need_gold_hint', '金币勋章：当前金币达到该值自动授予；0 = 注册即得（如小兵）')}>
                  <Input type="number" min={0} value={editing.needGold} onChange={(e) => setEditing({ ...editing, needGold: e.target.value })} />
                </Field>
              ) : (
                <Field label={t('admin_badge_field_need_exp', '经验阈值')} hint={t('admin_badge_field_need_exp_hint', '经验链：达到该经验自动授予；0 = 不按经验自动')}>
                  <Input type="number" min={0} value={editing.needExp} onChange={(e) => setEditing({ ...editing, needExp: e.target.value })} />
                </Field>
              )}
              <Field label={t('admin_badge_field_kind', '类型')}>
                <Select value={editing.kind} onChange={(e) => setEditing({ ...editing, kind: e.target.value as 'exp' | 'gold' | 'manual' })}>
                  <option value="manual">{t('admin_badge_kind_manual_opt', '手动徽章（管理员派发）')}</option>
                  <option value="exp">{t('admin_badge_kind_exp_opt', '经验链（按经验阈值自动授予）')}</option>
                  <option value="gold">{t('admin_badge_kind_gold_opt', '金币勋章（按金币阈值自动授予，军职）')}</option>
                </Select>
              </Field>
              <Field label={t('admin_badge_field_sort', '排序')} hint={t('admin_badge_field_sort_hint', '越小越靠前')}>
                <Input type="number" value={editing.sort} onChange={(e) => setEditing({ ...editing, sort: e.target.value })} />
              </Field>
            </div>
            <Field label={t('admin_badge_field_desc', '描述')} hint={t('admin_badge_field_desc_hint', '个人主页徽章墙/下一级提示展示，≤200 字')}>
              <Textarea value={editing.description} maxLength={200} onChange={(e) => setEditing({ ...editing, description: e.target.value })} />
            </Field>
            <Field label={t('admin_badge_field_options', '选项')}>
              <div className="flex flex-wrap gap-5">
                <Checkbox checked={editing.isDefault} onChange={(v) => setEditing({ ...editing, isDefault: v })} label={t('admin_badge_default_label', '注册即得（初级徽章）')} />
                <Checkbox checked={editing.enabled} onChange={(v) => setEditing({ ...editing, enabled: v })} label={t('admin_badge_enabled_label', '启用（前台可见）')} />
              </div>
            </Field>
          </div>
        )}
      </Modal>

      <ConfirmModal
        open={!!deleting}
        text={deleting ? t('admin_badge_delete_confirm', '确定删除徽章「{name}」吗？将同时移除所有用户的该徽章关联。', { name: deleting.name }) : ''}
        loading={delAct.pending}
        onCancel={() => setDeleting(null)}
        onConfirm={() => delAct.mutate()}
      />
    </div>
  );
}

/** 用户编辑页内嵌：徽章派发 / 收回 */
export function UserBadgeManager({ uid }: { uid: number }) {
  const t = useAdminT();
  const q = useQuery({ queryKey: ['admin', 'user-badges', uid], queryFn: () => getUserBadges(uid), enabled: uid > 0 });
  const [pick, setPick] = useState<number>(0);
  const [revokeId, setRevokeId] = useState<number | null>(null);
  const invalidate = [['admin', 'user-badges', uid]] as const;

  const grantAct = useAdminAction<{ granted: boolean }>(
    () => (pick ? grantUserBadge(uid, pick) : Promise.resolve({ granted: false })),
    { ok: t('admin_badge_granted', '徽章已派发'), invalidate },
  );
  const revokeAct = useAdminAction<{ granted: boolean }>(
    () => (revokeId ? revokeUserBadge(uid, revokeId) : Promise.resolve({ granted: false })),
    { ok: t('admin_badge_revoked', '徽章已收回'), invalidate, onData: () => setRevokeId(null) },
  );

  const data = q.data;
  const ownedIds = new Set((data?.owned ?? []).map((b) => b.badgeId));
  const grantable = (data?.defs ?? []).filter((d) => !ownedIds.has(d.badgeId));
  const revokeTarget = (data?.owned ?? []).find((b) => b.badgeId === revokeId) ?? null;

  return (
    <Card title={t('admin_badge_grant_title', '徽章派发')}>
      {q.isError && <Alert tone="warn">{(q.error as Error).message}</Alert>}
      {grantAct.flash && <Alert tone={grantAct.flash.tone}>{grantAct.flash.text}</Alert>}
      {revokeAct.flash && <Alert tone={revokeAct.flash.tone}>{revokeAct.flash.text}</Alert>}

      {data && (
        <p className="mb-3 text-sm text-muted-2">
          {t('admin_badge_user_summary', '用户：{name}（UID {uid}） · 经验 {credits} · 金币 {golds}', {
            name: data.user.username,
            uid: data.user.uid,
            credits: data.user.credits,
            golds: data.user.golds,
          })}
        </p>
      )}

      <div className="mb-3">
        <p className="mb-2 text-sm font-medium">{t('admin_badge_owned', '已拥有（{count}）', { count: data?.owned.length ?? 0 })}</p>
        {data?.owned.length ? (
          <div className="flex flex-wrap gap-2">
            {data.owned.map((b) => (
              <span key={b.badgeId} className="inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-xs" style={{ borderColor: `${b.color}66`, color: b.color, backgroundColor: `${b.color}14` }}>
                <span>{/^https?:\/\//i.test(b.icon) || b.icon.startsWith('/') ? <img src={b.icon} alt="" className="h-4 w-4 rounded object-cover" /> : b.icon}</span>
                {b.name}
                <button type="button" className="ml-1 text-muted hover:text-destructive" title={t('admin_badge_revoke', '收回')} onClick={() => setRevokeId(b.badgeId)}>
                  ✕
                </button>
              </span>
            ))}
          </div>
        ) : (
          <p className="text-xs text-muted-2">{t('admin_badge_owned_empty', '暂未拥有任何徽章。')}</p>
        )}
      </div>

      <div className="flex flex-wrap items-end gap-2">
        <Field label={t('admin_badge_grant_field', '派发徽章')} labelClass="sm:w-auto" controlClass="sm:w-auto">
          <Select className="w-[220px]" value={pick} onChange={(e) => setPick(Number(e.target.value))}>
            <option value={0}>{t('admin_badge_pick_placeholder', '选择徽章…')}</option>
            {grantable.map((d) => (
              <option key={d.badgeId} value={d.badgeId}>
                {d.icon} {d.name}（Lv.{d.level}）
              </option>
            ))}
          </Select>
        </Field>
        <Button size="sm" loading={grantAct.pending} disabled={!pick} onClick={() => grantAct.mutate()}>{t('admin_badge_grant_btn', '派发')}</Button>
      </div>
      {grantable.length === 0 && data && <p className="mt-2 text-xs text-muted-2">{t('admin_badge_all_owned', '所有启用中的徽章均已拥有。')}</p>}

      <ConfirmModal
        open={revokeId !== null}
        text={revokeTarget ? t('admin_badge_revoke_confirm', '确定收回用户的徽章「{name}」吗？', { name: revokeTarget.name }) : ''}
        loading={revokeAct.pending}
        onCancel={() => setRevokeId(null)}
        onConfirm={() => revokeAct.mutate()}
      />
    </Card>
  );
}
