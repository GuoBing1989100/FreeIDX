/**
 * 全局网络提示条（UX 项 B）：断网 / 慢网两条状态，固定贴顶、不遮内容。
 *
 * 慢网判定用 React Query 的聚合 isFetching + 3.5s 延迟：用户在空白或骨架屏上等过 3.5s 时，
 * 大概率是移动网那一跳在重传，这时告诉他「正在换线路重试」，比让他怀疑站点坏了要好。
 * 只做提示，不接管数据流：重试次数与退避在 lib/query-client.ts，超时在 lib/api.ts。
 */
import { useEffect, useState } from 'react';
import { useIsFetching } from '@tanstack/react-query';
import { Icon } from './icons';
import { useT } from '../lib/i18n';
import { useDelayedFlag } from '../lib/useDelayedFlag';

const SLOW_HINT_MS = 3500;

export function NetStatus() {
  const t = useT();
  const fetching = useIsFetching();
  const slow = useDelayedFlag(fetching > 0, SLOW_HINT_MS);

  /* 浏览器 online/offline 只覆盖「系统层断网」（飞行模式、拔网线）；信号差但连着网时它不会触发，
   * 那种情况交给上面的慢网判定。恢复联网后 React Query 自己会重试，这里不额外触发请求。 */
  const [online, setOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine));
  /** 断网→恢复时闪一下「已恢复」，让用户知道不用再点重试了 */
  const [recovering, setRecovering] = useState(false);
  useEffect(() => {
    const on = () => {
      setOnline(true);
      setRecovering(true);
    };
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);
  useEffect(() => {
    if (!recovering) return;
    const id = setTimeout(() => setRecovering(false), 2500);
    return () => clearTimeout(id);
  }, [recovering]);

  const text = !online ? t('net_offline_hint') : recovering ? t('net_online_hint') : slow ? t('net_slow_hint') : null;
  if (!text) return null;

  const tone = !online || slow ? 'bg-[#fff7e6] text-[#8a5a00]' : 'bg-[#eafaf0] text-[#0f6b3a]';
  return (
    <div
      role="status"
      aria-live="polite"
      className={`fixed inset-x-0 top-0 z-[1350] flex items-center justify-center gap-2 px-4 py-2 text-[13px] ${tone}`}
    >
      <Icon name={!online ? 'plug' : slow ? 'refresh' : 'check'} className={`size-4${slow ? ' animate-spin' : ''}`} />
      <span className="truncate">{text}</span>
    </div>
  );
}
