/**
 * 正文渲染器：dangerouslySetInnerHTML 之后，为每个 `<pre>` 代码块挂「复制」按钮，
 * 并把过长的代码块折叠成 22rem 高的预览（底部压暗渐变 + 「展开代码」按钮）。
 *
 * 为什么用 DOM 追加而不是渲染期拼 HTML：正文是服务端写时定稿的 message_fmt（含 code 块），
 * 前端拼字符串会把按钮也写成不可交互的静态节点；这里用 effect + 事件委托，刷新/换页时自愈。
 * 折叠阈值按实际渲染高度而不是行数判定：一行折成两行、窄屏长行都会把视觉高度放大，
 * 按行数切会「该折的没折、不该折的折了」。
 * 剪贴板：优先 navigator.clipboard（需 https/localhost），失败降级 textarea + execCommand。
 */
import { useEffect, useRef, type MouseEventHandler, type RefObject } from 'react';
import { useT } from '../lib/i18n';

const BTN_CLS =
  'absolute right-2 top-2 rounded-[3px] border border-[rgba(127,127,127,0.35)] bg-[rgba(255,255,255,0.85)] px-1.5 py-0.5 text-[11px] leading-none text-[#57606a] transition-colors hover:bg-white hover:text-brand';
/** 展开/收起按钮：排在复制按钮下方（top-9），折叠态用品牌色描边，一眼能找到 */
const FOLD_BTN_CLS =
  'absolute right-2 top-9 rounded-[3px] border border-brand/50 bg-[rgba(255,255,255,0.92)] px-1.5 py-0.5 text-[11px] font-medium leading-none text-brand transition-colors hover:bg-brand hover:text-white';
/** 折叠判定阈值（px）：超过就收成预览，避免整屏代码把楼层挤下去 */
const FOLD_MAX = 352;

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* 非安全上下文/权限拒绝 → 降级 */
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export interface PostBodyProps {
  html: string;
  className?: string;
  id?: string;
  onClick?: MouseEventHandler<HTMLElement>;
}

export function PostBody({ html, className, id, onClick }: PostBodyProps) {
  const ref = useRef<HTMLElement | null>(null);
  const t = useT();

  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    const btns: HTMLButtonElement[] = [];
    const foldBtns: HTMLButtonElement[] = [];
    for (const pre of Array.from(root.querySelectorAll('pre'))) {
      if (pre.querySelector('[data-code-copy]')) continue;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.codeCopy = '1';
      btn.className = BTN_CLS;
      btn.textContent = t('code_copy');
      /* pre 默认 static：定位基准要显式给，否则按钮跑到文章右上角 */
      if (getComputedStyle(pre).position === 'static') pre.style.position = 'relative';
      btn.addEventListener('click', () => {
        const code = pre.querySelector('code') ?? pre;
        void copyText(code.textContent ?? '').then((ok) => {
          btn.textContent = ok ? t('code_copied') : t('code_copy');
          if (ok) {
            window.setTimeout(() => {
              btn.textContent = t('code_copy');
            }, 1500);
          }
        });
      });
      pre.appendChild(btn);
      btns.push(btn);

      /* 长代码块折叠：先按未折叠态量高度，超阈值才加 code-folded（渐变由 CSS ::after 画） */
      if (pre.scrollHeight <= FOLD_MAX) continue;
      pre.classList.add('code-folded');
      pre.style.overflow = 'hidden';
      const foldBtn = document.createElement('button');
      foldBtn.type = 'button';
      foldBtn.dataset.codeFold = '1';
      foldBtn.className = FOLD_BTN_CLS;
      foldBtn.textContent = t('code_expand');
      foldBtn.addEventListener('click', () => {
        const folded = pre.classList.toggle('code-folded');
        /* 折叠态要 overflow:hidden 才截得住高度；展开态清掉内联样式，回到 CSS 的横向滚动 */
        pre.style.overflow = folded ? 'hidden' : '';
        foldBtn.textContent = folded ? t('code_expand') : t('code_collapse');
      });
      pre.appendChild(foldBtn);
      foldBtns.push(foldBtn);
    }
    return () => {
      for (const b of btns) b.remove();
      for (const b of foldBtns) b.remove();
    };
  }, [html, t]);

  return (
    <article
      ref={ref as RefObject<HTMLElement>}
      id={id}
      className={className}
      onClick={onClick}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
