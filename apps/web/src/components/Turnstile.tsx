/**
 * Cloudflare Turnstile 挂件（T2-10，人机验证替代图形验证码）。
 * sitekey 为空时不渲染、token 以 '' 回调；生产 sitekey 见下方默认值，CI 变量可覆盖。
 */
import { useEffect, useRef, useState } from 'react';
import { useT } from '../lib/i18n';

const SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js';

declare global {
  interface Window {
    turnstile?: {
      render: (
        el: HTMLElement | string,
        opts: {
          sitekey: string;
          callback: (token: string) => void;
          'expired-callback'?: () => void;
          'error-callback'?: () => void;
          theme?: 'light' | 'dark' | 'auto';
        },
      ) => string;
      remove?: (id: string) => void;
    };
  }
}

/** sitekey 是公开值（前端 JS 本就暴露）；CI 变量 VITE_TURNSTILE_SITEKEY 可覆盖此默认 */
const FALLBACK_SITEKEY = '0x4AAAAAAHI6poeLU7zXxalY';

function turnstileSitekey(): string {
  // 用 || 而非 ??：CI 未配变量时注入的是空串，?? 不会回落默认值
  return import.meta.env.VITE_TURNSTILE_SITEKEY || FALLBACK_SITEKEY;
}

export function turnstileDisabled(): boolean {
  return !turnstileSitekey();
}

function loadScript(): Promise<boolean> {
  if (typeof document === 'undefined') return Promise.resolve(false);
  if (window.turnstile) return Promise.resolve(true);
  return new Promise((resolve) => {
    const existing = document.querySelector<HTMLScriptElement>(`script[src^="${SCRIPT_SRC}"]`);
    const onReady = () => resolve(true);
    if (existing) {
      // 已存在 script：若它已加载完毕，load 事件不会再触发，只挂监听会让 Promise 永不 resolve
      // → turnstile.render 不执行 → 表单被「请完成验证」永久拦下；故先按 readyState 判定。
      // TS lib.dom 的 HTMLScriptElement 未声明 readyState（运行时存在），故按结构读取
      const ready = (existing as { readyState?: string }).readyState;
      const done = ready === 'complete' || ready === 'loaded';
      if (done || window.turnstile) {
        resolve(true);
        return;
      }
      existing.addEventListener('load', onReady, { once: true });
      existing.addEventListener('error', () => resolve(false), { once: true });
      return;
    }
    const s = document.createElement('script');
    s.src = `${SCRIPT_SRC}?render=explicit`;
    s.async = true;
    s.defer = true;
    s.onload = onReady;
    s.onerror = () => resolve(false);
    document.head.appendChild(s);
  });
}

interface TurnstileProps {
  onToken: (token: string) => void;
}

/**
 * 预热：脚本（≈90KB）与 iframe 是登录弹窗里最慢的一段，跨境实测 1~3s。
 * 首屏空闲或用户首次交互后先把它拉下来，点开弹窗时 `window.turnstile` 已就绪，验证区几乎即时出现。
 * 纯优化：失败就退回“打开弹窗时再加载”的老路径。
 */
export function prewarmTurnstile(): void {
  if (!turnstileSitekey()) return;
  void loadScript();
}

export function Turnstile({ onToken }: TurnstileProps) {
  const sitekey = turnstileSitekey();
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const tokenCb = useRef(onToken);
  tokenCb.current = onToken;
  /* 脚本/挂件就位前先画一块等高占位：否则验证区从 0 高度突然撑开，看起来像“点了没反应” */
  const [ready, setReady] = useState(false);
  /* 重挂计数：挑战请求偶发失败时官方只在挂件里显示「故障排除」链接，没有重试入口 */
  const [nonce, setNonce] = useState(0);
  const [dead, setDead] = useState(false);
  const fails = useRef(0);

  useEffect(() => {
    if (!sitekey) {
      // 禁用态：占位表单仍需 token ⇒ 以空串放行
      tokenCb.current('');
      return;
    }
    let widgetId = '';
    let cancelled = false;
    let timer = 0;
    void loadScript().then((ok) => {
      if (cancelled || !ok || !ref.current || !window.turnstile) return;
      widgetId = window.turnstile.render(ref.current, {
        sitekey,
        callback: (t) => tokenCb.current(t),
        'expired-callback': () => tokenCb.current(''),
        'error-callback': () => {
          tokenCb.current('');
          /* 只清 token 不重挂就是死路：挂件永久停在「验证失败」，提交被「请完成验证」拦住，
             用户只能刷新整页。前两次自动退避重挂，仍失败则给一个手动重试入口。 */
          fails.current += 1;
          if (fails.current <= 2) {
            timer = window.setTimeout(() => {
              if (!cancelled) setNonce((n) => n + 1);
            }, 700 * fails.current);
          } else {
            setDead(true);
          }
        },
      });
      setReady(true);
    });
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      if (widgetId && window.turnstile?.remove) window.turnstile.remove(widgetId);
    };
  }, [sitekey, nonce]);

  if (!sitekey) return null;
  return (
    <div className="relative my-2 min-h-[65px]">
      <div ref={ref} className="cf-turnstile" />
      {!ready && (
        <div className="absolute inset-0 flex items-center justify-center rounded-[4px] border border-dashed border-zh-line text-xs text-muted-foreground">
          {t('loading')}
        </div>
      )}
      {dead && (
        <button
          type="button"
          className="mt-1 text-xs text-brand hover:underline"
          onClick={() => {
            fails.current = 0;
            setDead(false);
            setNonce((n) => n + 1);
          }}
        >
          {t('retry_btn')}
        </button>
      )}
    </div>
  );
}
