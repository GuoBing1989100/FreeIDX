/**
 * geo 插件（T4-5，§16.3/§16.4：GEO 生成式引擎优化，出厂启用可停用）。
 * 归属：llms.txt（registerRoute）+ AI 爬虫 robots 分条开关（robots:contribute，读 ext:geo:config 同步预载）
 *   + 开关的**执行侧**（useMiddleware 拒绝闸门：被关掉的爬虫页面请求直接 403，不再供给正文）。
 * 停用后回落核心默认策略：llms.txt 404、robots 无 AI 分条（`User-agent: *` 默认放行）、无拒绝闸门（§19 决策 9/11「默认允许」）。
 * 名单本身归属核心（POLICY_CRAWLERS，§16.4「插件不自维护名单」），本插件只做策略落点。
 * 精华帖全文开放：通过 llms.txt「精华」目录入口暴露（§16.3 line 910）；正文全文仍由核心 searchbot 预渲染统一供给，
 * geo 不重复实现预渲染（§16.4「正文/JSON-LD 唯一归属」原则，插件零依赖）。
 */
import { loadSetting, loadForumlist, loadGrouplist } from '../core/loaders';
import { canonicalBase } from '../core/site';
import { forumListAccessFilter } from '../core/access';
import type { D1b } from '../core/db';
import type { Cache } from '../core/cache';
import { SHARED_UA, edgeLookup, edgeStore, isPersonalRequest, maybeCtx } from '../core/cache/edge';
import { localizedSetting, type ExtSchema } from '@freeidx/shared';
import type { ExtensionApi, ExtensionModule } from '../core/extensions/registry';
import { L } from '../core/i18n';
import { POLICY_CRAWLERS, matchPolicyCrawler, type PolicyCrawler } from '../core/crawler';

/** 多语言文案对象（与 core/i18n 的 L() 同形） */
type LocText = Record<string, string>;

/**
 * 开关说明文案片段（10 语言）。拆成片段而非逐条硬写，是因为各条爬虫的**效力不同**：
 * 通用句讲 robots 声明，其余按条目特性追加，避免出现「文案说只写 robots、实际还会 403」的误导。
 */
const HELP_ROBOTS = (label: string): LocText =>
  L(`关闭后 robots.txt 会写入 “User-agent: ${label} / Disallow: /”。`, `關閉後 robots.txt 會寫入 “User-agent: ${label} / Disallow: /”。`);

/** 追加（会走闸门的条目）：声明之外还有真拒绝 */
const HELP_ENFORCED = L('同时本站会直接向该爬虫返回 403、不再供给预渲染正文——声明与执行一并生效，不依赖爬虫自觉遵守 robots。', '同時本站會直接向該爬蟲回應 403、不再供給預渲染正文——宣告與執行一併生效，不依賴爬蟲自覺遵守 robots。');

/** 追加（robotsOnly 条目，目前是 Google-Extended）：没有可拦的请求，且属事后控制 */
const HELP_ROBOTS_ONLY = L('注意：该标识不会作为真实请求的 User-Agent 出现，Google 不以此标识发起抓取，因此没有可拦截的请求——本开关只影响 robots.txt 声明，且属“事后”控制（内容须先被 Googlebot 抓走）。', '注意：該標識不會作為真實請求的 User-Agent 出現，Google 不以此標識發起抓取，因此沒有可攔截的請求——本開關只影響 robots.txt 宣告，且屬「事後」控制（內容須先被 Googlebot 抓走）。');

/** 追加（出厂按检索类供给正文的条目）：说明默认给正文 */
const HELP_PRERENDER = L('该爬虫出厂按检索类供给完整正文，只有关掉本开关后才不再供给。', '該爬蟲出廠按檢索類供給完整正文，只有關掉本開關後才不再供給。');

/** 追加（用户触发型条目）：关掉会直接损害真人，属需明示的副作用 */
const HELP_USER_TRIGGERED = L('该爬虫由真实用户的操作触发（例如用户在 AI 助手里点开本站链接），关掉后这些用户将无法看到本站内容。', '該爬蟲由真實使用者的操作觸發（例如使用者在 AI 助理裡點開本站連結），關掉後這些使用者將無法看到本站內容。');

/** 同语言拼接多段文案（L() 返回按语言键控的对象，键集恒为 10 语言） */
function joinLoc(...parts: LocText[]): LocText {
  const out: LocText = {};
  for (const p of parts) for (const [k, v] of Object.entries(p)) out[k] = (out[k] ?? '') + v;
  return out;
}

/** 单条开关的完整说明 = 通用 robots 声明 + 按条目特性追加（robotsOnly / 闸门效力 / 默认供给 / 用户触发） */
function helpFor(entry: PolicyCrawler): LocText {
  const parts = [HELP_ROBOTS(entry.label)];
  if (entry.robotsOnly) {
    parts.push(HELP_ROBOTS_ONLY);
  } else {
    parts.push(HELP_ENFORCED);
    if (entry.prerender) parts.push(HELP_PRERENDER);
    if (entry.userTriggered) parts.push(HELP_USER_TRIGGERED);
  }
  return joinLoc(...parts);
}

/** 后台配置表单 schema（插件自声明）：爬虫开关由核心策略名单 POLICY_CRAWLERS 派生，
 *  键名即其 label，与 ext:geo:config.aiBots 一一对应（更名须在核心名单登记 legacyLabels） */
const GEO_SCHEMA: ExtSchema = {
  brief: L('面向 AI 生成式引擎优化：输出 /llms.txt 站点摘要，并可对 GPTBot 等 AI 爬虫逐一允许或禁止抓取。', '面向 AI 生成式引擎最佳化：輸出 /llms.txt 站點摘要，並可對 GPTBot 等 AI 爬蟲逐一允許或禁止抓取。'),
  intro: L('启用即自动生效：/llms.txt 站点摘要、AI 爬虫 robots 分条（默认全部**允许**抓取）。以下是可选调整，不填即用默认策略。', '啟用即自動生效：/llms.txt 站點摘要、AI 爬蟲 robots 分條（預設全部**允許**抓取）。以下是可選調整，不填即用預設策略。'),
  fields: [
    ...POLICY_CRAWLERS.map((entry): ExtSchema['fields'][number] => ({
      key: entry.label,
      path: ['aiBots', entry.label],
      type: 'switch',
      label: L(`允许 ${entry.label} 抓取`, `允許 ${entry.label} 抓取`),
      onValue: 'allow',
      offValue: 'deny',
      defaultOn: true,
      help: helpFor(entry),
    })),
    {
      key: 'contentLicense',
      type: 'textarea',
      rows: 3,
      label: L('内容授权声明', '內容授權聲明'),
      placeholder: L('留空使用默认声明（署名转载 + 原链回源）', '留空使用預設聲明（署名轉載 + 原鏈回源）'),
      help: L('显示在 /llms.txt 末尾的 Content License 段，用于告知 AI 引擎你的内容转载政策。', '顯示在 /llms.txt 末尾的 Content License 段，用於告知 AI 引擎你的內容轉載政策。'),
    },
  ],
};

/**
 * 某爬虫是否被站长关掉。键名 = 条目 label；该键不存在时回读 legacyLabels（更名前的旧键），
 * 保证更名不会让存量开关设置失联。取首个**存在**的键判定，缺省 allow。
 * 同一判定同时喂给 robots 片段与拒绝闸门，保证「声明」与「执行」永不分叉。
 */
function isDeniedEntry(aiBots: unknown, entry: PolicyCrawler): boolean {
  if (!aiBots || typeof aiBots !== 'object') return false;
  const bag = aiBots as Record<string, unknown>;
  for (const key of [entry.label, ...(entry.legacyLabels ?? [])]) {
    const v = bag[key];
    if (v !== undefined) return String(v).toLowerCase() === 'deny';
  }
  return false;
}

/** robots 片段：每 bot 一条 `User-agent` + Allow/Disallow，默认允许（config.aiBots[bot]==='deny' 才关） */
export function aiCrawlerRobots(aiBots: Record<string, unknown>): string[] {
  const lines: string[] = [];
  for (const entry of POLICY_CRAWLERS) {
    lines.push(`User-agent: ${entry.label}`, isDeniedEntry(aiBots, entry) ? 'Disallow: /' : 'Allow: /');
  }
  return lines;
}

const esc = (s: string): string => s.replace(/[\[\]()]/g, (ch) => `\\${ch}`).replace(/\r?\n/g, ' ');

/** llms.txt 边缘缓存 TTL（与响应头 max-age 一致） */
const LLMS_TTL = 3600;

function makeLlmsHandler(contentLicense: string) {
  return async (c: unknown): Promise<Response> => {
    const ctx = c as {
      get: (k: string) => unknown;
      env: { SITE_URL?: string };
      req: { url: string; raw: { headers: { get: (name: string) => string | null } } };
    };
    // 边缘缓存前置：llms.txt 是全站同值文档、且是 AI 爬虫（GPTBot/CCBot/ClaudeBot 等）的回访入口文件 ——
    // 命中即省掉 setting/forumlist/grouplist 读穿与那条 100 条精华主题扫描。
    // 带登录轨 Cookie 的请求（站长自查）跳过读缓存；无 Cache API 环境恒 miss，退化为原链路。
    if (!isPersonalRequest(ctx.req.raw.headers)) {
      const hit = await edgeLookup(ctx.req.url, SHARED_UA);
      if (hit) return hit;
    }
    const db = ctx.get('db') as D1b;
    const cache = ctx.get('cache') as Cache;
    const [setting, forumlist, grouplist] = await Promise.all([
      loadSetting(cache, db),
      loadForumlist(cache, db),
      loadGrouplist(cache, db),
    ]);
    // llms.txt 的链接同样用主域名（后台「站点网址」优先，SITE_URL 兜底，最后回落当前请求域）
    const base = canonicalBase(ctx, setting);
    const visible = forumListAccessFilter(forumlist, 0, grouplist);
    const digest = await db
      .prepare<{ tid: number; subject: string }>(
        // tt_check：仅列出已过审主题（ok=1）
        'SELECT tid,subject FROM bbs_thread WHERE digest > 0 AND ok = 1 ORDER BY digest DESC, tid DESC LIMIT 100',
      )
      .all();

    /* 站点名称/介绍支持多语言：llms.txt 固定按站点语言取词 */
    const site = localizedSetting(setting, setting.lang);
    const out: string[] = [`# ${site.sitename || 'Site'}`, ''];
    const intro = (site.brief || site.desc || '').trim();
    if (intro) out.push(`> ${intro.replace(/\r?\n/g, ' ')}`, '');

    out.push('## Forums', '');
    for (const f of Object.values(visible)) {
      out.push(`- [${esc(f.name)}](${base}/forum/${f.fid}): ${esc(f.brief || '')}`);
    }
    out.push('');

    out.push('## Digest (featured threads)', '');
    for (const t of digest.results) {
      out.push(`- [${esc(t.subject)}](${base}/thread/${t.tid})`);
    }
    out.push('');

    out.push('## Content License', '');
    out.push(
      contentLicense.trim() ||
        'All threads are community-contributed; cite with attribution and link back to the source URL.',
    );

    const body = out.join('\n') + '\n';
    edgeStore(ctx.req.url, SHARED_UA, body, LLMS_TTL, maybeCtx(c), 'text/plain; charset=utf-8');
    return new Response(body, {
      status: 200,
      headers: {
        'content-type': 'text/plain; charset=utf-8',
        'cache-control': `public, max-age=${LLMS_TTL}`,
      },
    });
  };
}

export const geoPlugin: ExtensionModule = {
  manifest: {
    id: 'geo',
    name: L('GEO 生成式引擎优化', 'GEO 生成式引擎優化'),
    version: '1.0.0',
    installed: 1,
    enable: 1,
  },
  schema: GEO_SCHEMA,
  setup(api: ExtensionApi) {
    const aiBots = (api.config.aiBots ?? {}) as Record<string, unknown>;
    api.registerRoute('GET', '/llms.txt', makeLlmsHandler(String(api.config.contentLicense ?? '')));
    api.contributeRobots(30, aiCrawlerRobots(aiBots));
    /* 契约 ①：robots 开关的**执行**侧（§16.4 强化）。
       此前开关只写 robots.txt，属「请求」——不守规矩的爬虫照抓不误；且核心兜底规则
       （UA 含 bot/spider → searchbot）会把 Bytespider 这类假搜索爬虫判成「给全文」，
       于是出现「后台已禁止、正文照样给」。此处把开关落成真拒绝：命中名单且被关掉 → 403，
       预渲染、模板兜底与 R2 产物一律不触达，且带 no-store 不会污染边缘缓存。
       核心只在 UA 命中 POLICY_CRAWLERS 的页面请求上调用本组中间件（人类请求与名单外爬虫零开销）。 */
    api.useMiddleware(async (c, next) => {
      const ua = (c as { req: { header: (k: string) => string | undefined } }).req.header('user-agent') ?? '';
      const hit = matchPolicyCrawler(ua);
      if (hit && isDeniedEntry(aiBots, hit)) {
        (c as { res: Response }).res = new Response('403 Forbidden: blocked by the site crawler policy\n', {
          status: 403,
          headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
        });
        return;
      }
      await next();
    });
  },
};
