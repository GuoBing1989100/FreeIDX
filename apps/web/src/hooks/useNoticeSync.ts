import { useEffect } from 'react';
import { fetchUnreadNotices } from '../lib/api';
import { useAuth } from '../store/auth';

/** 前缀格式 `(3) `；99+ 沿用铃铛口径 */
const TITLE_PREFIX = /^\(\d+\+?\)\s*/;

/** 把未读数写进浏览器标签页标题：`(3) Dog(狗)区 - …`。去前缀后重算，页面自己改标题（换路由）也能续上 */
function applyTitleBadge(): void {
  const raw = document.title.replace(TITLE_PREFIX, '');
  const n = useAuth.getState().me?.unreadNotices ?? 0;
  const target = n > 0 ? `(${n > 99 ? '99+' : n}) ${raw}` : raw;
  if (document.title !== target) document.title = target;
}

/**
 * 未读消息同步（铃铛徽标 + 标签页标题）。
 * 改动前未读数只随 bootstrap 与「自己点消息」更新：别人回帖、别人引用、系统通知这类
 * 「被动事件」不刷新页面就永远看不到，用户侧表现就是「回复了帖子，消息没同步」。
 * 这里在登录态下每分钟拉一次轻量未读接口（1 条 COUNT），并在切回前台/窗口聚焦时立即补一次；
 * 后台标签页不发请求（visibilityState 判定），不给服务端增加无效轮询。
 * 同时把未读数写到 document.title，最小化/切去别的标签也能一眼看到新消息。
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
        if (stop) return;
        setUnreadNotices(r.unread);
        applyTitleBadge();
      } catch {
        /* 超时/断网/会话失效都不打断：下一次轮询或 focus 自然补上 */
      }
    };
    const onActive = (): void => {
      if (document.visibilityState === 'visible') void tick();
    };
    applyTitleBadge();
    void tick();
    const timer = window.setInterval(onActive, 60_000);
    /* 路由切换会重设标题：监听 <title> 变更后再补前缀（写回值相同时不再赋值，不会自激） */
    const titleEl = document.querySelector('title');
    const mo = titleEl ? new MutationObserver(() => applyTitleBadge()) : null;
    mo?.observe(titleEl as Node, { childList: true, characterData: true, subtree: true });
    document.addEventListener('visibilitychange', onActive);
    window.addEventListener('focus', onActive);
    return () => {
      stop = true;
      window.clearInterval(timer);
      mo?.disconnect();
      document.removeEventListener('visibilitychange', onActive);
      window.removeEventListener('focus', onActive);
      /* 登出/卸载不留旧数字 */
      document.title = document.title.replace(TITLE_PREFIX, '');
    };
  }, [uid, setUnreadNotices]);
}
