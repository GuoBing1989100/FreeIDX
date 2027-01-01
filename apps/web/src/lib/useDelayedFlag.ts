/**
 * 延迟标志：active 连续为真超过 delay 毫秒才返回 true，active 转假立刻回落。
 * 用途是把「瞬间的加载」和「真的卡住了」区分开——3.5s 内的网络波动不该在界面上闪提示。
 */
import { useEffect, useState } from 'react';

export function useDelayedFlag(active: boolean, delay: number): boolean {
  const [flag, setFlag] = useState(false);
  useEffect(() => {
    if (!active) {
      setFlag(false);
      return;
    }
    const id = setTimeout(() => setFlag(true), delay);
    return () => clearTimeout(id);
  }, [active, delay]);
  return flag;
}
