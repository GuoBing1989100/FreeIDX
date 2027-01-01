/**
 * 游客内容锁 · 点击拦截（2027-01）：
 * 页面里 /thread/ 与 /forum/ 的链接遍布列表、顶栏、侧栏、宫格，逐个改成按钮既啰嗦又容易漏。
 * 这里在 document 捕获阶段拦一次：游客点这类链接不跳转，直接开登录弹窗，
 * 并把原地址交给 authModal.pendingPath——登录成功后自动跳过去（而不是留在列表页再点一遍）。
 *
 * 只拦「普通左键单点」：中键/⌘/Ctrl/Shift 多开标签页放行，避免把浏览器的既有行为改坏；
 * 直链进入（地址栏、分享链接）由 App.tsx 的 GuestGate 接住，两条路径合起来才算封住。
 *
 * 登录态在点击那一刻用 `useAuth.getState()` 现读，不在 effect 闭包里存快照：
 * 闭包快照要等 React 重渲染才刷新，登录成功到重渲染之间点一下仍会被拦下来、又弹登录框。
 */
import { useEffect } from 'react';
import { useAuth } from '../store/auth';
import { useAuthModal } from '../store/authModal';

const GUARDED = /^\/(?:thread|forum)\//;

export function useGuestLinkGuard(): void {
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (useAuth.getState().me) return;
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as HTMLElement | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!a) return;
      const href = a.getAttribute('href') ?? '';
      if (!GUARDED.test(href)) return;
      e.preventDefault();
      e.stopPropagation();
      /* 记下用户本来要去的地址：登录成功后 AuthModal 直接跳过去（UX 项 D） */
      useAuthModal.getState().setPendingPath(href);
      useAuthModal.getState().openAuth('login');
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, []);
}
