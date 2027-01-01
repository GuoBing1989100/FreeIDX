/**
 * 游客内容锁（2027-01）：站长要求游客只看得到列表里的帖子标题，正文/版块/搜索一律要登录。
 * 直链打开 /thread/:tid、/forum/:fid、/search 时由本组件接管，给登录/注册入口，
 * 而不是 404、空白或一闪而过的错误提示；列表里点击标题的拦截见 lib/guest-guard.ts。
 *
 * 用 zh-card 版式与全站一致：图标 + 标题 + 说明 + 两个按钮（登录主色 / 注册描边）。
 */
import { useAuthModal } from '../store/authModal';
import { Icon } from './icons';
import { Button } from './ui';
import { useT } from '../lib/i18n';

export function GuestLock({ variant }: { variant: 'thread' | 'forum' | 'search' }) {
  const openAuth = useAuthModal((s) => s.openAuth);
  const t = useT();
  return (
    <div className="theme-zh mx-auto max-w-[560px] px-4 py-10">
      <div className="zh-card px-6 py-10 text-center">
        <Icon name="lock" className="mx-auto size-11 text-brand" />
        <p className="mt-4 text-lg font-bold">{t('guest_lock_title')}</p>
        <p className="mt-2 text-sm leading-6 text-muted-foreground">
          {variant === 'forum' ? t('guest_lock_forum') : t('guest_lock_thread')}
        </p>
        {/* 说清「登录完会回到这一页」：直链场景由 App.tsx 的 GuestGate 就地解锁，
            列表里点标题被拦下来的场景由 lib/guest-guard.ts 记下原地址，登录成功后跳过去。 */}
        <p className="mt-2 text-xs leading-6 text-lt-grey">{t('guest_lock_extra')}</p>
        <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
          <Button onClick={() => openAuth('login')}>{t('guest_lock_login')}</Button>
          <Button variant="outline" onClick={() => openAuth('register')}>
            {t('guest_lock_register')}
          </Button>
        </div>
      </div>
    </div>
  );
}
