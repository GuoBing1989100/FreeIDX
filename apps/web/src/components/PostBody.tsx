/**
 * 正文渲染器：dangerouslySetInnerHTML 之后，为每个 `<pre>` 代码块挂「复制」按钮，
 * 并把过长的代码块折叠成 22rem 高的预览（底部压暗渐变 + 「展开代码」按钮）。
 *
 * 为什么用 DOM 追加而不是渲染期拼 HTML：正文是服务端写时定稿的 message_fmt（含 code 块），
 * 前端拼字符串会把按钮也写成不可交互的静态节点；这里用 effect + 事件委托，刷新/换页时自愈。
 * 折叠阈值按实际渲染高度而不是行数判定：一行折成两行、窄屏长行都会把视觉高度放大，
 * 按行数切会「该折的没折、不该折的折了」。
 * 剪贴板：优先 navigator.clipboard（需 https/localhost），失败降级 textarea + execCommand。
 * 正文图片：CSS 已按高度封顶（26rem），但截图里的字要看清就得点开原尺寸 ——
 * 点击大图弹全屏浮层（点任意处/ESC 关闭），小图与表情、引用块头像不接管。
 */
import { useEffect, useRef, type MouseEventHandler, type RefObject } from 'react';
import { useT } from '../lib/i18n';

const BTN_CLS =
  'absolute right-2 top-2 rounded-[3px] border border-[rgba(127,127,127,0.35)] bg-[rgba(255,255,255,0.85)] px-1.5 py-0.5 text-[11px] leading-none text-[#57606a] transition-colors hover:bg-white hover:text-brand';
/** 展开/收起按钮：排在复制按钮下方（top-9），折叠态用品牌色描边，一眼能找到 */
const FOLD_BTN_CLS =
  'absolute right-2 top-9 rounded-[3px] border border-brand/50 bg-[rgba(255,255,255,0.92)] px-1.5 py-0.5 text-[11px] font-medium leading-none text-brand transition-colors hover:bg-brand hover:text-white';
/** 代码块折叠阈值（px）：超过就收成预览，避免整屏代码把楼层挤下去 */
const FOLD_MAX = 352;
/**
 * 整楼折叠阈值（px，约一屏高）：很多人把 PHP/日志**直接粘成纯文本**而不插代码块，
 * `<pre>` 一个都没有，楼层照样占两屏；这里兜底把过长正文收成 26rem 预览。
 */
const FOLD_BODY_MAX = 672;
/** 整楼折叠按钮：底部居中胶囊（z-[1] 保证盖在渐变遮罩之上） */
const BODY_BTN_CLS =
  'absolute bottom-2 left-1/2 z-[1] -translate-x-1/2 rounded-full border border-brand/40 bg-[rgba(255,255,255,0.95)] px-3.5 py-1 text-[12px] font-medium leading-none text-brand shadow-[0_2px_8px_rgba(0,0,0,0.08)] transition-colors hover:bg-brand hover:text-white';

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
    /* 整楼折叠只兜底「回帖」：主题首帖（#thread-first-post）是这帖的脸面，进来就被截一半、
       还可能有付费/回复可见块的「支付/去回复」按钮，一律不整楼折叠。
       另外若已有折叠中的代码块，说明「长」是代码块的锅、由上面的按钮负责，
       也不再整楼折叠（否则两个「展开」叠在一起，用户不知道该点哪个）。 */
    let bodyBtn: HTMLButtonElement | null = null;
    const isFirstPost = root.id === 'thread-first-post';
    if (!isFirstPost && !root.querySelector('pre.code-folded') && root.scrollHeight > FOLD_BODY_MAX) {
      root.classList.add('post-folded');
      if (getComputedStyle(root).position === 'static') root.style.position = 'relative';
      bodyBtn = document.createElement('button');
      bodyBtn.type = 'button';
      bodyBtn.dataset.bodyFold = '1';
      bodyBtn.className = BODY_BTN_CLS;
      bodyBtn.textContent = t('post_expand');
      bodyBtn.addEventListener('click', (e) => {
        /* 楼层本身有点击处理（图片灯箱等）：不拦的话点「展开」会顺带打开图片 */
        e.stopPropagation();
        const folded = root.classList.toggle('post-folded');
        bodyBtn!.textContent = folded ? t('post_expand') : t('post_collapse');
      });
      root.appendChild(bodyBtn);
    }
    /* 正文图片：点开看原尺寸。
       判定阈值用原始像素（480×380）而不是渲染尺寸 —— 被 CSS 压到 26rem 的大截图渲染后并不大，
       但内容密度高，正是最需要点开看的；表情（em_icon）、引用块里的小头像不算。 */
    let mask: HTMLDivElement | null = null;
    const closeMask = () => {
      mask?.remove();
      mask = null;
      document.removeEventListener('keydown', onMaskKey);
    };
    const onMaskKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') closeMask();
    };
    const openZoom = (src: string, alt: string) => {
      closeMask();
      mask = document.createElement('div');
      mask.className = 'img-zoom-mask';
      const big = document.createElement('img');
      big.className = 'img-zoom-img';
      big.src = src;
      big.alt = alt;
      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'img-zoom-close';
      closeBtn.textContent = '✕';
      closeBtn.setAttribute('aria-label', t('close_label'));
      mask.append(big, closeBtn);
      /* 点遮罩/图/按钮都关：看图时不用瞄准那个 ✕ */
      mask.addEventListener('click', closeMask);
      document.addEventListener('keydown', onMaskKey);
      document.body.appendChild(mask);
    };
    const zoomable = (img: HTMLImageElement): boolean =>
      !img.classList.contains('em_icon') &&
      !img.closest('a') &&
      !img.closest('blockquote') &&
      (img.naturalWidth >= 480 || img.naturalHeight >= 380);
    const onImgClick = (ev: MouseEvent) => {
      const el = ev.target as HTMLElement | null;
      if (!el || el.tagName !== 'IMG') return;
      const img = el as HTMLImageElement;
      if (!zoomable(img)) return;
      ev.preventDefault();
      openZoom(img.currentSrc || img.src, img.alt);
    };
    const onImgLoad = (ev: Event) => {
      const img = ev.target as HTMLImageElement;
      if (img.tagName === 'IMG' && zoomable(img)) img.classList.add('img-zoomable');
    };
    for (const img of Array.from(root.querySelectorAll('img'))) {
      if (img.complete && zoomable(img)) img.classList.add('img-zoomable');
      img.addEventListener('load', onImgLoad);
    }
    root.addEventListener('click', onImgClick);

    return () => {
      for (const b of btns) b.remove();
      for (const b of foldBtns) b.remove();
      bodyBtn?.remove();
      root.classList.remove('post-folded');
      root.style.position = '';
      root.removeEventListener('click', onImgClick);
      for (const img of Array.from(root.querySelectorAll('img'))) img.removeEventListener('load', onImgLoad);
      closeMask();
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
