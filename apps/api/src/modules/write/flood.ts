/**
 * 发帖/回帖频率闸（防真人灌水）。
 *
 * 人机验证只能挡机器人，挡不住登录用户手动连发；这里按「用户 + 动作」记一个时间戳，
 * 未到间隔直接拒绝并告知剩余秒数（不写库、不占积分、不触发审核）。
 *
 * - 发帖：同一用户两次发主题 ≥ postInterval（默认 60s）
 * - 回帖：同一用户两次回帖 ≥ replyInterval（默认 20s）
 * - 同主题连续回帖：同一用户在同一 tid 下 ≥ replySameInterval（默认 10s）
 * 三个值都来自后台设置，0 = 关闭该条限制。
 *
 * 时间戳存 bbs_cache（L2 D1，强一致，跨节点/跨 isolate 都有效），宁可多一次读写也不放水；
 * 读写失败一律 fail-open（缓存故障不能把发帖打成 500）。
 */
import { Code } from '@freeidx/shared';
import { AppError } from '../../middleware/envelope';
import type { Cache } from '../../core/cache';
import type { ApiT } from '../../core/i18n';

/** 秒级时间戳键：flood:<scope>:<uid> */
function floodKey(scope: string, uid: number): string {
  return `flood:${scope}:${uid}`;
}

/**
 * 执行一次闸门检查并记录当下时间（通过后才记）。
 * @returns 通过时返回 undefined；未通过抛 RATE_LIMITED（message 含剩余秒数）
 */
export async function guardFlood(
  cache: Cache,
  uid: number,
  scope: string,
  seconds: number,
  t: ApiT,
): Promise<void> {
  if (!(seconds > 0) || uid <= 0) return;
  const key = floodKey(scope, uid);
  const now = Math.floor(Date.now() / 1000);
  let last = 0;
  try {
    last = Number((await cache.get<number>(key)) ?? 0) || 0;
  } catch {
    return; // fail-open：读不到历史就不拦
  }
  const left = last + seconds - now;
  if (last > 0 && left > 0) {
    throw new AppError(Code.RATE_LIMITED, t('write.tooFast', { n: left }));
  }
  try {
    // TTL 给 2 倍间隔即可：过期后本来就不再拦截
    await cache.set(key, now, seconds * 2);
  } catch {
    /* fail-open */
  }
}
