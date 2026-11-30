/**
 * 「我的草稿」列表（本地草稿总览）：把 localStorage 里各版块发帖稿、各帖编辑稿一次列出来，
 * 支持逐条继续写 / 删除与一键清空。草稿只在本机，换设备或清浏览器数据后不会出现。
 */
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { clearComposeDraft, draftPlainText, listComposeDrafts, type DraftEntry } from '../lib/compose-draft';
import { fmtDate } from '../lib/api';
import { useT } from '../lib/i18n';
import { useAuth } from '../store/auth';
import { Icon } from './icons';
import { Button, cx } from './ui';

function scopeMeta(e: DraftEntry, forumName: (fid: number) => string): { kind: 'new' | 'edit'; title: string; to: string } {
  const m = /^(new|edit):(\d+)$/.exec(e.scope);
  const id = m ? Number(m[2]) : 0;
  if (m && m[1] === 'new') {
    return { kind: 'new', title: id > 0 ? forumName(id) : '—', to: id > 0 ? `/forum/${id}/new` : '/new' };
  }
  const subject = e.draft.subject || '—';
  return { kind: 'edit', title: subject, to: id > 0 ? `/thread/${id}?edit=1` : '/' };
}

export function DraftsPanel() {
  const t = useT();
  const me = useAuth((s) => s.me);
  const forumlist = useAuth((s) => s.forumlist);
  const [list, setList] = useState<DraftEntry[]>([]);
  const [busy, setBusy] = useState(false);

  const reload = () => setList(me ? listComposeDrafts(me.uid) : []);
  useEffect(() => {
    reload();
    // 同一标签页切回来时可能已在新窗口写过稿
    const onFocus = () => reload();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me?.uid]);

  const forumName = (fid: number) => forumlist.find((f) => f.fid === fid)?.name || `#${fid}`;

  if (!me) {
    return (
      <div className="px-5 py-10 text-center text-sm text-muted-foreground">{t('err_not_login')}</div>
    );
  }

  const removeOne = (scope: string) => {
    if (!window.confirm(t('draft_delete_confirm'))) return;
    clearComposeDraft(me.uid, scope);
    reload();
  };
  const removeAll = () => {
    if (!window.confirm(t('draft_clear_all_confirm'))) return;
    setBusy(true);
    list.forEach((e) => clearComposeDraft(me.uid, e.scope));
    setBusy(false);
    reload();
  };

  return (
    <div className="px-3 pb-4 pt-1">
      <div className="flex items-center justify-between gap-3 px-2 pb-2">
        <div className="text-[13px] text-muted-foreground">
          {list.length > 0 ? t('draft_count_tip').replace('{n}', String(list.length)) : ''}
        </div>
        {list.length > 0 && (
          <Button variant="outline" size="sm" disabled={busy} onClick={removeAll}>
            <Icon name="trash" className="size-3.5" />
            <span className="ml-1">{t('draft_clear_all')}</span>
          </Button>
        )}
      </div>

      {list.length === 0 ? (
        <div className="flex flex-col items-center gap-2 px-5 py-12 text-center">
          <Icon name="file" className="size-7 text-muted-foreground/60" />
          <div className="text-sm text-muted-foreground">{t('draft_empty')}</div>
        </div>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {list.map((e) => {
            const meta = scopeMeta(e, forumName);
            return (
              <li key={e.scope} className="rounded-xl border border-zh-line bg-card px-3 py-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={cx(
                      'rounded px-1.5 py-0.5 text-[11px] leading-none',
                      meta.kind === 'new' ? 'bg-brand/10 text-brand' : 'bg-[rgba(240,148,51,0.12)] text-[#c96a16] dark:text-[#ffb066]',
                    )}
                  >
                    {meta.kind === 'new' ? t('draft_kind_new') : t('draft_kind_edit')}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-sm font-semibold text-foreground">
                    {meta.kind === 'new' ? `${meta.title}` : meta.title}
                  </span>
                  <span className="text-[12px] tabular-nums text-muted-foreground">{e.draft.savedAt ? fmtDate(e.draft.savedAt / 1000) : ''}</span>
                </div>
                {e.draft.subject && meta.kind === 'new' && (
                  <div className="mt-1 truncate text-[13px] font-medium text-foreground/90">{e.draft.subject}</div>
                )}
                <div className="mt-1 line-clamp-2 text-[12px] leading-5 text-muted-foreground">
                  {draftPlainText(e.draft) || t('draft_no_body')}
                </div>
                <div className="mt-2 flex items-center gap-2">
                  <Link
                    to={meta.to}
                    className="inline-flex items-center gap-1 rounded-lg bg-brand px-2.5 py-1 text-[12px] text-white transition-opacity hover:opacity-90"
                  >
                    <Icon name="edit" className="size-3.5" />
                    {t('draft_continue')}
                  </Link>
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 rounded-lg border border-zh-line px-2.5 py-1 text-[12px] text-muted-foreground transition-colors hover:border-[#d92b2b]/50 hover:text-[#d92b2b]"
                    onClick={() => removeOne(e.scope)}
                  >
                    <Icon name="trash" className="size-3.5" />
                    {t('draft_delete')}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
