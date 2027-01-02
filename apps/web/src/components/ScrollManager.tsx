/**
 * 路由切换时的滚动位置管理。
 *
 * 起因（用户反馈「点进帖子落在页面最底部」）：这是纯前端路由，换页不会自动回顶。
 * 浏览器会把上一条历史记录的 scrollY 硬套到新页面上，新页面比旧页面短时就被夹到
 * 最大滚动位置 —— 于是从滚到很深的版块列表点进一个回帖少的帖子，直接停在最底部。
 *
 * 规则：
 *  - PUSH / REPLACE（点链接、翻页、搜索、版块切换）→ 回到顶部；
 *  - POP（浏览器后退/前进）→ 交给浏览器自己还原，别抢；
 *  - URL 带 #pid-123 这类锚点时优先滚到锚点：楼层是异步渲染的，元素可能还没出现，
 *    这里按 120ms 轮询重试一小会儿，命中就停（深链进帖、通知跳楼层都靠它）。
 */
import { useEffect } from 'react';
import { useLocation, useNavigationType } from 'react-router';

/** 锚点重试：60 次 × 120ms ≈ 7s，覆盖首屏数据 + 分包慢的情况 */
const ANCHOR_TRIES = 60;
const ANCHOR_INTERVAL = 120;

export function ScrollManager() {
  const { pathname, hash } = useLocation();
  const navType = useNavigationType();

  useEffect(() => {
    const id = hash.replace(/^#/, '');
    if (id) {
      let tries = 0;
      let stopped = false;
      let timer = 0;
      /* 存量通知里存的是老格式 `#152`（消息 HTML 已落库，改不掉）：
         纯数字就按当前 DOM 约定 `pid-152` 找一次，新旧链接都跳得到。 */
      const alias = /^\d+$/.test(id) ? `pid-${id}` : '';
      const tick = () => {
        if (stopped) return;
        const el = document.getElementById(id) ?? (alias ? document.getElementById(alias) : null);
        if (el) {
          el.scrollIntoView({ block: 'start' });
          return;
        }
        if (tries++ >= ANCHOR_TRIES) return;
        timer = window.setTimeout(tick, ANCHOR_INTERVAL);
      };
      tick();
      return () => {
        stopped = true;
        window.clearTimeout(timer);
      };
    }
    if (navType !== 'POP') window.scrollTo(0, 0);
    return undefined;
  }, [pathname, hash, navType]);

  return null;
}
