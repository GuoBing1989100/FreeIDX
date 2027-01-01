/** 登录/注册弹窗全局态（Zustand）：任意入口 openAuth 打开，AuthModal 消费显隐 */
import { create } from 'zustand';

type AuthTab = 'login' | 'register';

interface AuthModalState {
  open: boolean;
  tab: AuthTab;
  openAuth: (tab?: AuthTab) => void;
  closeAuth: () => void;
  /**
   * 登录成功后要去的地址（UX 项 D）：游客在列表里点帖子标题时被 lib/guest-guard.ts 拦下，
   * 原地址记在这里；登录/注册成功后 AuthModal 取走并跳转，用户不用回列表再点一次。
   * 一次性：closeAuth 与此处取用后都会清空，避免下次登录被莫名弹到上次那篇帖。
   */
  pendingPath: string | null;
  setPendingPath: (path: string | null) => void;
}

export const useAuthModal = create<AuthModalState>((set) => ({
  open: false,
  tab: 'login',
  openAuth: (tab = 'login') => set({ open: true, tab }),
  /* 关闭弹窗顺手清掉待跳转地址：用户取消登录后，下一次从别处登录不该被弹回旧帖 */
  closeAuth: () => set({ open: false, pendingPath: null }),
  pendingPath: null,
  setPendingPath: (pendingPath) => set({ pendingPath }),
}));
