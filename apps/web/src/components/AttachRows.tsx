/**
 * 楼层附件行（主题首帖 Attaches 与 PostCard 共用）：
 *  - 免费图片 → `GET /api/attachments/:aid/preview` 内联预览（新窗口）；
 *  - 文件与付费图片（price>0）→ `GET /api/attachments/:aid/download`，由服务端做
 *    allowdown + 付费主题未购 + 付费附件扣分 + 回复可见四重校验。
 * 详情接口刻意不下发 R2 对象 key，因此此处不存在 `/files/attach/*` 直链，
 * 付费/权限/回复可见附件无法被匿名直取（付费附件的预览同样需购买）。
 * lockedCount>0（当前用户未解锁回复可见）时，在可见附件上方渲染锁定条 + 「去回复」，
 * 按钮带 data-focus-reply，由详情页的全局点击委托滚动并聚焦回帖框。
 */
import { useState } from 'react';
import type { AttachItem } from '@freeidx/shared';
import { downloadAttachment } from '../lib/api';
import { useT } from '../lib/i18n';
import { Icon } from './icons';

function kb(bytes: number): string {
  return bytes >= 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${bytes} B`;
}

export function AttachRows({ attaches, lockedCount = 0 }: { attaches: AttachItem[]; lockedCount?: number }) {
  const t = useT();
  const [busyAid, setBusyAid] = useState(0);
  const [err, setErr] = useState('');

  /** 附件售价（优先详情接口下发的统一 price，回退旧 credits 字段） */
  const priceOf = (a: AttachItem): number => (typeof a.price === 'number' && a.price > 0 ? a.price : a.credits ?? 0);
  const currencyOf = (a: AttachItem): string => {
    const type = a.priceType ?? (a.golds ? 2 : a.rmbs ? 3 : 1);
    return type === 2 ? t('credits_gold') : type === 3 ? t('credits_rmb') : t('credits_experience');
  };

  const download = async (a: AttachItem) => {
    const price = priceOf(a);
    /* 作者本人 / 管理员 / 超版 / 版主 / VIP 免扣（exempt），或已购买（paid）：直接下载，不弹确认 */
    if (price > 0 && !a.exempt && !a.paid) {
      if (!window.confirm(t('download_attach_price_confirm', { price, currency: currencyOf(a) }))) return;
    }
    setBusyAid(a.aid);
    setErr('');
    try {
      await downloadAttachment(a.aid);
    } catch (e) {
      setErr(e instanceof Error ? e.message : t('download_failed'));
    } finally {
      setBusyAid(0);
    }
  };

  return (
    <>
      {lockedCount > 0 && (
        <div className="mx-1 my-1 flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-dashed border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          <span className="flex min-w-0 items-center gap-2">
            <Icon name="lock" className="size-3.5 shrink-0" />
            <span className="min-w-0 truncate">{t('attach_locked_by_reply', { count: lockedCount })}</span>
          </span>
          <button
            type="button"
            data-focus-reply
            className="shrink-0 rounded-[4px] px-2 py-0.5 font-medium text-brand transition-colors hover:bg-brand/10"
          >
            {t('hide_locked_btn')}
          </button>
        </div>
      )}
      {attaches.map((a) =>
        a.isimage && priceOf(a) <= 0 ? (
          <a
            key={a.aid}
            className="flex flex-wrap items-center justify-between gap-3 rounded-[4px] px-3 py-2 transition-colors hover:bg-zh-row-hover"
            href={`/api/attachments/${a.aid}/preview`}
            target="_blank"
            rel="noreferrer"
          >
            <span className="flex min-w-0 items-center gap-2">
              <Icon name="eye" className="size-3.5 shrink-0 text-lt-grey" />
              <span className="min-w-0 truncate text-sm text-zh-deep-link">{a.orgfilename}</span>
            </span>
            <span className="flex shrink-0 items-center gap-2 text-xs text-lt-grey">{kb(a.filesize)}</span>
          </a>
        ) : (
          <button
            key={a.aid}
            type="button"
            disabled={busyAid === a.aid}
            className="flex w-full flex-wrap items-center justify-between gap-3 rounded-[4px] px-3 py-2 text-left transition-colors hover:bg-zh-row-hover disabled:opacity-60"
            onClick={() => void download(a)}
          >
            <span className="flex min-w-0 items-center gap-2">
              <Icon name="file" className="size-3.5 shrink-0 text-lt-grey" />
              <span className="min-w-0 truncate text-sm text-zh-deep-link">{a.orgfilename}</span>
            </span>
            <span className="flex shrink-0 items-center gap-2 text-xs text-lt-grey">
              {kb(a.filesize)}
              {priceOf(a) > 0 && !a.exempt && !a.paid ? (
                <span className="font-medium text-destructive">{t('attach_price_tag', { price: priceOf(a), currency: currencyOf(a) })}</span>
              ) : null}
              {busyAid === a.aid ? t('downloading_dots') : t('download_dots')}
            </span>
          </button>
        ),
      )}
      {err && <p className="px-3 pb-1 text-xs text-destructive">{err}</p>}
    </>
  );
}
