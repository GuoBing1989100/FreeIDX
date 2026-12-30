/**
 * VIP 专属主题口径（与付费墙并列的另一道身份墙）。
 *
 * vip_only=1：标题在列表/公开页可见，详情仅 VIP 组可进入；作者本人、管理员(gid=1)、
 * 超版(gid=2) 豁免。与付费位 content_buy 独立、可叠加——先过 VIP 身份墙，再过购买墙。
 */
import { GroupId } from '@freeidx/shared';

/** 主题是否为 VIP 专属 */
export function isVipThread(thread: { vip_only?: number | string | null } | null | undefined): boolean {
  return Number(thread?.vip_only ?? 0) > 0;
}

/** 访问者是否有权进入 VIP 专属主题（作者 / 管理员 / 超版豁免，其余需 VIP 组） */
export function vipThreadAccess(
  thread: { uid: number | string },
  viewer: { uid: number; gid: number },
): boolean {
  const isAuthor = viewer.uid > 0 && Number(thread.uid) === viewer.uid;
  return (
    isAuthor ||
    viewer.gid === GroupId.ADMIN ||
    viewer.gid === GroupId.SUPER_MOD ||
    viewer.gid === GroupId.VIP
  );
}
