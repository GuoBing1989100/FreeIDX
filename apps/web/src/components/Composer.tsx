/**
 * 富文本编辑器（T2-10）：TipTap 产出 HTML（doctype=0，服务端写时定稿 sanitize）。
 * 工具栏：粗体/斜体/行内码/代码块/链接/图片上传（POST /api/attachments → 插 <img>，aid 计入 attachAids）/
 *         插入视频（B 站 / YouTube / Vimeo / 优酷，落成可播放 iframe，见 VideoEmbed.ts）。
 * 引用回复：父级传 quoted 摘要展示，提交时自行带 quotepid。
 * turnstile=1 时在提交按钮上方挂人机验证挂件（发帖/回帖用）；token 一次性，提交后一律重挂换发。
 */
import { useEffect, useRef, useState, type MutableRefObject } from 'react';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { Image as TiptapImage } from '@tiptap/extension-image';
import Placeholder from '@tiptap/extension-placeholder';
import { hardenPreviewHtml, htmlToMarkdown, markdownPlainText, markdownToHtml, toVideoEmbed } from '@freeidx/shared';
import { deleteAttachment, uploadAttachment } from '../lib/api';
import { apiErrorMessage } from '../lib/errors';
import { fileToWebpThumb } from '../lib/image';
import { useT } from '../lib/i18n';
import { Turnstile, turnstileDisabled } from './Turnstile';
import { VideoEmbed } from './VideoEmbed';
import { Button } from './ui';

export interface ComposerChange {
  /** 富文本模式产出的 HTML（服务端 doctype=0） */
  html: string;
  /** Markdown 模式的原文（服务端 doctype=2；富文本模式下为最近一次 Markdown 缓冲） */
  markdown: string;
  /** 0=HTML 富文本，2=Markdown（提交时原样透传给后端） */
  doctype: number;
  attachAids: number[];
  /** 勾选「回复可见」的附件 aid（attachAids 子集），随发帖/回帖/编辑提交 */
  replyHideAids: number[];
  /** 附件级积分售价（aid→credits，0=免费，旧字段，等价 attachPrices type=1）；旧调用方可不传 */
  attachCredits?: { aid: number; credits: number }[];
  /** 附件级多币种售价（aid→{type,price}，type 1=积分 2=金币 3=人民币），随发帖/回帖/编辑提交 */
  attachPrices?: { aid: number; type: 1 | 2 | 3; price: number }[];
}
/** 提交载荷：发帖/回帖挂了人机验证时带上一次性 token（token 300s 过期且 siteverify 一次即消耗） */
export interface ComposerSubmit extends ComposerChange {
  turnstileToken: string;
}
export interface QuotedSummary {
  pid: number;
  username: string;
  snippet: string;
}
interface UploadItem {
  aid: number;
  name: string;
  isImage: boolean;
  /** 该附件是否勾选「回复可见」（仅本次新上传/回填的临时件；提交时随 replyHideAids 上送） */
  replyHide?: boolean;
  /** 附件级售价数值（0=免费；仅本次新上传件可在 chip 上编辑，提交时随 attachPrices 上送） */
  credits?: number;
  /** 附件售价币种：1=经验积分 2=金币 3=人民币（默认 1） */
  priceType?: 1 | 2 | 3;
  /** 编辑态回填的历史已关联附件（status=1）：服务端不支持改其 reply_hide，故不显示勾选 */
  existing?: boolean;
}

/** 表情总数（emoicon 1..126，共 126 张） */
const EMOJI_COUNT = 126;

interface ComposerProps {
  initialHtml?: string;
  /** 编辑 Markdown 主题时回填原文（与 initialHtml 二选一，按 initialDoctype 决定初始模式） */
  initialMarkdown?: string;
  /** 初始模式来源：2=Markdown，其余=富文本（编辑既有帖子时取 op.doctype） */
  initialDoctype?: number;
  /** 编辑既有帖子时回填已关联附件（不回填 = 编辑界面看不到附件，也就无法删除/重命名其列表） */
  initialAttach?: { aid: number; name: string; isImage: boolean; replyHide?: boolean }[];
  quoted?: QuotedSummary | null;
  placeholder?: string;
  submitLabel?: string;
  busy?: boolean;
  /** 发帖/回帖挂 Turnstile；编辑已有内容不挂 */
  turnstile?: boolean;
  /** 收费帖组（allowsell）：工具栏出现「插入付费内容」按钮 */
  allowSell?: boolean;
  /** 正文区高度类（默认 min-h-[8rem]；发帖页传固定高，把编辑区拉长到 700px 并在内部滚动） */
  editorHeightClass?: string;
  /** 隐藏底部提交栏（发帖页把「发表主题」并入内容语言行，右对齐显示） */
  hideSubmitBar?: boolean;
  /** 隐藏提交栏时的外部入口：页面按钮调用该 ref 即触发内部 submit（空正文 / 人机验证校验保持一致） */
  submitRef?: MutableRefObject<(() => void) | null>;
  onChange?: (c: ComposerChange) => void;
  onSubmit?: (c: ComposerSubmit) => void | Promise<unknown>;
  onCancel?: () => void;
}

/** 可见文本长度（压掉空白），用于判定「HTML 粘贴是否吞内容」 */
function visibleLen(text: string): number {
  return text.replace(/\s+/g, '').length;
}

/** text/html 转可读文本长度；无 DOMParser（SSR）时返回 -1 表示无法判断 */
function htmlTextLen(html: string): number {
  if (typeof DOMParser === 'undefined') return -1;
  try {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    doc.querySelectorAll('script,style').forEach((n) => n.remove());
    return visibleLen(doc.body.textContent ?? '');
  } catch {
    return -1;
  }
}

/**
 * 富文本粘贴降级判定：剪贴板同时带 text/html 与 text/plain 时，若 HTML 解析出的可见字数
 * 明显少于纯文本（<65%）且 HTML 里没有图片/表格（有这些必须保留格式），说明来源 HTML 里的
 * 结构（代码块、缩进、不支持的标签）被编辑器丢掉了 —— 此时改按纯文本插入，宁可少样式也不丢内容。
 */
function shouldPasteAsPlain(html: string, plain: string): boolean {
  if (!html || !plain) return false;
  if (/<(img|table|video|iframe)\b/i.test(html)) return false;
  const hl = htmlTextLen(html);
  const pl = visibleLen(plain);
  if (hl < 0 || pl === 0) return false;
  return hl < pl * 0.65;
}

/**
 * 剪贴板/拖拽里的图片文件（截图、本地文件）：命中即由前端先传到 R2 再插入正文。
 * 带 text/html 的「网页内容」不拦截——保留默认粘贴（外链图片由服务端写时转存，
 * 前端硬拦会连正文文字一起吞掉）。
 */
function imageFilesOf(dt: DataTransfer | null): File[] {
  if (!dt || dt.types.includes('text/html')) return [];
  const out: File[] = [];
  const push = (f: File | null) => {
    if (!f || !/^image\//i.test(f.type)) return;
    if (out.some((x) => x.name === f.name && x.size === f.size)) return;
    out.push(f);
  };
  for (const f of Array.from(dt.files ?? [])) push(f);
  if (!out.length) for (const it of Array.from(dt.items ?? [])) if (it.kind === 'file') push(it.getAsFile());
  return out;
}

function readDims(file: File): Promise<{ w: number; h: number }> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve({ w: img.naturalWidth, h: img.naturalHeight });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve({ w: 0, h: 0 });
    };
    img.src = url;
  });
}

/* 工具栏按钮：无边框扁平灰字，hover 变蓝，激活态蓝底浅蓝胶囊 */
const btn =
  'rounded-[4px] px-2 py-1 text-xs text-muted-foreground outline-none transition-colors hover:text-brand disabled:opacity-40 focus-visible:ring-2 focus-visible:ring-ring/30';

export function Composer(props: ComposerProps) {
  const t = useT();
  const {
    initialHtml = '',
    initialMarkdown = '',
    initialDoctype,
    initialAttach,
    quoted,
    placeholder = t('body_placeholder'),
    submitLabel = t('publish_btn'),
    busy,
    turnstile = false,
    allowSell = false,
    editorHeightClass = 'min-h-[8rem]',
    hideSubmitBar = false,
    submitRef,
    onChange,
    onSubmit,
    onCancel,
  } = props;

  const toItems = (list?: { aid: number; name: string; isImage: boolean; replyHide?: boolean }[]): UploadItem[] =>
    (list ?? [])
      .filter((a) => a.aid > 0)
      .map((a) => ({ aid: a.aid, name: a.name, isImage: a.isImage, replyHide: Boolean(a.replyHide), existing: true }));
  const attachRef = useRef<UploadItem[]>(toItems(initialAttach));
  const [attach, setAttach] = useState<UploadItem[]>(toItems(initialAttach));
  /** 编辑模式：rich=TipTap 富文本（doctype 0）；md=纯 Markdown 源码（doctype 2） */
  const [mode, setMode] = useState<'rich' | 'md'>(initialDoctype === 2 ? 'md' : 'rich');
  const modeRef = useRef(mode);
  modeRef.current = mode;
  /** Markdown 源码缓冲：切到富文本时保留，切回来接着写 */
  const [md, setMd] = useState(initialMarkdown ?? '');
  const mdRef = useRef(md);
  mdRef.current = md;
  const [preview, setPreview] = useState(false);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  const [tsToken, setTsToken] = useState('');
  const [tsNonce, setTsNonce] = useState(0);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const fileRef = useRef<HTMLInputElement>(null);
  const rawRef = useRef<HTMLInputElement>(null);
  /* editorProps 只在实例创建时读取一次，闭包里拿到的会是首帧的 onPickImage（editor 仍为 null）。
     用 ref 转发每次渲染的最新实现，避免粘贴/拖入落空。 */
  const pasteImagesRef = useRef<(files: File[]) => void>(() => undefined);

  const emit = (editor: Editor | null, list: UploadItem[], mdText?: string) => {
    onChangeRef.current?.({
      html: editor ? editor.getHTML() : '',
      markdown: mdText ?? mdRef.current,
      doctype: modeRef.current === 'md' ? 2 : 0,
      attachAids: list.map((a) => a.aid),
      replyHideAids: list.filter((a) => a.replyHide).map((a) => a.aid),
      attachPrices: list.map((a) => ({
        aid: a.aid,
        type: (a.priceType ?? 1) as 1 | 2 | 3,
        price: Math.max(0, Math.floor(Number(a.credits) || 0)),
      })),
    });
  };

  /** 切模式：内容单向转换一次（md→HTML 渲染；HTML→md 走 shared 的宽松转换），不丢已写内容 */
  const switchMode = (next: 'rich' | 'md') => {
    if (next === mode || !editor) return;
    if (next === 'md') {
      const src = htmlToMarkdown(editor.getHTML());
      mdRef.current = src;
      setMd(src);
    } else {
      editor.commands.setContent(markdownToHtml(mdRef.current), { emitUpdate: false });
      setTimeout(() => emit(editor, attachRef.current), 0);
    }
    setMode(next);
    modeRef.current = next;
    setPreview(false);
    try {
      localStorage.setItem('freeidx:composer-mode', next);
    } catch {
      /* 隐私模式忽略 */
    }
  };

  /** Markdown 工具条：在选区两端包裹语法（无选区时插入占位词并选中它） */
  const wrapMd = (before: string, after = before, placeholder = '') => {
    const ta = taRef.current;
    const text = mdRef.current;
    const start = ta?.selectionStart ?? text.length;
    const end = ta?.selectionEnd ?? text.length;
    const picked = text.slice(start, end) || placeholder;
    const next = `${text.slice(0, start)}${before}${picked}${after}${text.slice(end)}`;
    mdRef.current = next;
    setMd(next);
    queueMicrotask(() => {
      if (!ta) return;
      ta.focus();
      const at = start + before.length;
      ta.setSelectionRange(at, at + picked.length);
    });
    emit(editor, attachRef.current, next);
  };

  /** Markdown 工具条：插入整块（前后补空行，避免粘到上一段） */
  const insertMdBlock = (block: string) => {
    const ta = taRef.current;
    const text = mdRef.current;
    const at = ta?.selectionStart ?? text.length;
    const next = `${text.slice(0, at)}\n${block}\n${text.slice(at)}`;
    mdRef.current = next;
    setMd(next);
    emit(editor, attachRef.current, next);
  };

  /**
   * TipTap 的 `content` 只在挂载时读取一次：同一实例被复用到另一篇帖子（编辑态跨 tid 切换、
   * 服务端刷新了 op.message）时，编辑器会继续显示旧内容，提交时把旧正文写到新 pid 上。
   * 这里监听 initialHtml 变化显式 setContent（emitUpdate:false 防止回调污染父级状态）。
   */
  const appliedHtmlRef = useRef(initialHtml);
  const editor = useEditor({
    extensions: [
      StarterKit.configure({ link: { openOnClick: false, autolink: true } }),
      TiptapImage,
      VideoEmbed.configure({ removeLabel: t('video_remove') }),
      Placeholder.configure({ placeholder }),
    ],
    content: initialHtml,
    editorProps: {
      attributes: {
        class: `${editorHeightClass} px-3 py-2 text-sm leading-6 text-foreground focus:outline-none break-words post-body`,
      },
      // 粘贴/拖入图片文件（截图、拷自其它应用）→ 直接上传 R2 并插入站内地址；顺序上传保证图片次序
      handlePaste: (view, event) => {
        const files = imageFilesOf(event.clipboardData);
        if (files.length) {
          event.preventDefault();
          pasteImagesRef.current(files);
          return true;
        }
        /* 富文本粘贴兜底：来源 HTML 被解析后大量丢字（代码/缩进/不支持的标签）时改走纯文本，
           避免「复制进去少一半内容」。图片/表格粘贴不受影响（仍走默认 HTML 解析）。 */
        const dt = event.clipboardData;
        if (dt) {
          const html = dt.getData('text/html');
          const plain = dt.getData('text/plain');
          if (shouldPasteAsPlain(html, plain)) {
            event.preventDefault();
            try {
              view.pasteText(plain);
            } catch {
              view.dispatch(view.state.tr.insertText(plain));
            }
            return true;
          }
        }
        return false;
      },
      handleDrop: (_view, event) => {
        const files = imageFilesOf(event.dataTransfer);
        if (!files.length) return false;
        event.preventDefault();
        pasteImagesRef.current(files);
        return true;
      },
    },
    onUpdate: ({ editor: e }) => {
      appliedHtmlRef.current = e.getHTML();
      emit(e, attachRef.current);
    },
  });

  useEffect(() => {
    if (!editor || initialHtml === appliedHtmlRef.current) return;
    appliedHtmlRef.current = initialHtml;
    editor.commands.setContent(initialHtml, { emitUpdate: false });
  }, [editor, initialHtml]);

  /** 编辑目标切换（同一页面复用组件）：已关联附件一起回填（按 aid 序列比对，避免新上传件被覆盖） */
  const appliedAttachRef = useRef((initialAttach ?? []).map((a) => a.aid).join(','));
  useEffect(() => {
    const sig = (initialAttach ?? []).map((a) => a.aid).join(',');
    if (sig === appliedAttachRef.current) return;
    appliedAttachRef.current = sig;
    const next = toItems(initialAttach);
    attachRef.current = next;
    setAttach(next);
  }, [initialAttach]);

  /** 编辑目标切换（同一页面复用组件）：Markdown 原文与模式一起回填 */
  const appliedMdRef = useRef(initialMarkdown ?? '');
  useEffect(() => {
    const next = initialMarkdown ?? '';
    if (next === appliedMdRef.current) return;
    appliedMdRef.current = next;
    mdRef.current = next;
    setMd(next);
  }, [initialMarkdown]);

  const insertLink = () => {
    if (!editor) return;
    if (editor.isActive('link')) {
      editor.chain().focus().unsetLink().run();
      return;
    }
    const url = window.prompt(t('enter_link_url'), 'https://')?.trim();
    if (!url) return;
    // 协议白名单：只接受 http(s) 与站内绝对路径，阻断 javascript:/data: 等可执行伪协议
    if (!/^https?:\/\//i.test(url) && !url.startsWith('/')) return;
    editor.chain().focus().extendMarkRange('link').setLink({ href: url }).run();
    emit(editor, attachRef.current);
  };

  /** 插入视频：分享链接 → 平台播放器 iframe（白名单与写时定稿共用 isVideoEmbedSrc） */
  const insertVideo = () => {
    if (!editor) return;
    const raw = window.prompt(t('enter_video_url'), 'https://')?.trim();
    if (!raw) return;
    const v = toVideoEmbed(raw);
    if (!v) {
      setError(t('unsupported_video_url'));
      return;
    }
    setError('');
    editor.chain().focus().insertContent({ type: 'videoEmbed', attrs: { ...v } }).run();
    emit(editor, attachRef.current);
  };

  const onPickImage = async (file: File | undefined) => {
    if (!file || !editor) return;
    setUploading(true);
    setError('');
    try {
      /* 尺寸与缩略图并行算：缩略图失败返回 null，上传照常（列表回退原图） */
      const [{ w, h }, thumb] = await Promise.all([readDims(file), fileToWebpThumb(file)]);
      const r = await uploadAttachment(file, { isImage: true, width: w, height: h, thumb });
      editor.chain().focus().setImage({ src: r.url, alt: r.orgfilename }).run();
      const next = [...attachRef.current, { aid: r.aid, name: r.orgfilename, isImage: true }];
      attachRef.current = next;
      setAttach(next);
      emit(editor, next);
    } catch (e) {
      setError(apiErrorMessage(e, t('image_upload_failed')));
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };
  // 每次渲染刷新粘贴/拖入的上传实现（editorProps 闭包只持有 ref，见上方说明）
  pasteImagesRef.current = (files) => {
    void (async () => {
      for (const f of files) await onPickImage(f);
    })();
  };

  /** 任意类型附件（§9 白名单由服务端把关，名单外自动改名 `_ext`）：仅入 attachAids，不插正文 */
  const onPickFile = async (file: File | undefined) => {
    if (!file || !editor) return;
    setUploading(true);
    setError('');
    try {
      const r = await uploadAttachment(file, { isImage: false });
      const next = [...attachRef.current, { aid: r.aid, name: r.orgfilename, isImage: false }];
      attachRef.current = next;
      setAttach(next);
      emit(editor, next);
    } catch (e) {
      setError(apiErrorMessage(e, t('attach_upload_failed')));
    } finally {
      setUploading(false);
      if (rawRef.current) rawRef.current.value = '';
    }
  };

  const removeAttach = (aid: number) => {
    // 尽力而为地立即回收暂存附件（R2 对象 + 行；仅 status=0 可删）；失败静默——attachGc 24h 兜底，不阻断前端移除
    void deleteAttachment(aid).catch(() => undefined);
    const next = attachRef.current.filter((a) => a.aid !== aid);
    attachRef.current = next;
    setAttach(next);
    emit(editor, next);
  };

  /** 切换某附件的「回复可见」勾选（仅影响本次提交的 replyHideAids；服务端在关联时写 bbs_attach.reply_hide） */
  const toggleAttachHide = (aid: number) => {
    const next = attachRef.current.map((a) => (a.aid === aid ? { ...a, replyHide: !a.replyHide } : a));
    attachRef.current = next;
    setAttach(next);
    emit(editor, next);
  };

  /** 修改某附件的售价数值（仅影响本次提交的 attachPrices；服务端关联时写 bbs_attach 三币种列） */
  const updateAttachPrice = (aid: number, price: number) => {
    const safe = Math.max(0, Math.floor(Number.isFinite(price) ? price : 0));
    const next = attachRef.current.map((a) => (a.aid === aid ? { ...a, credits: safe } : a));
    attachRef.current = next;
    setAttach(next);
    emit(editor, next);
  };
  /** 修改某附件售价币种（1=积分 2=金币 3=人民币） */
  const updateAttachPriceType = (aid: number, type: 1 | 2 | 3) => {
    const next = attachRef.current.map((a) => (a.aid === aid ? { ...a, priceType: type } : a));
    attachRef.current = next;
    setAttach(next);
    emit(editor, next);
  };

  const submit = async () => {
    if (!editor) return;
    const isMd = modeRef.current === 'md';
    const html = editor.getHTML();
    const markdown = mdRef.current;
    /* 判空口径：Markdown 模式下图片/代码/标记也算内容，不能因为「纯文本为空」被拦 */
    const text = isMd
      ? markdownPlainText(markdown)
      : html.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim();
    const hasMedia = isMd
      ? /!\[[^\]]*\]\([^)]+\)|```|\[hide\]|\[ttPay\]/.test(markdown)
      : /<iframe[^>]*\bsrc="[^"]+"/i.test(html);
    if (!text && !hasMedia) {
      setError(t('please_input_message'));
      return;
    }
    // 挂件在场却没 token（未加载/已过期）⇒ 与服务端口径一致地拦下，省一次必然失败的请求
    if (turnstile && !turnstileDisabled() && !tsToken) {
      setError(t('please_complete_captcha'));
      return;
    }
    setError('');
    try {
      await onSubmit?.({
        html,
        markdown,
        doctype: isMd ? 2 : 0,
        attachAids: attach.map((a) => a.aid),
        replyHideAids: attach.filter((a) => a.replyHide).map((a) => a.aid),
        attachPrices: attach.map((a) => ({
          aid: a.aid,
          type: (a.priceType ?? 1) as 1 | 2 | 3,
          price: Math.max(0, Math.floor(Number(a.credits) || 0)),
        })),
        turnstileToken: tsToken,
      });
    } catch (e) {
      setError(apiErrorMessage(e, t('submit_failed')));
    } finally {
      // token 一次性（官方口径：300s 过期、siteverify 校验一次即消耗）⇒ 不论成败都重挂换发
      if (turnstile) {
        setTsToken('');
        setTsNonce((n) => n + 1);
      }
    }
  };

  /**
   * 外部按钮入口（发帖页把「发表主题」并入内容语言行）：渲染期同步最新闭包，
   * 页面按钮调用 ref 即走本组件 submit —— 空正文 / 人机验证未完成的拦截与提示仍留在编辑器内。
   */
  if (submitRef) submitRef.current = () => void submit();

  const T = (name: string) => (editor?.isActive(name) ? 'bg-[rgba(41,151,247,0.1)] text-brand' : '');

  return (
    <div className="rounded-[4px] border border-input-line bg-card transition-colors focus-within:border-[#a0cfff] focus-within:ring-3 focus-within:ring-[rgba(64,158,255,0.25)]">
      {quoted && (
        <blockquote className="mx-3 mt-3 border-l-[5px] border-brand bg-zh-quote px-3 py-2 text-xs text-ink-soft">
          {t('reply')} <span className="font-medium">#{quoted.pid}</span> {quoted.username}：{quoted.snippet}
        </blockquote>
      )}
      <div className="flex flex-wrap items-center gap-1 border-b border-zh-line px-2 py-1.5">
        {/* 模式切换：富文本（TipTap）/ Markdown 源码。切换时内容做一次格式转换，不丢已写内容 */}
        <div className="mr-1 flex overflow-hidden rounded-[4px] border border-input-line">
          {(['rich', 'md'] as const).map((m) => (
            <button
              key={m}
              type="button"
              className={`px-2 py-0.5 text-xs transition-colors ${
                mode === m ? 'bg-brand text-white' : 'bg-card text-muted-foreground hover:text-brand'
              }`}
              onClick={() => switchMode(m)}
            >
              {m === 'rich' ? t('composer_mode_rich') : t('composer_mode_md')}
            </button>
          ))}
        </div>
        {mode === 'rich' && (
          <>
        <button type="button" className={`${btn} ${T('bold')}`} disabled={!editor} onClick={() => editor?.chain().focus().toggleBold().run()}>
          {t('bold_label')}
        </button>
        <button type="button" className={`${btn} ${T('italic')}`} disabled={!editor} onClick={() => editor?.chain().focus().toggleItalic().run()}>
          {t('italic_label')}
        </button>
        <button type="button" className={`${btn} ${T('code')}`} disabled={!editor} onClick={() => editor?.chain().focus().toggleCode().run()}>
          {t('inline_code')}
        </button>
        <button type="button" className={`${btn} ${T('codeBlock')}`} disabled={!editor} onClick={() => editor?.chain().focus().toggleCodeBlock().run()}>
          {t('code_block')}
        </button>
        <button type="button" className={`${btn} ${T('link')}`} disabled={!editor} onClick={insertLink}>
          {t('link_label')}
        </button>
        <button type="button" className={`${btn} ${T('blockquote')}`} disabled={!editor} onClick={() => editor?.chain().focus().toggleBlockquote().run()}>
          {t('quote')}
        </button>
        <button type="button" className={btn} disabled={!editor || uploading} onClick={() => fileRef.current?.click()}>
          {uploading ? t('uploading_dots') : t('insert_image')}
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => void onPickImage(e.target.files?.[0])}
        />
        <button type="button" className={btn} disabled={!editor || uploading} onClick={() => rawRef.current?.click()}>
          {uploading ? t('uploading_dots') : t('attach_short')}
        </button>
        <input ref={rawRef} type="file" className="hidden" onChange={(e) => void onPickFile(e.target.files?.[0])} />
        {/* 插入视频：粘贴/输入 B 站、YouTube 等分享链接，正文里落成可播放的 iframe */}
        <button type="button" className={btn} disabled={!editor} onClick={insertVideo}>
          {t('insert_video')}
        </button>
        {/* 表情面板：126 张 emoicon，插入 <img class="em_icon"> */}
        <button type="button" className={`${btn} ${emojiOpen ? 'bg-[rgba(41,151,247,0.1)] text-brand' : ''}`} disabled={!editor} onClick={() => setEmojiOpen((v) => !v)}>
          {t('emoji_label')}
        </button>
        {/* 插入付费内容（正文中插入 [ttPay] 标记段） */}
        {allowSell && (
          <button
            type="button"
            className={btn}
            disabled={!editor}
            onClick={() => {
              editor?.chain().focus().insertContent(`[ttPay]${t('paid_content_placeholder')}[/ttPay]`).run();
              emit(editor, attachRef.current);
            }}
          >
            {t('insert_paid_content')}
          </button>
        )}
        {/* 插入回复可见（[hide] 标记段）：与 Markdown 模式同一切口，服务端按回复态脱敏 */}
        <button
          type="button"
          className={btn}
          disabled={!editor}
          onClick={() => {
            editor?.chain().focus().insertContent(`[hide]${t('hide_placeholder')}[/hide]`).run();
            emit(editor, attachRef.current);
          }}
        >
          {t('insert_hide')}
        </button>
          </>
        )}
        {mode === 'md' && (
          <>
            <button type="button" className={btn} onClick={() => wrapMd('**', '**', t('md_bold_ph'))}>
              <strong>B</strong>
            </button>
            <button type="button" className={btn} onClick={() => wrapMd('*', '*', t('md_italic_ph'))}>
              <em>I</em>
            </button>
            <button type="button" className={btn} onClick={() => wrapMd('`', '`', 'code')}>
              {t('inline_code')}
            </button>
            <button type="button" className={btn} onClick={() => insertMdBlock('```\n' + t('code_block') + '\n```')}>
              {t('code_block')}
            </button>
            <button type="button" className={btn} onClick={() => insertMdBlock(`![](https://)`)}>
              {t('insert_image')}
            </button>
            <button type="button" className={btn} onClick={() => wrapMd('[', '](https://)', t('link_label'))}>
              {t('link_label')}
            </button>
            <button type="button" className={btn} onClick={() => insertMdBlock('> ' + t('quote'))}>
              {t('quote')}
            </button>
            <button type="button" className={btn} onClick={() => insertMdBlock('- ' + t('md_list_ph'))}>
              {t('md_list')}
            </button>
            <button type="button" className={btn} onClick={() => wrapMd('[hide]', '[/hide]', t('hide_placeholder'))}>
              {t('insert_hide')}
            </button>
            {allowSell && (
              <button type="button" className={btn} onClick={() => wrapMd('[ttPay]', '[/ttPay]', t('paid_content_placeholder'))}>
                {t('insert_paid_content')}
              </button>
            )}
            <button
              type="button"
              className={`${btn} ${preview ? 'bg-[rgba(41,151,247,0.1)] text-brand' : ''}`}
              onClick={() => setPreview((v) => !v)}
            >
              {t('md_preview')}
            </button>
          </>
        )}
      </div>
      {/* 表情面板（高 145px 滚动，hover 放大 1.5） */}
      {emojiOpen && mode === 'rich' && editor && (
        <div className="qqface-panel mx-3 mt-2 grid grid-cols-9 gap-1.5 rounded-[5px] bg-lt-aid p-2.5" role="group" aria-label={t('emoji_label')}>
          {Array.from({ length: EMOJI_COUNT }, (_, i) => i + 1).map((n) => (
            <button
              key={n}
              type="button"
              className="flex items-center justify-center rounded-[3px] p-0.5 transition-transform hover:scale-125"
              aria-label={`emoji ${n}`}
              onClick={() => {
                editor.chain().focus().insertContent(`<img src="/emoicon/${n}.png" alt="em_${n}" class="em_icon">`).run();
                emit(editor, attachRef.current);
              }}
            >
              <img src={`/emoicon/${n}.png`} alt="" className="size-6" loading="lazy" />
            </button>
          ))}
        </div>
      )}
      {mode === 'rich' ? (
        <EditorContent editor={editor} />
      ) : preview ? (
        /* Markdown 预览：与提交后的服务端渲染同源（shared.markdownToHtml），另做一层伪协议降级 */
        <div
          className={`${editorHeightClass} post-body px-3 py-2 text-sm leading-6 break-words`}
          dangerouslySetInnerHTML={{ __html: hardenPreviewHtml(markdownToHtml(md)) }}
        />
      ) : (
        <textarea
          ref={taRef}
          value={md}
          onChange={(e) => {
            const v = e.target.value;
            mdRef.current = v;
            setMd(v);
            emit(editor, attachRef.current, v);
          }}
          placeholder={placeholder}
          spellCheck={false}
          className={`${editorHeightClass} w-full resize-y rounded-none border-0 bg-card px-3 py-2 font-mono text-sm leading-6 text-foreground outline-none break-words`}
        />
      )}
      {attach.length > 0 && (
        <p className="px-3 pt-2 text-[11px] leading-relaxed text-muted-foreground">{t('attach_price_single_hint')}</p>
      )}
      {attach.length > 0 && (
        <div className="flex flex-wrap gap-2 px-3 pb-2">
          {attach.map((a) => (
            <span
              key={a.aid}
              className="inline-flex max-w-full flex-wrap items-center gap-1.5 rounded-md border border-border bg-card px-2 py-1 text-xs text-foreground"
            >
              <span className="shrink-0 text-muted-foreground">{a.isImage ? t('image_short') : t('file_short')}</span>
              <span className="min-w-0 max-w-[150px] truncate font-medium" title={a.name}>
                {a.name}
              </span>
              {!a.existing && (
                <span
                  className="inline-flex shrink-0 items-center gap-1 rounded border border-border bg-background px-1.5 py-0.5 text-muted-foreground"
                  title={t('attach_price_hint')}
                >
                  <span>{t('attach_price_label')}</span>
                  <input
                    type="number"
                    min={0}
                    step={1}
                    inputMode="numeric"
                    value={a.credits ?? 0}
                    onChange={(e) => updateAttachPrice(a.aid, Number(e.target.value))}
                    aria-label={t('attach_price_label')}
                    className="w-12 bg-transparent text-right text-foreground outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                  />
                  <select
                    value={a.priceType ?? 1}
                    onChange={(e) => updateAttachPriceType(a.aid, Number(e.target.value) as 1 | 2 | 3)}
                    aria-label={t('attach_price_type_label')}
                    className="rounded border border-border bg-card px-0.5 py-0 text-xs text-foreground outline-none"
                  >
                    <option value={1}>{t('credits_experience')}</option>
                    <option value={2}>{t('credits_gold')}</option>
                    <option value={3}>{t('credits_rmb')}</option>
                  </select>
                </span>
              )}
              {!a.existing && (
                <button
                  type="button"
                  title={t('attach_reply_hide_hint')}
                  aria-pressed={Boolean(a.replyHide)}
                  onClick={() => toggleAttachHide(a.aid)}
                  className={`shrink-0 rounded px-1.5 py-0.5 transition-colors ${
                    a.replyHide ? 'bg-brand/15 font-medium text-brand' : 'text-muted-foreground hover:bg-brand/10 hover:text-brand'
                  }`}
                >
                  {t('attach_reply_hide')}
                </button>
              )}
              <button
                type="button"
                className="shrink-0 px-0.5 text-muted-foreground transition-colors hover:text-destructive"
                onClick={() => removeAttach(a.aid)}
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}
      {turnstile && <Turnstile key={tsNonce} onToken={setTsToken} />}
      {error && <p className="px-3 pb-2 text-xs text-destructive">{error}</p>}
      {!hideSubmitBar && onSubmit && (
        <div className="flex items-center gap-2 border-t border-border px-3 py-2">
          <Button
            type="button"
            loading={busy}
            loadingText={t('submitting_dots')}
            disabled={busy || uploading || !editor}
            onClick={() => void submit()}
          >
            {submitLabel}
          </Button>
          {onCancel && (
            <Button type="button" variant="outline" onClick={onCancel}>
              {t('cancel_label')}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
