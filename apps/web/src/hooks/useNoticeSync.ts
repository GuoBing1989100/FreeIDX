import { useEffect } from 'react';
import { uiT, fetchUnreadNotices } from '../lib/api';
import { useAuth } from '../store/auth';

/** 我们自己加的前缀：`🔴`、`(3) `、`【有新消息未读】`；解析标题时循环剥掉再重算 */
const PREFIXES = [/^🔴\s*/, /^\(\d+\+?\)\s*/, /^【有新消息未读】\s*/];
/** 闪烁节奏：1s 一换，太快晃眼、太慢像没动静 */
const FLASH_MS = 1000;

/**
 * 未读消息同步（铃铛徽标 + 标签页标题闪烁）。
 * 改动前未读数只随 bootstrap 与「自己点消息」更新：别人回帖、别人引用、系统通知这类
 * 「被动事件」不刷新页面就永远看不到，用户侧表现就是「回复了帖子，消息没同步」。
 * 这里在登录态下每分钟拉一次轻量未读接口（1 条 COUNT），切回前台/窗口聚焦立即补一次，
 * 后台标签页不发请求；未读 > 0 时标签页标题在两个相位间闪烁：
 *   `🔴 (3) 站点标题` ⇄ `🔴 【有新消息未读】站点标题`
 *（红点常驻、文案交替：既能看见条数，也不会漏读那句提示）。
 */
export function useNoticeSync(): void {
  const uid = useAuth((s) => s.me?.uid ?? 0);
  const setUnreadNotices = useAuth((s) => s.setUnreadNotices);
  useEffect(() => {
    if (!uid) return;
    let stop = false;
    /* 心跳相位：0 = 带条数，1 = 「有新消息未读」；未读归零时停止闪烁并清掉前缀 */
    let phase = 0;
    let timer: number | undefined;

    const rawTitle = (): string => {
      let title = document.title;
      for (let pass = 0; pass < 3; pass += 1) {
        const before = title;
        for (const re of PREFIXES) title = title.replace(re, '');
        if (title === before) break;
      }
      return title;
    };
    const write = (): void => {
      const base = rawTitle();
      const n = useAuth.getState().me?.unreadNotices ?? 0;
      /* 红点 + 交替文案：静态 `(3)` 混在站点名里太容易被忽略，闪起来才看得见 */
      const head =
        n > 0 ? `🔴 ${phase ? `【${uiT('new_message_unread_tip')}】` : `(${n > 99 ? '99+' : n})`}` : '';
      const target = head ? `${head} ${base}` : base;
      if (document.title !== target) document.title = target;
    };
    const syncFlash = (): void => {
      const n = useAuth.getState().me?.unreadNotices ?? 0;
      if (n > 0 && timer === undefined) {
        timer = window.setInterval(() => {
          phase = phase ? 0 : 1;
          write();
        }, FLASH_MS);
      } else if (n <= 0 && timer !== undefined) {
        window.clearInterval(timer);
        timer = undefined;
        phase = 0;
      }
      write();
    };

    const tick = async (): Promise<void> => {
      try {
        const r = await fetchUnreadNotices();
        if (stop) return;
        setUnreadNotices(r.unread);
        syncFlash();
      } catch {
        /* 超时/断网/会话失效都不打断：下一次轮询或 focus 自然补上 */
      }
    };
    const onActive = (): void => {
      if (document.visibilityState === 'visible') void tick();
    };

    syncFlash();
    void tick();
    const poll = window.setInterval(onActive, 60_000);
    /* 路由切换会重设标题：监听 <title> 变更后再按当前相位补前缀（同值不赋值，不会自激） */
    const titleEl = document.querySelector('title');
    const mo = titleEl ? new MutationObserver(() => write()) : null;
    mo?.observe(titleEl as Node, { childList: true, characterData: true, subtree: true });
    document.addEventListener('visibilitychange', onActive);
    window.addEventListener('focus', onActive);
    return () => {
      stop = true;
      window.clearInterval(poll);
      if (timer !== undefined) window.clearInterval(timer);
      mo?.disconnect();
      document.removeEventListener('visibilitychange', onActive);
      window.removeEventListener('focus', onActive);
      /* 登出/卸载不留旧数字与闪烁 */
      document.title = rawTitle();
    };
  }, [uid, setUnreadNotices]);
}
