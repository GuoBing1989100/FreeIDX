/**
 * 0040_attach_reply_hide：附件级「回复可见」。
 *
 * reply_hide=1 时，该附件的预览/下载（/api/attachments/:aid/{preview,download}）
 * 仅对主题作者、附件上传者、管理员及已在本帖回复（bbs_post.ok=1）的登录用户放行；
 * 游客与未回复用户一律 403。详情接口对未解锁用户过滤该附件并下发 lockedAttachCount。
 * 与 bbs_attach.credits（附件级付费）对称且可叠加：付费 + 回复可见互不影响。
 *
 * 默认 0 = 历史行为（不改变任何存量附件的可见性）。
 */
ALTER TABLE bbs_attach ADD COLUMN reply_hide INTEGER NOT NULL DEFAULT 0;
