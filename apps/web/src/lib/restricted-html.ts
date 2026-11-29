/**
 * 论坛自定义标记的前端渲染（与后端 shared.redact* 同口径）：
 *  - [hide]…[/hide]：回复可见段。后端对「未回复/游客」只下发空标记（内容已被剥离），
 *    这里把空标记渲染成提示框；对作者与已回复者（hiddenVisible=true）则渲染带标识的内容块。
 *  - [ttPay] 的渲染在 ThreadPage.renderPayHtml（需要价格/购买态，耦合更重）。
 */
const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export interface HideRenderOptions {
  /** 当前访问者能否看到隐藏内容（作者 / 已回复过本帖的登录用户） */
  visible: boolean;
  /** 未解锁时的标题文案 */
  title: string;
  /** 未解锁时的按钮文案 */
  btn: string;
}

/** 隐藏段的两种形态：锁定提示框（带「去回复」锚点）/ 已解锁内容块 */
export function renderHideHtml(html: string, o: HideRenderOptions): string {
  return html.replace(/\[hide\]([\s\S]*?)\[\/hide\]/gi, (_all, inner: string) => {
    if (o.visible) {
      return (
        '<div class="alert alert-info my-4 rounded-[5px] border border-[rgba(64,158,255,0.28)] bg-[rgba(64,158,255,0.08)] px-4 py-2.5 text-sm leading-6">' +
        '<div class="mb-1 text-xs font-medium text-brand" data-hide-badge>🔒 ' +
        esc(o.title) +
        '</div>' +
        inner +
        '</div>'
      );
    }
    return (
      '<div class="alert alert-warning my-4 rounded-[5px] bg-[rgba(230,162,60,0.14)] px-4 py-3 text-sm leading-6 text-[#a4681a]">' +
      '<div class="font-medium">🔒 ' +
      esc(o.title) +
      '</div>' +
      '<button type="button" data-focus-reply class="mt-2 rounded-[4px] bg-[#e6a23c] px-3 py-1.5 text-xs text-white transition-colors hover:bg-[#d4941f]">' +
      esc(o.btn) +
      '</button>' +
      '</div>'
    );
  });
}
