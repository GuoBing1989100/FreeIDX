/**
 * 路由懒加载的 Suspense 回落（§10.2）。
 * 页面 chunk 首次进入时短暂占位；复用现有「居中灰字」样式口径（与 Button loading / 列表 isPending 一致），
 * 不引入新视觉与布局跳动。
 * 文案：默认取前台翻译器；后台传 label（useAdminT 的结果），避免后台界面语言回落成站点前台语言。
 */
import { useEffect } from 'react';
import { useT } from '../lib/i18n';
import { reloadForNewAssets } from '../lib/chunk-reload';

/** 回落持续超过该时长视为「chunk 卡住/旧壳引用已删资产」，整页刷新取新版本（reloadForNewAssets 自带 10s 节流） */
const STUCK_MS = 20_000;

export function PageLoading({ label }: { label?: string }) {
  const t = useT();
  /* 发版窗口里的经典僵局：旧 index.html 指向已下线的 chunk，import 既不 reject 也不 resolve，
     Suspense 回落会永久停留。这里给一个兜底：20s 仍停在回落就整页刷新一次。 */
  useEffect(() => {
    const id = window.setTimeout(() => reloadForNewAssets(), STUCK_MS);
    return () => window.clearTimeout(id);
  }, []);
  return <p className="py-10 text-center text-sm text-lt-grey">{label ?? t('loading')}</p>;
}
