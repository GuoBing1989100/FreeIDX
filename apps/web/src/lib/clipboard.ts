/**
 * 复制文本：优先 navigator.clipboard（需 https / localhost），失败降级 textarea + execCommand
 * （局域网 http、老浏览器、以及隐私模式里 clipboard 被拒时都还有一条路）。
 * 正文代码块的「复制」与帖子的「分享」共用这一份，别各写一套。
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* 非安全上下文/权限拒绝 → 降级 */
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}
