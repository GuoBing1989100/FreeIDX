/**
 * 鉴权接口（T2-4，§8.1-8.4）：
 *  POST   /api/auth/email-code     邮箱验证码（email_code 表按 email 存 + TTL，§D.8#11）
 *  POST   /api/auth/register       注册
 *  POST   /api/auth/login          登录
 *  DELETE /api/auth/logout         登出
 *  POST   /api/auth/admin-token    后台二次验证（前台会话 + 口令复核重签 admin_at）
 * 新增防线（§14.3 T2-4）：Turnstile 人机验证、同 email 60s + 日上限频控、IP×账号失败 5 次锁 15min。
 * 降级：无 EMAIL_API_KEY ⇒ user_create_email_on 等效 0（§11.3）；无 TURNSTILE_SECRET ⇒ 直通（铁律 8 账号未到货）。
 * 口令链路：入参均为前端预哈希 32hex；新用户 PBKDF2 入库（T2-1）；存量 md5 命中只标记 upgradeNeeded 不请求内重算（§8.4）。
 */
import { Hono, type Context } from 'hono';
import { setCookie } from 'hono/cookie';
import {
  ADMIN_TOKEN_TTL,
  BanScope,
  Code,
  GroupId,
  effectiveBanScope,
  type LoginReq,
  type PowProof,
  type RegisterReq,
} from '@freeidx/shared';
import { AppError, ok } from '../../middleware/envelope';
import { core, randomPresetAvatar, type ReadEnv } from '../shared';
import { loadSetting, loadViewer, reqIp } from '../../core/loaders';
import { banMessage } from '../../core/ban';
import { createSession, destroySession, destroyUserSessions, ipToLong } from '../../core/auth/session';
import { hashPassword, verifyClientPassword } from '../../core/auth';
import { issueAccessToken, ACCESS_TOKEN_TTL } from '../../core/auth/jwt';
import { issueAdminToken } from '../../core/auth/admin';
import { isEmail, isPassword, isUsername } from '../../core/auth/validate';
import { getEmailProvider } from '../../core/email';
import { mailUiOf, renderMail } from '../../core/mail-tpl';
import { mailTplOf } from '../../core/loaders';
import { verifyHuman } from '../../core/human';
import { issuePowChallenge } from '../../core/pow';
import { canonicalBase } from '../../core/site';
import { disposableHit } from '../../core/disposable-email';
import { recordEmailBlock } from '../../core/email-block-stat';
import { consumeCode, findUsableCode, normInviteCode } from '../invite/core';
import { USER_SESSION_COLS } from '../../core/db/columns';
import type { D1b, Stmt } from '../../core/db';
import { creditDeltaStmts, upgradeGroupByCredits } from '../../core/points';
import { ensureUserBadges } from '../../core/badge';
import { getExtensions } from '../../core/extensions';
import { t0 } from '../../core/i18n';

/** 验证码「5 分钟内有效」口径（TTL 落库强制过期） */
const EMAIL_CODE_TTL = 300;
const SEND_MIN_INTERVAL = 60;
const SEND_DAILY_CAP = 10;
/**
 * IP 维度发信预算：每小时每 IP 每场景 10 次。
 * 邮箱维度挡不住「换邮箱轰炸」—— 攻击者可用任意多个地址逐个触发发信，把邮件账号池的日额度
 * 与发信信誉打光（退信/投诉反噬域名），受害者全是无关的真实收件人。
 */
const IP_SEND_CAP = 10;
const IP_SEND_WINDOW = 3600;
/** IP×账号失败计数 5 次锁 15min（设计新增） */

/** c.executionCtx 在无 ExecutionContext 绑定的环境（本地/测试）会抛错——安全取用（与 write/routes.ts 同款） */
function safeExecCtx(c: Context<ReadEnv>): { waitUntil?: (pr: Promise<unknown>) => void } | undefined {
  try {
    return c.executionCtx as { waitUntil?: (pr: Promise<unknown>) => void };
  } catch {
    return undefined;
  }
}
const FAIL_LIMIT = 5;
const FAIL_LOCK_TTL = 900;
/** 单 IP 跨账号失败节流：15min 内累计 20 次失败即限流（防换账号慢速爆破/扫号） */
const IP_LOGIN_LIMIT = 20;
const IP_LOGIN_WINDOW = 900;
/**
 * 注册 IP 限频窗口：只统计「成功注册」的账号数（后台可配上限，0=关闭）。
 * 按成功计数而不是按请求计数 —— 打错字/重试的正常用户不受影响，而批量注册者拿到的每个号都要记一笔，
 * 这正是「一个 IP 一天能刷多少个小号」的真实约束。
 */
const REG_IP_HOUR_WINDOW = 3600;
const REG_IP_DAY_WINDOW = 86400;
/** 找回密码一次性 token（落 email_code 表；§D.8#11）：30min 有效 */
const RESET_SCENE = 'user_resetpw';
const RESET_TOKEN_TTL = 1800;

/** URL-safe 一次性 token（crypto 随机，非 6 位数字码，抗枚举/爆破） */
function randomTokenHex(bytes = 16): string {
  const arr = crypto.getRandomValues(new Uint8Array(bytes));
  let s = '';
  for (const b of arr) s += b.toString(16).padStart(2, '0');
  return s;
}

interface UserSessionRow {
  uid: number;
  gid: number;
  password: string;
  salt: string;
  token_version: number;
  avatar: number;
  username: string;
  email: string;
  /** 小黑屋（0025）：USER_SESSION_COLS 已投影，登录前置判定禁登位 */
  ban_scope: number;
  ban_until: number;
  ban_reason: string;
}

const now = () => Math.floor(Date.now() / 1000);
const ipLongOf = (c: Context<ReadEnv>): number => ipToLong(reqIp(c));

/**
 * 消耗一次「IP × 场景」发信预算，返回 false 表示已耗尽。
 *
 * 存储走 Cache 的 L2（bbs_cache；`send_ip:` 前缀在 cache/index.ts 已配成只挂 L2）：
 * 多 isolate 一致、零新表、零 KV 写。计数在**发信前**自增，因此成功/失败都占额度，
 * 避免「投递失败」被用来无限重试。
 *
 * 调用方约定：耗尽时必须静默降级为同构成功，绝不能抛错 —— 错误码本身就是信息泄露面。
 */
async function consumeIpSendBudget(
  cache: { get: <T>(k: string) => Promise<T | null>; set: <T>(k: string, v: T, ttl?: number) => Promise<void> },
  c: Context<ReadEnv>,
  scene: string,
): Promise<boolean> {
  const key = `send_ip:${ipLongOf(c)}:${scene}`;
  const used = (await cache.get<number>(key)) ?? 0;
  if (used >= IP_SEND_CAP) return false;
  await cache.set(key, used + 1, IP_SEND_WINDOW);
  return true;
}

/**
 * 注册验证码失败预算：同邮箱连续输错 FAIL_LIMIT 次即作废旧码并锁定窗口。
 * 6 位数字码空间仅 900000；若校验失败不消耗任何额度，未配 Turnstile 的站点可被枚举
 * 验证码批量注册任意邮箱。计数走 L2（强一致，见 cache/policyFor），避免 isolate 各自计数被绕过。
 */
async function noteEmailCodeFailure(
  cache: { get: <T>(k: string) => Promise<T | null>; set: <T>(k: string, v: T, ttl?: number) => Promise<void> },
  db: D1b,
  email: string,
  codeId: number,
): Promise<void> {
  const key = `code_fail:${email}`;
  const used = (await cache.get<number>(key)) ?? 0;
  await cache.set(key, used + 1, FAIL_LOCK_TTL);
  if (used + 1 >= FAIL_LIMIT) {
    await db.prepare('UPDATE bbs_email_code SET used = 1 WHERE id = ?').bind(codeId).run();
  }
}

/**
 * 注册默认积分（kv 三键 d_credit/d_gold/d_rmb）：
 * D1（SQLite）不支持改列默认，改存 kv 三键，注册时显式发放。
 * 读取失败/未配置 = 0（不赠送）。
 */
async function loadRegisterCredits(db: D1b): Promise<{ credits: number; golds: number; rmbs: number }> {
  const rows = await db
    .prepare<{ k: string; v: string }>('SELECT k,v FROM bbs_kv WHERE k IN (?,?,?)')
    .bind('d_credit', 'd_gold', 'd_rmb')
    .all();
  const get = (k: string): number => {
    const n = Math.trunc(Number(rows.results.find((r) => String(r.k) === k)?.v ?? 0));
    return Number.isFinite(n) ? n : 0;
  };
  return { credits: get('d_credit'), golds: get('d_gold'), rmbs: get('d_rmb') };
}

async function readJson<T>(c: Context<ReadEnv>): Promise<T> {
  const t = c.get('t');
  try {
    return await c.req.json<T>();
  } catch {
    throw new AppError(Code.VALIDATION_ERROR, t('common.invalidJson'));
  }
}

/** 双轨签发（§8.1）：session 行 + Cookie sid，配置了 JWT_SECRET 再发 Cookie at；gid=1 追加后台 Cookie admin_at（T3-3） */
async function grant(c: Context<ReadEnv>, uid: number, tokenVersion: number, gid: number): Promise<void> {
  const db = c.get('db');
  const sid = await createSession(db, uid, {
    ip: ipLongOf(c),
    useragent: c.req.header('user-agent') ?? '',
    url: new URL(c.req.url).pathname,
  });
  const secure = (c.env.SITE_URL ?? '').startsWith('https://');
  setCookie(c, 'sid', sid, { path: '/', httpOnly: true, sameSite: 'Lax', secure, maxAge: ACCESS_TOKEN_TTL });
  if (c.env.JWT_SECRET) {
    const at = await issueAccessToken(c.env.JWT_SECRET, uid, tokenVersion);
    setCookie(c, 'at', at, { path: '/', httpOnly: true, sameSite: 'Lax', secure, maxAge: ACCESS_TOKEN_TTL });
  }
  const adminSecret = c.env.ADMIN_JWT_SECRET ?? c.env.JWT_SECRET;
  if (gid === GroupId.ADMIN && adminSecret) {
    const adminAt = await issueAdminToken(adminSecret, uid, tokenVersion);
    setCookie(c, 'admin_at', adminAt, { path: '/', httpOnly: true, sameSite: 'Lax', secure, maxAge: ADMIN_TOKEN_TTL });
  }
}

export function authRoutes(): Hono<ReadEnv> {
  const app = new Hono<ReadEnv>();

  /**
   * 同源 PoW 挑战（2027-01）：GET 即签发，纯计算 + HMAC，不触库不写缓存，可公开调用。
   * 未配置密钥（本地开发）时返回 null ⇒ 前端跳过求解、服务端也直通。
   */
  app.get('/api/auth/pow', async (c) => {
    const ch = await issuePowChallenge(c.env);
    c.header('Cache-Control', 'no-store');
    return ok(c, 'ok', { data: ch });
  });

  app.post('/api/auth/email-code', async (c) => {
    const t = c.get('t');
    const { db, cache } = core(c);
    const b = await readJson<{
      scene?: string;
      email?: string;
      inviteCode?: string;
      turnstileToken?: string;
      pow?: PowProof;
    }>(c);
    if (!(await verifyHuman(c.env, cache, reqIp(c), b.turnstileToken, b.pow))) {
      throw new AppError(Code.CAPTCHA_FAILED, t('auth.captchaFailed'));
    }
    const setting = await loadSetting(cache, db);
    const provider = await getEmailProvider(c.env, db, cache);
    const email = (b.email ?? '').trim().toLowerCase();
    if (!email) throw new AppError(Code.FORM_INVALID_EMAIL, t('auth.emailRequired'));
    const ferr = isEmail(email, t);
    if (ferr) throw new AppError(Code.FORM_INVALID_EMAIL, ferr);
    /* 一次性邮箱在发码前就拦（与注册同一套判定）：注册环节才拦的话，临时邮箱仍会把
     * 一封验证码烧掉本站发信额度 —— 批量索码正是这么把域名信誉打下去的。 */
    const blocked = disposableHit(email, setting.emailBlockDomains);
    if (blocked) {
      await recordEmailBlock(db, blocked, now());
      throw new AppError(Code.FORM_INVALID_EMAIL, t('auth.emailDisposable'));
    }

    /**
     * 只允许注册场景（6 位数字码）。找回密码**不走本接口**，它发放的是一次性 token 链接
     * （/api/auth/password-reset/request|confirm）。
     *
     * 若这里也接受 user_resetpw，两条链路会共用同一个 email_code scene，后果三条：
     *  (a) 本接口发放的 6 位数字码会被 /password-reset/confirm 当作 token 接受
     *      —— 等于绕过邮件链接、对任意已注册邮箱重置密码；
     *  (b) 两套频控口径互相挤占；
     *  (c) 本接口对未注册邮箱必须明说不存在，正好给找回密码的防枚举开了侧门。
     */
    const scene = 'user_create';
    if (b.scene !== scene) throw new AppError(Code.VALIDATION_ERROR, t('auth.sceneInvalid'));
    // 注册场景校验序
    if (!setting.userCreateOn) throw new AppError(Code.NOT_LOGIN, t('auth.registerDisabled'));
    /* 邀请制站点：发码前先验邀请码 —— 否则任何陌生人都能拿本站发信池去轰炸任意邮箱，
     * 邀请制只挡注册入口、挡不住发信额度，等于把域名信誉交给对方。 */
    if (setting.registerMode === 1 && !(await findUsableCode(db, normInviteCode(b.inviteCode ?? '')))) {
      throw new AppError(Code.VALIDATION_ERROR, t('auth.inviteInvalid'));
    }
    if (!setting.userCreateEmailOn) throw new AppError(Code.NOT_LOGIN, t('auth.emailVerifyDisabled'));
    if (!provider) throw new AppError(Code.NOT_LOGIN, t('auth.mailUnconfigured'));
    const dup = await db.prepare('SELECT uid FROM bbs_user WHERE email = ?').bind(email).first<{ uid: number }>();
    if (dup) throw new AppError(Code.FORM_EMAIL_EXISTS, t('auth.emailExists'));

    // 频控：同 email+scene 60s 一次、每日上限（email_code 表口径，跨 isolate 一致）
    const ts = now();
    const last = await db
      .prepare<{ create_date: number }>(
        'SELECT create_date FROM bbs_email_code WHERE email = ? AND scene = ? ORDER BY id DESC LIMIT 1',
      )
      .bind(email, scene)
      .first<{ create_date: number }>();
    if (last && ts - Number(last.create_date) < SEND_MIN_INTERVAL) {
      throw new AppError(Code.RATE_LIMITED, t('auth.sendTooFrequent'));
    }
    const dayStart = Math.floor(ts / 86400) * 86400;
    const cnt = await db
      .prepare<{ c: number }>(
        'SELECT COUNT(*) AS c FROM bbs_email_code WHERE email = ? AND scene = ? AND create_date >= ?',
      )
      .bind(email, scene, dayStart)
      .first<{ c: number }>();
    if (Number(cnt?.c ?? 0) >= SEND_DAILY_CAP) throw new AppError(Code.RATE_LIMITED, t('auth.sendDailyCap'));
    // IP 维度：同 IP 换邮箱批量索码同样要挡（本接口不防枚举，可直接返回限流错误）
    if (!(await consumeIpSendBudget(cache, c, scene))) throw new AppError(Code.RATE_LIMITED, t('auth.sendTooFrequent'));

    // CSPRNG：Math.random 可预测，验证码必须是密码学随机数
    const rnd = crypto.getRandomValues(new Uint32Array(1));
    const code = String(100000 + (Number(rnd[0]) % 900000));
    await db
      .prepare('INSERT INTO bbs_email_code (email, code, scene, create_date, expiry, used) VALUES (?, ?, ?, ?, ?, 0)')
      .bind(email, code, scene, ts, ts + EMAIL_CODE_TTL)
      .run();
    /* 版式走模板（后台可改），文案变量由服务端注入：模板只摆位置，链接/验证码不可能配错 */
    const vars = {
      site: setting.sitename,
      url: canonicalBase(c, setting),
      code,
      minutes: Math.round(EMAIL_CODE_TTL / 60),
    };
    const mail = renderMail('user_create', mailTplOf(setting, 'user_create'), vars, mailUiOf(t, 'user_create', vars));
    // 发信不阻塞请求（§D.6 Workers 映射「同步发信→Email Provider + waitUntil，绝不请求内阻塞发信」）：
    // 验证码行已入库、有效性不依赖投递结果；不加队列重试——码 TTL 300s 短于 cron 5min 批处理周期，重试无意义（§11.2 通道仍预留）。
    const work = provider!.send(email, mail.subject, mail.text, mail.html).catch((e) => {
      console.error(`[email] ${t0('email.deliverError', { err: e instanceof Error ? `${e.name}: ${e.message}` : String(e) })}`);
      return false;
    });
    const ex = safeExecCtx(c);
    if (ex) ex.waitUntil?.(work);
    else await work;
    return ok(c, t('auth.sendDone'));
  });

  app.post('/api/auth/register', async (c) => {
    const t = c.get('t');
    const { db, cache } = core(c);
    const b = await readJson<RegisterReq>(c);
    if (!(await verifyHuman(c.env, cache, reqIp(c), b.turnstileToken, b.pow))) {
      throw new AppError(Code.CAPTCHA_FAILED, t('auth.captchaFailed'));
    }
    const setting = await loadSetting(cache, db);
    // 注册模式（0=开放 1=邀请码 2=关闭）：关闭时直接拒，邀请制时必须带有效码
    if (setting.registerMode === 2) throw new AppError(Code.NOT_LOGIN, t('auth.registerDisabled'));
    const provider = await getEmailProvider(c.env, db, cache);
    const emailOn = setting.userCreateEmailOn && provider !== null;

    const ip = ipLongOf(c);
    const email = (b.email ?? '').trim().toLowerCase();
    const username = (b.username ?? '').trim();
    if (!email) throw new AppError(Code.FORM_INVALID_EMAIL, t('auth.emailRequired'));
    if (!username) throw new AppError(Code.FORM_INVALID_USERNAME, t('auth.usernameRequired'));
    if (!b.password) throw new AppError(Code.FORM_PASSWORD_MISMATCH, t('auth.passwordRequired'));

    // 一次性邮箱：能收验证码但记不住，是批量注册最常用的入口，与邮箱验证叠加拦
    const blocked = disposableHit(email, setting.emailBlockDomains);
    if (blocked) {
      await recordEmailBlock(db, blocked, now()); // 记一笔，后台能看到哪些临时站在冲注册
      throw new AppError(Code.FORM_INVALID_EMAIL, t('auth.emailDisposable'));
    }

    // 邀请码：先验码再发码/建号，避免用户白做一遍邮箱验证；码在账号落地后原子占用
    const inviteMode = setting.registerMode === 1;
    const inviteCode = normInviteCode(b.inviteCode ?? '');
    if (inviteMode) {
      if (!inviteCode) throw new AppError(Code.VALIDATION_ERROR, t('auth.inviteRequired'));
      if (!(await findUsableCode(db, inviteCode))) throw new AppError(Code.VALIDATION_ERROR, t('auth.inviteInvalid'));
    }

    // 同 IP 注册上限（小时 / 天）：命中即拒，读的是 L2 权威计数
    const regHourKey = `reg_ip:${ip}`;
    const regDayKey = `reg_ip_d:${ip}`;
    const hourLimit = Number(setting.regIpHour ?? 0);
    const dayLimit = Number(setting.regIpDay ?? 0);
    const regHour = (await cache.get<number>(regHourKey)) ?? 0;
    const regDay = (await cache.get<number>(regDayKey)) ?? 0;
    if (hourLimit > 0 && regHour >= hourLimit) throw new AppError(Code.RATE_LIMITED, t('auth.registerTooMany'));
    if (dayLimit > 0 && regDay >= dayLimit) throw new AppError(Code.RATE_LIMITED, t('auth.registerTooMany'));

    let rowId = 0;
    if (emailOn) {
      const ts = now();
      const row = await db
        .prepare<{ id: number; code: string }>(
          'SELECT id, code FROM bbs_email_code WHERE email = ? AND scene = ? AND used = 0 AND expiry > ? ORDER BY id DESC LIMIT 1',
        )
        .bind(email, 'user_create', ts)
        .first<{ id: number; code: string }>();
      if (!row) throw new AppError(Code.FORM_EMAIL_CODE_ERROR, t('auth.codeNeedFirst'));
      if (!b.emailCode || String(b.emailCode) !== row.code) {
        await noteEmailCodeFailure(cache, db, email, Number(row.id));
        throw new AppError(Code.FORM_EMAIL_CODE_ERROR, t('auth.codeInvalid'));
      }
      rowId = Number(row.id);
    }

    const ferr = isEmail(email, t);
    if (ferr) throw new AppError(Code.FORM_INVALID_EMAIL, ferr);
    const dupEmail = await db.prepare('SELECT uid FROM bbs_user WHERE email = ?').bind(email).first<{ uid: number }>();
    if (dupEmail) throw new AppError(Code.FORM_EMAIL_EXISTS, t('auth.emailExists'));
    const uerr = isUsername(username, t);
    if (uerr) throw new AppError(Code.FORM_INVALID_USERNAME, uerr);
    const dupName = await db.prepare('SELECT uid FROM bbs_user WHERE username = ?').bind(username).first<{ uid: number }>();
    if (dupName) throw new AppError(Code.FORM_USERNAME_EXISTS, t('auth.usernameExists'));
    const prer = isPassword(b.password, t);
    if (prer) throw new AppError(Code.FORM_PASSWORD_MISMATCH, prer);

    const ts = now();
    const stored = await hashPassword(b.password);
    const inserted = await db
      .prepare<{ uid: number }>(
        'INSERT INTO bbs_user (gid, email, username, password, salt, create_ip, create_date, logins, login_date, login_ip, avatar, avatar_auto) VALUES (101, ?, ?, ?, ?, ?, ?, 1, ?, ?, 0, ?) RETURNING uid',
      )
      .bind(email, username, stored, '', ip, ts, ts, ip, randomPresetAvatar())
      .first<{ uid: number }>();
    const uid = Number(inserted?.uid ?? 0);
    if (!uid) throw new AppError(Code.SYSTEM_ERROR, t('auth.registerFailed'));
    // 邀请码原子占用：抢不到说明另一请求刚用掉同一个码，回滚刚建的空账号（此时还没有任何积分/内容）
    if (inviteMode && !(await consumeCode(db, inviteCode, uid, ts))) {
      await db.prepare('DELETE FROM bbs_user WHERE uid = ?').bind(uid).run();
      throw new AppError(Code.VALIDATION_ERROR, t('auth.inviteInvalid'));
    }
    // 注册审核（user_check=1 时新用户 ok=0 待审核）
    if (setting.userCheck) await db.prepare('UPDATE bbs_user SET ok = 0 WHERE uid = ?').bind(uid).run();
    if (rowId) await db.prepare('UPDATE bbs_email_code SET used = 1 WHERE id = ?').bind(rowId).run();

    // 注册默认积分：credits 变动同批补流水（铁律 §15.1），golds/rmbs 无账本直落列
    const dflt = await loadRegisterCredits(db);
    const grantStmts: Stmt[] = [];
    const defaults: [number, number, string][] = [
      [1, dflt.credits, ''],
      [2, dflt.golds, ':gold'],
      [3, dflt.rmbs, ':rmb'],
    ];
    for (const [creditType, change, suffix] of defaults) {
      if (change === 0) continue;
      grantStmts.push(
        ...creditDeltaStmts({ db }, { uid, creditType, change, reason: 'register', bizKey: `register:${uid}${suffix}`, ts: ts }),
      );
    }
    if (grantStmts.length) await db.batch(grantStmts);
    // 注册即得初级徽章（is_default）；若注册默认经验已达经验链阈值也一并授予（幂等）
    await ensureUserBadges(db, uid, Number(dflt.credits ?? 0), 0);

    // 成功注册才计数（每 IP 小时 / 天），供下一次请求判定
    await cache.set(regHourKey, regHour + 1, REG_IP_HOUR_WINDOW);
    await cache.set(regDayKey, regDay + 1, REG_IP_DAY_WINDOW);

    await grant(c, uid, 0, 101);
    return ok(c, t('auth.registerDone'), { data: { uid, username, gid: 101 } });
  });

  app.post('/api/auth/login', async (c) => {
    const t = c.get('t');
    const { db, cache } = core(c);
    const b = await readJson<LoginReq>(c);
    if (!(await verifyHuman(c.env, cache, reqIp(c), b.turnstileToken, b.pow))) {
      throw new AppError(Code.CAPTCHA_FAILED, t('auth.captchaFailed'));
    }
    const account = (b.account ?? '').trim();
    const password = b.password ?? '';
    if (!account) throw new AppError(Code.FORM_INVALID_EMAIL, t('auth.accountRequired'));

    // IP×账号失败锁（键含小写账号；计数存 L2 bbs_cache，TTL 15min）
    const ip = ipLongOf(c);
    const failKey = `login_fail:${ip}:${account.toLowerCase()}`;
    const fails = (await cache.get<number>(failKey)) ?? 0;
    if (fails >= FAIL_LIMIT) throw new AppError(Code.RATE_LIMITED, t('auth.tooManyFails'));
    // 单 IP 跨账号失败节流：换账号慢速爆破/扫号在此累计，独立于账号桶
    const ipKey = `login_ip:${ip}`;
    const ipFails = (await cache.get<number>(ipKey)) ?? 0;
    if (ipFails >= IP_LOGIN_LIMIT) throw new AppError(Code.RATE_LIMITED, t('auth.tooManyFails'));
    const bumpFail = async () => {
      await cache.set(failKey, fails + 1, FAIL_LOCK_TTL);
      await cache.set(ipKey, ipFails + 1, IP_LOGIN_WINDOW);
    };

    // 账号分发：is_email → by_email（不存在=邮箱不存在）否则 by_username
    const byEmail = /^[\w\-.]+@[\w\-.]+(\.\w+)+$/i.test(account);
    const user = await db
      .prepare<UserSessionRow>(`SELECT ${USER_SESSION_COLS} FROM bbs_user WHERE ${byEmail ? 'email' : 'username'} = ?`)
      .bind(account)
      .first<UserSessionRow>();
    if (!user) {
      await bumpFail();
      // 防枚举：账号不存在与密码错误回同一泛化文案，避免脚本扫号探测已注册账号
      throw new AppError(Code.FORM_PASSWORD_MISMATCH, t('auth.loginFailed'));
    }
    const prer = isPassword(password, t);
    if (prer) throw new AppError(Code.FORM_PASSWORD_MISMATCH, prer);
    const v = await verifyClientPassword(password, user.password, user.salt);
    if (!v.ok) {
      await bumpFail();
      throw new AppError(Code.FORM_PASSWORD_MISMATCH, t('auth.loginFailed'));
    }
    await cache.del(failKey);

    /**
     * 小黑屋（0025）：禁登位必须在**签发会话之前**判定。
     * 放到 banGuard 里是不够的——那时用户已拿到有效 sid/at，表现为「登录成功、随即被踢」，
     * 且被禁登的会话会真实落库占用在线统计。禁言/禁访不拦登录（banGuard 管后续读/写）。
     */
    const banScope = effectiveBanScope(user.ban_scope, user.ban_until, now());
    if (banScope & BanScope.LOGIN) {
      throw new AppError(
        Code.BANNED,
        banMessage(banScope, Number(user.ban_until ?? 0), String(user.ban_reason ?? ''), t),
        { banScope, banUntil: Number(user.ban_until ?? 0) },
      );
    }

    const ts = now();
    await db
      .prepare('UPDATE bbs_user SET login_ip = ?, login_date = ?, logins = logins + 1 WHERE uid = ?')
      .bind(ipLongOf(c), ts, user.uid)
      .run();
    // 登录后按经验重算用户组。
    // 管理组 gid<100 短路，免一次余额查询
    let gid = Number(user.gid);
    if (gid >= GroupId.LEVEL1) {
      const up = await upgradeGroupByCredits({ db, cache }, Number(user.uid));
      if (up) {
        gid = up.newGid;
        const rt = await getExtensions(cache, db, undefined, { preloadConfigs: false });
        await rt.bus.emit('user:group-changed', { uid: Number(user.uid), oldGid: up.oldGid, newGid: up.newGid });
      }
    }
    await grant(c, Number(user.uid), Number(user.token_version ?? 0), gid);
    // v.upgradeNeeded：存量 md5 命中 → 改密/迁移任务时升级，登录请求内不重算（§8.4）
    return ok(c, t('auth.loginDone'), {
      data: {
        uid: Number(user.uid),
        gid,
        username: String(user.username),
        avatar: Number(user.avatar),
        upgradeNeeded: v.upgradeNeeded,
      },
    });
  });

  // 后台二次验证重签 admin_at：
  // 前台已登录用户复核口令 → 重发后台令牌。路径挂 /api/auth/* 而非 /api/admin/*：
  // adminGuard 覆盖 /api/admin/*，而本接口恰恰只在「没有可用后台令牌」时才被调用，放后台前缀会被守卫先 403 掉。
  // CSRF：/api/auth/* 在 csrf.ts:42 整体豁免（游客可达的登录/注册接口），本接口沿用该豁免——
  // 防线是「前台会话 Cookie + 口令」双要素：跨站表单提交不了用户口令，且 sid 为 SameSite=Lax 不随跨站 POST 携带，
  // 单靠会话无法被冒用，故不需要 X-CSRF-Token。
  app.post('/api/auth/admin-token', async (c) => {
    const t = c.get('t');
    const { db, cache } = core(c);
    // 前台登录守卫：与其余需登录接口同一取法（loadViewer 走 sid/JWT 双轨）
    const v = await loadViewer(cache, db, c);
    if (v.uid <= 0) throw new AppError(Code.NOT_LOGIN, t('common.pleaseLogin'));

    const b = await readJson<{ password?: string }>(c);
    const password = b.password ?? '';
    // 格式校验先于查库：非法入参不浪费 D1，也不触发哈希
    const prer = isPassword(password, t);
    if (prer) throw new AppError(Code.FORM_PASSWORD_MISMATCH, prer);

    const user = await db
      .prepare<UserSessionRow>(`SELECT ${USER_SESSION_COLS} FROM bbs_user WHERE uid = ?`)
      .bind(v.uid)
      .first<UserSessionRow>();
    if (!user) throw new AppError(Code.NOT_LOGIN, t('common.pleaseLogin'));
    // gid 以 bbs_user 实时行为准（loadViewer 的 user:{uid} 缓存 30s 内可能已降组），且与 adminGuard 同口径；
    // 判在验密之前：非管理员不必付 PBKDF2 两万次的 CPU（§8.4 CPU 墙）
    if (Number(user.gid) !== GroupId.ADMIN) throw new AppError(Code.NO_PERMISSION, t('guard.denied'), {}, 403);

    // 口令比对复用 POST /api/auth/login 的同一口径：入参为前端预哈希 32hex，stored 自动选 PBKDF2/md5 双轨
    const ver = await verifyClientPassword(password, user.password, user.salt);
    if (!ver.ok) throw new AppError(Code.FORM_PASSWORD_MISMATCH, t('auth.passwordWrong'));

    const adminSecret = c.env.ADMIN_JWT_SECRET ?? c.env.JWT_SECRET;
    if (!adminSecret) throw new AppError(Code.NO_PERMISSION, t('guard.secretMissing'), {}, 403);
    const uid = Number(user.uid);
    const adminAt = await issueAdminToken(adminSecret, uid, Number(user.token_version ?? 0));
    // Cookie 属性与 grant() 的 admin_at 段保持一致，避免前后台轨的 secure/maxAge 语义分叉
    const secure = (c.env.SITE_URL ?? '').startsWith('https://');
    setCookie(c, 'admin_at', adminAt, { path: '/', httpOnly: true, sameSite: 'Lax', secure, maxAge: ADMIN_TOKEN_TTL });
    // v.upgradeNeeded 不透出：本接口只重发后台令牌，改密升级链路由 /api/auth/login 负责（§8.4）
    return ok(c, t('auth.loginDone'), { data: { uid } });
  });

  // 找回密码第一步（T4-1）：email 存在则发放一次性 token 并邮件发送重置链接；不存在同样返回成功（防账号枚举）。
  app.post('/api/auth/password-reset/request', async (c) => {
    const t = c.get('t');
    const { db, cache } = core(c);
    const b = await readJson<{ email?: string; turnstileToken?: string; pow?: PowProof }>(c);
    if (!(await verifyHuman(c.env, cache, reqIp(c), b.turnstileToken, b.pow))) {
      throw new AppError(Code.CAPTCHA_FAILED, t('auth.captchaFailed'));
    }
    const setting = await loadSetting(cache, db);
    const provider = await getEmailProvider(c.env, db, cache);
    if (!setting.userResetpwOn) throw new AppError(Code.NOT_LOGIN, t('auth.resetDisabled'));
    if (!provider) throw new AppError(Code.NOT_LOGIN, t('auth.mailUnconfigured'));
    const email = (b.email ?? '').trim().toLowerCase();
    const ferr = isEmail(email, t);
    if (ferr) throw new AppError(Code.FORM_INVALID_EMAIL, ferr);

    // 防枚举：无论邮箱是否注册均回同构成功；仅对已注册邮箱走频控+发信
    const u = await db.prepare('SELECT uid FROM bbs_user WHERE email = ?').bind(email).first<{ uid: number }>();
    if (!u) return ok(c, t('auth.resetMailSent'));

    const ts = now();
    /**
     * 频控口径与 /api/auth/email-code 一致（同 email+scene：60s 一次、自然日 10 封），
     * 但**命中限流时不能抛错**：错误码会把「已注册且刚请求过」与「未注册」区分开，
     * 等于把上面的防枚举做穿。故命中即回同构成功，不发信、不落 token。
     */
    const last = await db
      .prepare<{ create_date: number }>(
        'SELECT create_date FROM bbs_email_code WHERE email = ? AND scene = ? ORDER BY id DESC LIMIT 1',
      )
      .bind(email, RESET_SCENE)
      .first<{ create_date: number }>();
    if (last && ts - Number(last.create_date) < SEND_MIN_INTERVAL) return ok(c, t('auth.resetMailSent'));
    const dayStart = Math.floor(ts / 86400) * 86400;
    const sentToday = await db
      .prepare<{ c: number }>(
        'SELECT COUNT(*) AS c FROM bbs_email_code WHERE email = ? AND scene = ? AND create_date >= ?',
      )
      .bind(email, RESET_SCENE, dayStart)
      .first<{ c: number }>();
    if (Number(sentToday?.c ?? 0) >= SEND_DAILY_CAP) return ok(c, t('auth.resetMailSent'));
    // IP 维度：换邮箱轰炸同样按同构成功静默降级（这里任何错误码都会泄露「该邮箱已注册」）
    if (!(await consumeIpSendBudget(cache, c, RESET_SCENE))) return ok(c, t('auth.resetMailSent'));

    const token = randomTokenHex();
    // 单活一次性：旧未用 token 作废
    await db
      .prepare('UPDATE bbs_email_code SET used = 1 WHERE email = ? AND scene = ? AND used = 0')
      .bind(email, RESET_SCENE)
      .run();
    await db
      .prepare('INSERT INTO bbs_email_code (email, code, scene, create_date, expiry, used) VALUES (?, ?, ?, ?, ?, 0)')
      .bind(email, token, RESET_SCENE, ts, ts + RESET_TOKEN_TTL)
      .run();
    /* 重置链接必须是绝对地址：SITE_URL 未配时旧写法会拼成 `/reset-password?...`，用户点开就是缺域名的死链。
     * canonicalBase 口径 = 后台站点网址 → SITE_URL → 当前请求 origin。 */
    const base = canonicalBase(c, setting);
    const link = `${base}/reset-password?email=${encodeURIComponent(email)}&token=${token}`;
    // 发信同样走 waitUntil 不阻塞（§D.6 映射）；token 行已入库，投递失败不影响链接有效性
    const vars = {
      site: setting.sitename,
      url: base,
      email,
      link,
      minutes: Math.round(RESET_TOKEN_TTL / 60),
    };
    const mail = renderMail('password_reset', mailTplOf(setting, 'password_reset'), vars, mailUiOf(t, 'password_reset', vars));
    const work = provider.send(email, mail.subject, mail.text, mail.html).catch(() => false);
    const ex = safeExecCtx(c);
    if (ex) ex.waitUntil?.(work);
    else await work;
    return ok(c, t('auth.resetMailSent'));
  });

  // 找回密码第二步：校验一次性 token → 前端预哈希口令入库（PBKDF2）→ token_version+1 吊销既有会话（§8.4）
  app.post('/api/auth/password-reset/confirm', async (c) => {
    const t = c.get('t');
    const { db, cache } = core(c);
    const b = await readJson<{ email?: string; token?: string; password?: string }>(c);
    const email = (b.email ?? '').trim().toLowerCase();
    const token = (b.token ?? '').trim();
    if (!email || !token) throw new AppError(Code.FORM_INVALID_EMAIL, t('auth.emailOrTokenMissing'));
    const prer = isPassword(b.password ?? '', t);
    if (prer) throw new AppError(Code.FORM_PASSWORD_MISMATCH, prer);

    const ts = now();
    const row = await db
      .prepare<{ id: number }>(
        'SELECT id FROM bbs_email_code WHERE email = ? AND scene = ? AND code = ? AND used = 0 AND expiry > ? ORDER BY id DESC LIMIT 1',
      )
      .bind(email, RESET_SCENE, token, ts)
      .first<{ id: number }>();
    if (!row) throw new AppError(Code.FORM_EMAIL_CODE_ERROR, t('auth.resetLinkInvalid'));
    const u = await db.prepare('SELECT uid FROM bbs_user WHERE email = ?').bind(email).first<{ uid: number }>();
    if (!u) throw new AppError(Code.FORM_EMAIL_CODE_ERROR, t('auth.resetLinkInvalid'));
    const uid = Number(u.uid);

    const stored = await hashPassword(b.password!);
    await db
      .prepare('UPDATE bbs_user SET password = ?, salt = ?, token_version = token_version + 1 WHERE uid = ?')
      .bind(stored, '', uid)
      .run();
    await db.prepare('UPDATE bbs_email_code SET used = 1 WHERE id = ?').bind(Number(row.id)).run();
    // 改密 = 全端登出：token_version++ 使 JWT 轨（at/admin_at）失效；会话轨 sid 读取不校验 tv，须显式删除该用户所有 bbs_session 行。
    await destroyUserSessions(db, uid);
    await cache.del(`user:${uid}`);
    return ok(c, t('auth.resetDone'));
  });

  app.delete('/api/auth/logout', async (c) => {
    const t = c.get('t');
    const { db, cache } = core(c);
    const sid = c.req.header('cookie')?.match(/(?:^|;\s*)sid=([^;]+)/)?.[1];
    const viewer = await loadViewer(cache, db, c);
    if (viewer.uid > 0) {
      // 登出 = 全端吊销：JWT 是无状态 100 天令牌，服务端唯一撤销手段是 token_version；
      // 若只删当前 sid，被盗的 at cookie 在登出后依然完全有效（且可经 loadViewer 重建
      // session）——「登出止损」形同虚设。故与改密吊销共用同一套三件套：
      // tv+1（废 JWT/admin_at）+ 删该用户全部 session 行 + user:{uid} 缓存失效。
      await db
        .prepare('UPDATE bbs_user SET token_version = token_version + 1 WHERE uid = ?')
        .bind(viewer.uid)
        .run();
      await destroyUserSessions(db, viewer.uid);
      await cache.del(`user:${viewer.uid}`);
    } else if (sid) {
      // 登录态不可辨（如库瞬时故障读不到用户）时至少撤销当前 session 行
      await destroySession(db, sid);
    }
    const secure = (c.env.SITE_URL ?? '').startsWith('https://');
    setCookie(c, 'sid', '', { path: '/', httpOnly: true, sameSite: 'Lax', secure, maxAge: 0 });
    setCookie(c, 'at', '', { path: '/', httpOnly: true, sameSite: 'Lax', secure, maxAge: 0 });
    // 后台轨 Cookie 一并清除：登出即退出后台，防 admin_at 残留复用
    setCookie(c, 'admin_at', '', { path: '/', httpOnly: true, sameSite: 'Lax', secure, maxAge: 0 });
    return ok(c, t('auth.logoutDone'));
  });

  return app;
}
