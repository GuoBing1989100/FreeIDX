import { describe, expect, it, vi } from 'vitest';
import { Code } from '@freeidx/shared';
import { guardFlood } from '../src/modules/write/flood';
import { AppError } from '../src/middleware/envelope';
import { t0 } from '../src/core/i18n';

/** 最小 Cache 替身：只实现 guardFlood 用到的 get/set */
function fakeCache() {
  const m = new Map<string, unknown>();
  return {
    get: vi.fn(async (k: string) => (m.has(k) ? m.get(k) : null)),
    set: vi.fn(async (k: string, v: unknown) => {
      m.set(k, v);
    }),
  };
}

describe('发帖/回帖频率闸', () => {
  it('首次通过，间隔内第二次被拒且提示剩余秒数', async () => {
    const cache = fakeCache();
    await guardFlood(cache as never, 7, 'thread', 60, t0);
    const err = await guardFlood(cache as never, 7, 'thread', 60, t0).catch((e) => e as AppError);
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe(Code.RATE_LIMITED);
    expect((err as AppError).message).toMatch(/60/); // 剩余秒数（首次刚记，剩 60）
  });

  it('不同作用域/不同用户互不影响：回帖间隔与同主题间隔独立', async () => {
    const cache = fakeCache();
    await guardFlood(cache as never, 7, 'reply', 20, t0);
    await guardFlood(cache as never, 8, 'reply', 20, t0); // 另一个用户
    await guardFlood(cache as never, 7, 'reply:9', 10, t0); // 另一个主题
    await expect(guardFlood(cache as never, 7, 'reply', 20, t0)).rejects.toBeInstanceOf(AppError);
  });

  it('间隔为 0 = 关闭该条限制，永不拒绝', async () => {
    const cache = fakeCache();
    for (let i = 0; i < 5; i += 1) await guardFlood(cache as never, 9, 'thread', 0, t0);
    expect(cache.set).not.toHaveBeenCalled();
  });

  it('缓存读异常时 fail-open（不把发帖打成 500）', async () => {
    const cache = { get: vi.fn(async () => { throw new Error('db down'); }), set: vi.fn() };
    await expect(guardFlood(cache as never, 9, 'thread', 60, t0)).resolves.toBeUndefined();
  });
});
