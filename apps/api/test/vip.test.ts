import { describe, expect, it } from 'vitest';
import { GroupId } from '@freeidx/shared';
import { isVipThread, vipThreadAccess } from '../src/modules/thread/vip';

/**
 * VIP 专属帖口径：标题公开可见，详情仅 VIP 组可进；作者本人、管理员(gid=1)、超版(gid=2) 豁免。
 * 与付费购买墙独立、可叠加——先过身份墙，再过购买墙。
 */
describe('isVipThread：VIP 专属标记', () => {
  it('vip_only=1 → VIP 帖；0/空/缺省 → 普通帖', () => {
    expect(isVipThread({ vip_only: 1 })).toBe(true);
    expect(isVipThread({ vip_only: '1' })).toBe(true);
    expect(isVipThread({ vip_only: 0 })).toBe(false);
    expect(isVipThread({ vip_only: undefined })).toBe(false);
    expect(isVipThread(null)).toBe(false);
  });
});

describe('vipThreadAccess：身份豁免与准入', () => {
  const thread = { uid: 10 };

  it('作者本人可访问', () => {
    expect(vipThreadAccess(thread, { uid: 10, gid: GroupId.LEVEL1 })).toBe(true);
  });

  it('管理员 / 超版豁免访问', () => {
    expect(vipThreadAccess(thread, { uid: 99, gid: GroupId.ADMIN })).toBe(true);
    expect(vipThreadAccess(thread, { uid: 98, gid: GroupId.SUPER_MOD })).toBe(true);
  });

  it('VIP 组可访问', () => {
    expect(vipThreadAccess(thread, { uid: 7, gid: GroupId.VIP })).toBe(true);
  });

  it('普通组与游客拒绝', () => {
    expect(vipThreadAccess(thread, { uid: 5, gid: GroupId.LEVEL1 })).toBe(false);
    expect(vipThreadAccess(thread, { uid: 0, gid: GroupId.GUEST })).toBe(false);
  });
});
