/**
 * 游客内容锁 · 点击拦截（2027-01）：
 * 页面里 /thread/ 与 /forum/ 的链接遍布列表、顶栏、侧栏、宫格，逐个改成按钮既啰嗦又容易漏。
 * 这里在 document 捕获阶段拦一次：游客点这类链接不跳转，直接开登录弹窗（登录后留在原页）。
 *
 * 只拦「普通左键单点」：中键/⌘/Ctrl/Shift 多开标签页放行，避免把浏览器的既有行为改坏；
 * 直链进入（地址栏、分享链接）由 App.tsx 的 GuestGate 接住，两条路径合起来才算封住。
 */
import { useEffect } from 'react';
import { useAuth } from '../store/auth';
import { useAuthModal } from '../store/authModal';

const GUARDED = /^\/(?:thread|forum)\//;

export function useGuestLinkGuard(): void {
  const me = useAuth((s) => s.me);
  useEffect(() => {
    if (me) return;
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as HTMLElement | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!a) return;
      const href = a.getAttribute('href') ?? '';
      if (!GUARDED.test(href)) return;
      e.preventDefault();
      e.stopPropagation();
      useAuthModal.getState().openAuth('login');
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, [me]);
}
