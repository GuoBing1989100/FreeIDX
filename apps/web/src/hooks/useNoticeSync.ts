import { useEffect } from 'react';
import { fetchUnreadNotices } from '../lib/api';
import { useAuth } from '../store/auth';

/**
 * 未读消息同步（铃铛徽标）。
 * 改动前未读数只随 bootstrap 与「自己点消息」更新：别人回帖、别人引用、系统通知这类
 * 「被动事件」不刷新页面就永远看不到，用户侧表现就是「回复了帖子，消息没同步」。
 * 这里在登录态下每分钟拉一次轻量未读接口（1 条 COUNT），并在切回前台/窗口聚焦时立即补一次；
 * 后台标签页不发请求（visibilityState 判定），不给服务端增加无效轮询。
 */
export function useNoticeSync(): void {
  const uid = useAuth((s) => s.me?.uid ?? 0);
  const setUnreadNotices = useAuth((s) => s.setUnreadNotices);
  useEffect(() => {
    if (!uid) return;
    let stop = false;
    const tick = async (): Promise<void> => {
      try {
        const r = await fetchUnreadNotices();
        if (!stop) setUnreadNotices(r.unread);
      } catch {
        /* 超时/断网/会话失效都不打断：下一次轮询或 focus 自然补上 */
      }
    };
    const onActive = (): void => {
      if (document.visibilityState === 'visible') void tick();
    };
    void tick();
    const timer = window.setInterval(onActive, 60_000);
    document.addEventListener('visibilitychange', onActive);
    window.addEventListener('focus', onActive);
    return () => {
      stop = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onActive);
      window.removeEventListener('focus', onActive);
    };
  }, [uid, setUnreadNotices]);
}
