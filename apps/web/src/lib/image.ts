/**
 * 头像客户端裁切/缩放：后端 POST /api/me/avatar 限 40KB base64 前的字节，
 * 故上传前用 canvas 居中裁成正方形、缩放到目标边长，并迭代缩小直到 ≤maxBytes，输出 image/png dataURL。
 */
import { uiT } from './api';

const AVATAR_MAX_BYTES = 40_000;

function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error(uiT('image_decode_failed')));
    };
    img.src = url;
  });
}

function dataUrlBytes(dataUrl: string): number {
  const b64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
  return Math.floor((b64.length * 3) / 4);
}

function drawSquare(img: HTMLImageElement, dim: number): string {
  const canvas = document.createElement('canvas');
  canvas.width = dim;
  canvas.height = dim;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error(uiT('canvas_unavailable'));
  const side = Math.min(img.naturalWidth, img.naturalHeight);
  const sx = (img.naturalWidth - side) / 2;
  const sy = (img.naturalHeight - side) / 2;
  ctx.drawImage(img, sx, sy, side, side, 0, 0, dim, dim);
  return canvas.toDataURL('image/png');
}

export async function fileToPngDataUrlResize(file: File, size = 128, maxBytes = AVATAR_MAX_BYTES): Promise<string> {
  const img = await loadImage(file);
  let dim = size;
  let url = drawSquare(img, dim);
  while (dataUrlBytes(url) > maxBytes && dim > 24) {
    dim = Math.max(24, Math.floor(dim * 0.8));
    url = drawSquare(img, dim);
  }
  return url;
}

/* ---------------- 列表缩略图（性能项 C6） ----------------
 * 主题列表里的 <img> 只有 100px 高，却直接引原图（实测单张 410KB，占满整页流量）。
 * 缩略图在**客户端**生成后随原件一起上传：Workers 没有图像编解码器，服务端只能校验与落盘。
 */

/** 长边上限：列表三列栅格在 2x 屏下约 320px，400 足够；与服务端 ATTACH_THUMB_MAX_BYTES 对齐 */
const THUMB_MAX_SIDE = 400;
const THUMB_MAX_BYTES = 60_000;

/** 等比缩放到长边 ≤maxSide 并编码为 WebP（不放大：原图更小时直接按原尺寸编码） */
function drawScaledWebp(img: HTMLImageElement, maxSide: number): Promise<Blob | null> {
  const w = img.naturalWidth;
  const h = img.naturalHeight;
  if (!w || !h) return Promise.resolve(null);
  const scale = Math.min(1, maxSide / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) return Promise.resolve(null);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve) => {
    canvas.toBlob((b) => resolve(b), 'image/webp', 0.8);
  });
}

/* ---------------- 上传前原图重编码为 WebP（性能项，2027-01） ----------------
 * 列表缩略图早就走 WebP 了，但正文/详情页引用的是**原图**：手机直出 3~5MB 的 JPEG，
 * 一张就能顶上一整页的预算（实测单张 410KB~449KB 的也不少）。Workers 没有图像编解码器，
 * 服务端没法转码，所以只能在**上传前**用 canvas 压一遍再传：长边 ≤1920（正文阅读宽度约 900px，2x 屏够用）、
 * WebP q0.82，实测体积通常降到原来的 1/8~1/15，肉眼看不出差别。
 *
 * 保守替换：以下一律原样上传，绝不“为了省一点”牺牲内容——
 *  - 非位图（GIF 要保留动画、SVG 是矢量，canvas 化会毁掉它们）；
 *  - 解码失败（损坏文件 / 浏览器不支持该格式）；
 *  - 本来就不大（≤250KB）且长边 ≤1920：再压收益不值一次解码；
 *  - 重编码没省到 15%：说明这张图已经压得很好了。
 */

/** 上传原图长边上限（正文最大显示宽约 900px，2x 屏 1800 够用） */
const UPLOAD_MAX_SIDE = 1920;
/** WebP 质量：照片（JPEG）走 0.82；PNG 多半是截图/文字/线条，给 0.9 免得字边发糊 */
const UPLOAD_QUALITY_PHOTO = 0.82;
const UPLOAD_QUALITY_SHARP = 0.9;
/** 小于这个体积、且没超长边，就不折腾 */
const UPLOAD_SKIP_BYTES = 250_000;

export interface UploadImage {
  blob: Blob;
  /** 上传用文件名（重编码后扩展名改 .webp，服务端按扩展名定 MIME） */
  name: string;
  width: number;
  height: number;
}

function toWebpBlob(img: HTMLImageElement, maxSide: number, quality: number): Promise<Blob | null> {
  const w = img.naturalWidth;
  const h = img.naturalHeight;
  if (!w || !h) return Promise.resolve(null);
  const scale = Math.min(1, maxSide / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) return Promise.resolve(null);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve) => {
    canvas.toBlob((b) => resolve(b), 'image/webp', quality);
  });
}

/**
 * 上传前的原图优化：能压就压成 WebP，压不了就原样返回。
 * 返回的 width/height 是**最终上传图**的真实尺寸（重编码可能缩小），供服务端记录与列表排版用。
 */
export async function fileToWebpUpload(file: File): Promise<UploadImage> {
  const raw: UploadImage = { blob: file, name: file.name, width: 0, height: 0 };
  const mime = String(file.type || '').toLowerCase();
  if (!/^image\/(?:jpeg|jpg|png|webp|bmp)$/.test(mime)) return raw;

  let img: HTMLImageElement;
  try {
    img = await loadImage(file);
  } catch {
    return raw;
  }
  const w = img.naturalWidth;
  const h = img.naturalHeight;
  raw.width = w;
  raw.height = h;
  if (file.size <= UPLOAD_SKIP_BYTES && Math.max(w, h) <= UPLOAD_MAX_SIDE) return raw;

  const quality = mime === 'image/png' || mime === 'image/bmp' ? UPLOAD_QUALITY_SHARP : UPLOAD_QUALITY_PHOTO;
  const blob = await toWebpBlob(img, UPLOAD_MAX_SIDE, quality);
  // 服务端按扩展名给 MIME，浏览器老版本 toBlob 会退回 PNG，类型不符就放弃
  if (!blob || blob.type !== 'image/webp' || blob.size > file.size * 0.85) return raw;
  return {
    blob,
    name: `${file.name.replace(/\.[^.]*$/, '')}.webp`,
    width: Math.max(1, Math.round(w * Math.min(1, UPLOAD_MAX_SIDE / Math.max(w, h)))),
    height: Math.max(1, Math.round(h * Math.min(1, UPLOAD_MAX_SIDE / Math.max(w, h)))),
  };
}

/**
 * 生成列表缩略图（WebP）：长边 ≤400px，超过 60KB 逐级缩小。
 *
 * 返回 null 的三种情况都表示「放弃缩略图」，上传照常进行、列表回退原图——
 * 缩略图是纯优化，任何环节失败都不该影响功能：
 *  - 解码失败（损坏文件 / 非图片）；
 *  - 编码失败或浏览器不支持 WebP 编码（Safari 老版本 toBlob 会退回 PNG）；
 *  - 缩到 120px 仍然超限（近乎纯噪点的图，缩略图不会比原图小多少）。
 */
export async function fileToWebpThumb(file: File, maxSide = THUMB_MAX_SIDE): Promise<Blob | null> {
  try {
    const img = await loadImage(file);
    let side = maxSide;
    for (;;) {
      const blob = await drawScaledWebp(img, side);
      // 服务端按 RIFF/WEBP 魔数校验，非 WebP 一律丢弃，这里提前拦下省一次无效上传
      if (!blob || blob.type !== 'image/webp') return null;
      if (blob.size <= THUMB_MAX_BYTES || side <= 120) return blob;
      side = Math.max(120, Math.floor(side * 0.75));
    }
  } catch {
    return null;
  }
}
