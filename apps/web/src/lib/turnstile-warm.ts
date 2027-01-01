/**
 * 人机验证预热（性能项，2027-01）：登录/注册弹窗里那块 Turnstile 要现场拉
 * challenges.cloudflare.com 的 ~90KB 脚本，再起一个跨域 iframe，跨境实测 1~3s。
 * 用户点「登录」的体感就是「弹窗出来了，但验证区一直空着 / 点提交又提示没验证」。
 *
 * 所以：首次交互（点/按/触摸）之后再挑浏览器空闲时预取脚本 —— 首屏带宽先留给内容，
 * 用户真去登录时 `window.turnstile` 已就绪。预热失败不影响任何功能（弹窗打开时还会再试）。
 */
import { prewarmTurnstile } from '../components/Turnstile';

export function installTurnstileWarm(): void {
  if (typeof window === 'undefined') return;
  let done = false;
  const warm = () => {
    if (done) return;
    done = true;
    const ric = window.requestIdleCallback;
    if (typeof ric === 'function') ric(() => prewarmTurnstile(), { timeout: 2_000 });
    else window.setTimeout(prewarmTurnstile, 800);
  };
  /* 三个 once 监听互为兜底：鼠标用户先有 pointerover，触屏先有 pointerdown，键盘用户是 keydown */
  window.addEventListener('pointerdown', warm, { once: true, passive: true });
  window.addEventListener('pointerover', warm, { once: true, passive: true });
  window.addEventListener('keydown', warm, { once: true, passive: true });
}
