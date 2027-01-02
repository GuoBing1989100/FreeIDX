/**
 * 通知里的楼层锚点：必须和前端 PostCard 的 DOM id（`pid-<pid>`）对齐。
 * 老实现写成 `/thread/66#152`，而页面上根本没有 id="152" 的元素，点通知进来
 * 既跳不到楼层、哈希也被当成无效目标 —— 用户只能自己从头翻。
 */
import { describe, it, expect } from 'vitest';
import { noticeReplyHtml, noticeQuoteHtml } from '../src/core/notice';

describe('notice 楼层锚点', () => {
  it('回复通知指向 #pid-<pid>', () => {
    const html = noticeReplyHtml(66, '关于云听FM', 152, '网页和 app 里的源我用黄鸟抓包过');
    expect(html).toContain('/thread/66#pid-152');
    expect(html).not.toContain('/thread/66#152"');
  });

  it('引用通知两个入口都指向 #pid-<pid>', () => {
    const html = noticeQuoteHtml(66, '关于云听FM', 152, '被引用的原话', '新回复的内容');
    expect(html.match(/\/thread\/66#pid-152/g)?.length).toBe(2);
  });
});
