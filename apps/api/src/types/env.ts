export interface Env {
  DB: D1Database;
  /**
   * Turso（libSQL）远程库凭证（Workers secret）。两者都配置时优先走 Turso；
   * 缺省回退 D1 绑定，便于本地开发与灰度回退。
   */
  TURSO_URL?: string;
  TURSO_AUTH_TOKEN?: string;
  CACHE: KVNamespace;
  FILES: R2Bucket;
  /** 合并部署：前端 SPA 产物（wrangler.toml [assets] binding） */
  ASSETS: Fetcher;
  /**
   * 主域名兜底（可选）：仅在后台「站点网址」留空时用于对外绝对地址（邮件/SEO/支付回跳）。
   * 多域名部署下不要依赖它——运行时行为（Cookie Secure/CORS）按请求域走，主域名以后台配置优先。
   */
  SITE_URL?: string;
  JWT_SECRET?: string;
  /** 后台轨独立签名密钥（T3-3）；缺省回退 JWT_SECRET */
  ADMIN_JWT_SECRET?: string;
  TURNSTILE_SECRET?: string;
  /** 同源 PoW 挑战签名密钥（2027-01）：配了才启用 PoW 闸门（不回退 JWT_SECRET，见 core/pow.ts） */
  POW_SECRET?: string;
  /** 难度覆盖（前导零位数，钳制在 8~26）；日常不用配，调高即全站变难 */
  POW_BITS?: string;
  /**
   * 扩展/邮箱私密字段 AES-GCM 主密钥（ext:email:secret 等；base64 的 32 字节或 64 位 hex）。
   * 可选：缺省或值非法时由 JWT_SECRET 派生（SHA-256），保证「只配必填项」也能保存邮件 API Key。
   */
  SECRETS_MASTER_KEY?: string;
}
