/**
 * 违禁词 / 字数闸门（2027-01，core/sensitive.ts）：
 *  - 规整化命中：中间插空格、零宽字符、* _ ~、全角、大小写都不放过；
 *  - 主题标题也过词表（拦正文不拦标题 = 把词挪到标题继续发）；
 *  - 字数上下限按可见字数（去标签、不计空格）判定，0 = 不限；
 *  - 总开关关闭 / 站长（gid=1）不拦；
 *  - 编辑路径 skipLength：只过词表，避免存量短帖改一个字被拦。
 * 依赖用最小桩：loadSensitive 只读 bbs_kv 一行，assertContent 不需要别的 IO。
 */
import { describe, expect, it } from 'vitest';
import { AppError } from '../src/middleware/envelope';
import {
  EMPTY_SENSITIVE,
  SENSITIVE_KEY,
  assertContent,
  foldText,
  normalizeCfg,
  normalizeWords,
  plainText,
  scanAllSensitive,
  scanSensitive,
  visibleLen,
  type SensitiveCfg,
} from '../src/core/sensitive';

/** 桩：db 只回答一条 bbs_kv，cache 全 miss（每次走 loader，便于逐用例换配置） */
function depsOf(cfg: SensitiveCfg | null) {
  const db = {
    prepare: () => ({
      bind: () => ({
        first: async () => (cfg ? { v: JSON.stringify(cfg) } : null),
      }),
    }),
  };
  const cache = {
    hasLoaded: () => false,
    getLoaded: () => null,
    putLoaded: () => {},
    get: async () => null,
    set: async () => {},
    del: async () => {},
  };
  return { db, cache } as unknown as Parameters<typeof assertContent>[0];
}

/** 桩 t：把 params 直接拼进 key，便于断言文案里带出了命中词/阈值 */
const t = ((key: string, params?: Record<string, string | number>) =>
  params ? `${key}:${Object.values(params).join(',')}` : key) as unknown as Parameters<typeof assertContent>[2];

const cfg = (patch: Partial<SensitiveCfg> = {}): SensitiveCfg => ({
  ...EMPTY_SENSITIVE,
  on: 1,
  words: ['赌博', '代开发票'],
  ...patch,
});

describe('foldText / plainText', () => {
  it('去掉空格、零宽字符、插字符号，全角转半角并小写', () => {
    expect(foldText('赌 博')).toBe('赌博');
    expect(foldText('赌\u200b博')).toBe('赌博');
    expect(foldText('赌*博')).toBe('赌博');
    expect(foldText('ＤＵ博')).toBe('du博');
    expect(foldText('DuBo')).toBe('dubo');
  });

  it('保留标点（不跨句拼接），plainText 去标签并解实体', () => {
    expect(foldText('不。要')).toBe('不。要');
    expect(plainText('<p>a&amp;b</p><script>bad()</script>').trim()).toBe('a&b');
  });

  it('字数按可见字符算，HTML 标签与空白不计', () => {
    expect(visibleLen('<p>你好 世界</p>')).toBe(4);
    expect(visibleLen('<p>&nbsp;ab</p>')).toBe(2);
  });
});

describe('词表规整', () => {
  it('去空行、去重（按折叠值）、丢弃超长串', () => {
    const out = normalizeWords([' 赌博 ', '赌*博', '', 'A', 'a', 'x'.repeat(40), 123]);
    expect(out).toEqual(['赌博', 'A']);
  });

  it('配置读入时钳制：on 只认 1，负数/0 字数归零', () => {
    expect(normalizeCfg({ on: '1', minChars: -5, maxChars: 0, words: ['赌博'] })).toEqual({
      on: 1,
      words: ['赌博'],
      minChars: 0,
      maxChars: 0,
    });
  });
});

describe('scanSensitive', () => {
  it('命中返回原始词条，未命中返回 null', () => {
    const c = cfg();
    expect(scanSensitive(c, '<p>快来 赌 博 吧</p>')).toBe('赌博');
    expect(scanSensitive(c, '正常聊技术')).toBeNull();
  });

  it('后缀词也算命中（AC 失败链继承）', () => {
    expect(scanSensitive(cfg({ words: ['开发票', '代开发票'] }), '代开发票找我')).not.toBeNull();
  });

  it('scanAll 返回全部命中（后台试跑用）', () => {
    expect(scanAllSensitive(cfg(), '赌博 + 代开发票')).toEqual(['赌博', '代开发票']);
  });
});

describe('assertContent', () => {
  it('正文命中即抛 VALIDATION_ERROR，并带出命中词', async () => {
    await expect(assertContent(depsOf(cfg()), 2, t, '', '来玩赌博')).rejects.toThrowError(/write\.sensitiveBlocked:赌博/);
  });

  it('标题命中同样拒绝', async () => {
    await expect(assertContent(depsOf(cfg()), 2, t, '代开发票', '正常正文')).rejects.toThrowError(
      /write\.sensitiveBlocked:代开发票/,
    );
  });

  it('字数上下限：低于下限、超过上限都拒', async () => {
    await expect(assertContent(depsOf(cfg({ words: [], minChars: 5 })), 2, t, '', '太短')).rejects.toThrowError(
      /write\.contentTooShort:5/,
    );
    await expect(assertContent(depsOf(cfg({ words: [], maxChars: 3 })), 2, t, '', '一二三四')).rejects.toThrowError(
      /write\.contentTooLongLimit:3/,
    );
  });

  it('开关关闭 / 无配置 / 站长豁免：一律放行', async () => {
    await expect(assertContent(depsOf(cfg({ on: 0 })), 2, t, '赌博', '赌博')).resolves.toBeUndefined();
    await expect(assertContent(depsOf(null), 2, t, '赌博', '赌博')).resolves.toBeUndefined();
    await expect(assertContent(depsOf(cfg({ minChars: 50 })), 1, t, '赌博', '赌博')).resolves.toBeUndefined();
  });

  it('编辑路径 skipLength：只过词表，不校验字数', async () => {
    await expect(
      assertContent(depsOf(cfg({ words: [], minChars: 10 })), 2, t, '', '短', { skipLength: true }),
    ).resolves.toBeUndefined();
    await expect(
      assertContent(depsOf(cfg({ minChars: 10 })), 2, t, '', '赌博', { skipLength: true }),
    ).rejects.toThrowError(AppError);
  });

  it('配置存储键固定为 sensitive:cfg', () => {
    expect(SENSITIVE_KEY).toBe('sensitive:cfg');
  });
});
