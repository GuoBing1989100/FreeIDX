/**
 * 站点 logo 上传载荷：在浏览器里等比缩到「顶栏实际需要的 2 倍高」，再交给服务端落 R2。
 *
 * 为什么必须在前端做（与 favicon-payload 同因）：Worker 没有图片缩放能力，原图直传的后果是
 * 每次刷新顶栏都要为一张 42px 高的图下载整张原图 —— 线上实测 116KB / 1.3~4s，用户看到的就是
 * "刷新后先显示原版 FreeIDX 字标，等一下才变回自己的 logo"。
 *
 * 顶栏渲染高度 42px（themes/light/Layout.tsx），页脚 36px，登录页 36px：
 * 取 2× 屏所需的 96px 高即可清晰；宽高比保持原图，不裁切（logo 多为横版字标）。
 * 编码优先 WebP（带透明通道，体积约为 PNG 的 1/5），浏览器不支持时回落 PNG。
 */
const MAX_HEIGHT = 96;
/** 超宽横版字标的上限，避免 4000px 宽的长条也按 96 高导出成大图 */
const MAX_WIDTH = 720;
/** 低于这个体积且高度已达标就原样上传，不必重新编码（避免二次压缩损失） */
const KEEP_BYTES = 24 * 1024;

function readAsDataUrl(file: File): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result));
    fr.onerror = () => reject(new Error('read failed'));
    fr.readAsDataURL(file);
  });
}

export async function buildLogoDataUrl(file: File): Promise<string> {
  /* GIF 会丢动画、SVG 无法用 canvas 重编码：这两类原样上传 */
  if (file.type === 'image/gif' || file.type === 'image/svg+xml') return readAsDataUrl(file);
  try {
    const bitmap = await createImageBitmap(file);
    try {
      let { width, height } = bitmap;
      if (height <= MAX_HEIGHT && width <= MAX_WIDTH && file.size <= KEEP_BYTES) {
        return await readAsDataUrl(file);
      }
      const scale = Math.min(MAX_HEIGHT / height, MAX_WIDTH / width, 1);
      width = Math.max(1, Math.round(width * scale));
      height = Math.max(1, Math.round(height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('no 2d context');
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(bitmap, 0, 0, width, height);
      const webp = canvas.toDataURL('image/webp', 0.92);
      /* 不支持 WebP 编码的浏览器会静默返回 PNG data URL，这里无需额外判断 */
      return webp.startsWith('data:image/webp') || webp.startsWith('data:image/png') ? webp : canvas.toDataURL('image/png');
    } finally {
      bitmap.close();
    }
  } catch {
    /* 解不出来（老浏览器 / 损坏文件）：原样上传，行为与改动前一致 */
    return readAsDataUrl(file);
  }
}

/**
 * 版块图标上传载荷：等比缩到最长边 96px（前台实际显示 17px，2× 屏 34px，96 足够锐）。
 *
 * 线上实测：一张 1100px 的 /files/forum/1.jpg 有 36KB，而它在版块导航里只占 17×17 ——
 * 首屏每多一个版块就多背一次原图。与 logo 同一套理由，这里单独给一档更小的尺寸。
 */
const ICON_MAX_SIDE = 96;

export async function buildForumIconDataUrl(file: File): Promise<string> {
  if (file.type === 'image/gif' || file.type === 'image/svg+xml') return readAsDataUrl(file);
  try {
    const bitmap = await createImageBitmap(file);
    try {
      let { width, height } = bitmap;
      if (Math.max(width, height) <= ICON_MAX_SIDE && file.size <= 12 * 1024) return await readAsDataUrl(file);
      const scale = Math.min(ICON_MAX_SIDE / Math.max(width, height), 1);
      width = Math.max(1, Math.round(width * scale));
      height = Math.max(1, Math.round(height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('no 2d context');
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(bitmap, 0, 0, width, height);
      const webp = canvas.toDataURL('image/webp', 0.92);
      return webp.startsWith('data:image/webp') || webp.startsWith('data:image/png') ? webp : canvas.toDataURL('image/png');
    } finally {
      bitmap.close();
    }
  } catch {
    return readAsDataUrl(file);
  }
}

/**
 * 把已上传的图片拉回来重压缩（后台「重建图标」用）：历史上传的原图仍躺在 R2 里，
 * 代码改了上传逻辑也不会追溯旧文件，只能读回来 → 重编码 → 覆盖上传。
 */
export async function refetchAsDataUrl(url: string): Promise<string> {
  const res = await fetch(url, { credentials: 'omit', cache: 'no-store' });
  if (!res.ok) throw new Error(`fetch ${res.status}`);
  const blob = await res.blob();
  const file = new File([blob], 'src', { type: blob.type || 'image/png' });
  return buildForumIconDataUrl(file);
}
