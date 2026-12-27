/**
 * 全站动态爪印背景：每次进入页面随机排布，位置 / 大小 / 角度 / 浓淡各不相同。
 *  - 仅在组件首次挂载时生成一次（路由切换不重排，避免翻页闪烁）；
 *  - 纯装饰层，pointer-events-none，不拦截任何点击；
 *  - 颜色走 --paw-ink（日间淡蓝灰 / 暗色浅色），透明度内联压低，只作背景质感。
 */
import { useMemo } from 'react';

interface Paw {
  left: number;
  top: number;
  size: number;
  rotate: number;
  opacity: number;
}

/** 单枚爪印轮廓（掌垫 + 四趾），填充色由 currentColor 接管 */
function PawMark() {
  return (
    <svg viewBox="0 0 66 66" className="block h-full w-full" aria-hidden="true">
      <g fill="currentColor">
        <ellipse cx="33" cy="41" rx="15" ry="12" />
        <circle cx="18" cy="25" r="6" />
        <circle cx="27" cy="17" r="6.5" />
        <circle cx="39" cy="17" r="6.5" />
        <circle cx="48" cy="25" r="6" />
      </g>
    </svg>
  );
}

export function PawBackground() {
  const paws = useMemo<Paw[]>(() => {
    if (typeof window === 'undefined') return [];
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    // 按视口面积估算密度，封顶避免大屏堆太多
    const count = Math.max(16, Math.min(38, Math.round((vw * vh) / 28000)));
    const list: Paw[] = [];
    for (let i = 0; i < count; i++) {
      list.push({
        left: Math.random() * 100,
        top: Math.random() * 100,
        size: 26 + Math.random() * 20, // 26 ~ 46px
        rotate: -25 + Math.random() * 50,
        opacity: 0.06 + Math.random() * 0.05, // 0.06 ~ 0.11
      });
    }
    return list;
  }, []);

  return (
    <div aria-hidden="true" className="pointer-events-none fixed inset-0 -z-10 overflow-hidden">
      {paws.map((p, i) => (
        <span
          key={i}
          className="absolute block text-[var(--paw-ink)]"
          style={{
            left: `${p.left}%`,
            top: `${p.top}%`,
            width: p.size,
            height: p.size,
            transform: `rotate(${p.rotate}deg)`,
            opacity: p.opacity,
          }}
        >
          <PawMark />
        </span>
      ))}
    </div>
  );
}
