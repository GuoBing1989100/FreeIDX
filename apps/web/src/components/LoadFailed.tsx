/**
 * 统一「加载失败」态（UX 项 A/E）：
 * 以前各页把异常对象直接 `(q.error as Error).message` 打进红字——弱网用户看到的
 * 是「请求超时」「Failed to fetch」「服务器错误(-2)」这类技术话术，既看不懂也不知道下一步做什么。
 * 现在统一成：一句人话标题 + 一句建议 + 一个「再试一次」按钮；业务错的具体原因退到小字，
 * 只给真的要排查的人看，不再占据视觉主位。
 */
import { Button } from './ui';
import { Icon } from './icons';
import { useT } from '../lib/i18n';
import { loadFailedDetail } from '../lib/errors';

export function LoadFailed({
  error,
  onRetry,
  retrying = false,
  compact = false,
}: {
  error: unknown;
  onRetry?: () => void;
  retrying?: boolean;
  /** 嵌在卡片/列表里的窄版（不占整页高度） */
  compact?: boolean;
}) {
  const t = useT();
  const detail = loadFailedDetail(error);

  if (compact) {
    return (
      <div className="flex flex-col items-center gap-2 px-5 py-8 text-center">
        <Icon name="warning" className="size-6 text-brand" />
        <p className="text-sm font-medium">{t('load_failed_title')}</p>
        <p className="text-xs leading-5 text-muted-foreground">{t('load_failed_hint')}</p>
        {detail && <p className="text-[11px] text-lt-grey">{detail}</p>}
        {onRetry && (
          <Button size="sm" className="mt-1" loading={retrying} onClick={onRetry}>
            {t('retry_btn')}
          </Button>
        )}
      </div>
    );
  }

  return (
    <div className="theme-zh mx-auto w-full max-w-[520px] px-4 py-10">
      <div className="zh-card px-6 py-9 text-center">
        <Icon name="warning" className="mx-auto size-10 text-brand" />
        <p className="mt-4 text-base font-bold">{t('load_failed_title')}</p>
        <p className="mt-2 text-sm leading-6 text-muted-foreground">{t('load_failed_hint')}</p>
        {detail && <p className="mt-2 text-xs text-lt-grey">{detail}</p>}
        {onRetry && (
          <Button className="mt-5" loading={retrying} onClick={onRetry}>
            {t('retry_btn')}
          </Button>
        )}
      </div>
    </div>
  );
}
