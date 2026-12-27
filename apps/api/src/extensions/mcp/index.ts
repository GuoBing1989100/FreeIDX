/**
 * mcp 插件：把论坛能力以 MCP（Model Context Protocol）暴露给 AI 客户端。
 *
 * 定位：本插件只做「协议 + 鉴权 + 出口」，具体能力由各插件经契约 ⑨ 贡献
 * （contributeMcpTool / contributeMcpResource），因此新增能力不需要改这个文件。
 *
 * 装配要点（与核心中间件链的三处硬约束，改任何一处都会让 /mcp 失效）：
 *  1. 路径必须是 `/mcp` 而非 `/api/mcp`：契约 ③ registerRoute 只接管非 /api 路径，
 *     且 csrf 只校验 /api/*（MCP 客户端没有 cookie，走不到双提交）；
 *  2. runlevel 对 /mcp 豁免（它没有 cookie，loadViewer 判不出身份）——
 *     档位语义在 auth.runlevelDeny 里复刻，保证「站点只读 → AI 也写不进来」；
 *  3. 出厂 enable=0：没配令牌前不暴露任何入口；启用后仍需令牌才能调用。
 *
 * 无状态：不发 Mcp-Session-Id、不落会话、不用 Durable Object —— 一次 POST 一次响应，
 * 免费层不产生任何长连接时长与额外计费资源。
 */
import { L } from '../../core/i18n';
import { MCP_SCOPES, type ExtSchema } from '@freeidx/shared';
import { getExtensions } from '../../core/extensions';
import type { ExtensionApi, ExtensionModule } from '../../core/extensions/registry';
import type { Cache } from '../../core/cache';
import type { D1b } from '../../core/db';
import type { Env } from '../../types/env';
import { loadSetting } from '../../core/loaders';
import { CRON_DAILY } from '../../core/cron-schedule';
import {
  allowRequest,
  approvalDeny,
  authenticate,
  banDeny,
  ipFingerprint,
  runlevelDeny,
  shouldTouch,
  touchToken,
  unauthorized,
} from './auth';
import { MCP_PROTOCOL_VERSION, RPC_ERROR, rpcError } from './protocol';
import { dispatchBatch, parseConfig, type DispatchDeps, type McpConfig } from './server';
import { CORE_MCP_RESOURCES, CORE_MCP_TOOLS } from './tools';
import { MCP_FORUM_TOOL_NAMES, MCP_FORUM_TOOLS } from './forum';
import { MCP_WRITE_TOOLS } from './write';
import { ipToLong } from '../../core/auth/session';
import type { ApiT } from '../../core/i18n';

/** 请求体上限：MCP 参数都是短文本，256KB 足够且能挡住内存放大攻击 */
const MAX_BODY = 256 * 1024;

/**
 * 后台「工具黑名单」的候选值：本插件自带工具全集（核心只读 + 写 + 版块配置）。
 * 其他插件贡献的工具名不在这里，但后台会把配置里已有的额外值一并渲染成勾选项，
 * 因此手工写入的名字不会被吞掉。
 */
const TOOL_DENYLIST_OPTIONS = [...CORE_MCP_TOOLS, ...MCP_WRITE_TOOLS, ...MCP_FORUM_TOOLS].map((tool) => ({
  value: tool.name,
  label: tool.name,
}));

const MCP_SCHEMA: ExtSchema = {
  brief: L('把论坛内容以 MCP 协议提供给 AI 客户端（Claude Desktop / Cursor 等），工具能力受令牌与权限引擎双重约束。', '把論壇內容以 MCP 協定提供給 AI 用戶端（Claude Desktop / Cursor 等），工具能力受權杖與權限引擎雙重約束。'),
  intro: L('启用后，在下方「访问令牌」区域创建令牌，把它填入 AI 客户端的 MCP 配置即可（地址：本站 /mcp，请求头 Authorization: Bearer <令牌>）。令牌只在创建时显示一次；工具始终按令牌持有者的真实版块权限、审核状态与付费墙过滤，写类工具默认全部关闭。停用插件即刻关闭入口，无需部署。', '啟用後，在下方「存取權杖」區域建立權杖，將它填入 AI 用戶端的 MCP 設定即可（位址：本站 /mcp，標頭 Authorization: Bearer <權杖>）。權杖僅在建立時顯示一次；工具始終依權杖持有者的真實版塊權限、審核狀態與付費牆過濾，寫入類工具預設全部關閉。停用外掛即刻關閉入口，無需部署。'),
  fields: [
    {
      key: 'enabledScopes',
      type: 'checks',
      initialValue: 'read',
      label: L('开放档位', '開放檔位'),
      // 取值只有 read/write/admin 三个协议术语，做成勾选：不用记格式、也不会拼错静默失效
      options: MCP_SCOPES.map((s) => ({ value: s, label: s })),
      help: L('可多选（勾上即生效）：read=只读，write=含写入，admin=含版务。写类工具需同时满足令牌档位，默认只开 read。', '可多選（勾上即生效）：read=唯讀，write=含寫入，admin=含版務。寫入類工具需同時滿足權杖檔位，預設只開 read。'),
    },
    {
      key: 'forumWriteOn',
      type: 'switch',
      label: L('允许修改版块文案', '允許修改版塊文案'),
      onValue: 1,
      offValue: 0,
      defaultOn: false,
      help: L('打开后，具备 admin 档位的管理员令牌可调用 forum_get / forum_update 读写版块简介、公告、SEO 标题与关键词（含多语言）。需同时把「开放档位」设为含 admin；默认关闭。', '開啟後，具備 admin 檔位的管理員權杖可呼叫 forum_get / forum_update 讀寫版塊簡介、公告、SEO 標題與關鍵詞（含多語言）。需同時把「開放檔位」設為含 admin；預設關閉。'),
    },
    {
      key: 'toolDenylist',
      type: 'checks',
      label: L('工具黑名单', '工具黑名單'),
      // 候选即工具清单：勾选比手敲名字可靠（敲错一个字就是「配了但没生效」）
      options: TOOL_DENYLIST_OPTIONS,
      help: L('勾选后不向任何客户端展示该工具（不影响令牌与站点档位）。', '勾選後不向任何用戶端展示該工具（不影響權杖與站點檔位）。'),
    },
    {
      key: 'rateLimitPerMin',
      type: 'select',
      initialValue: 60,
      label: L('每令牌每分钟上限', '每權杖每分鐘上限'),
      // 常用档位下拉：避免手填出 6o/6 千这类脏值；库里非候选值（如 45）仍会作为选项显示
      options: [0, 30, 60, 120, 300, 600].map((n) => ({ value: n, label: String(n) })),
      help: L('单个令牌每分钟可发起的调用数，0 = 不限。', '單一權杖每分鐘可發起的呼叫數，0 = 不限。'),
    },
    {
      key: 'exposeResources',
      type: 'switch',
      label: L('开放资源', '開放資源'),
      onValue: 1,
      offValue: 0,
      defaultOn: true,
      help: L('允许客户端以 freeidx:// 资源形式直接挂载主题/版块内容。', '允許用戶端以 freeidx:// 資源形式直接掛載主題/版塊內容。'),
    },
  ],
};

/** 最小上下文面（registerRoute 注入的是 Hono Context，这里只用到这几个成员） */
interface McpCtx {
  env: Env;
  req: { method: string; header: (k: string) => string | undefined; raw: Request };
  get: (k: string) => unknown;
}

function jsonResponse(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'mcp-protocol-version': MCP_PROTOCOL_VERSION,
      ...extra,
    },
  });
}

/** 单帧 SSE：部分客户端在 Accept 里强制要求 text/event-stream，回一帧后立即结束（不占长连接） */
function sseResponse(body: unknown): Response {
  const payload = `event: message\ndata: ${JSON.stringify(body)}\n\n`;
  return new Response(payload, {
    status: 200,
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      'mcp-protocol-version': MCP_PROTOCOL_VERSION,
    },
  });
}

export const mcpPlugin: ExtensionModule = {
  manifest: {
    id: 'mcp',
    name: L('MCP 服务', 'MCP 服務'),
    version: '1.0.0',
    installed: 1,
    enable: 0, // 出厂停用：未配令牌前不暴露入口
    capabilities: { transport: 'streamable-http-stateless', protocol: MCP_PROTOCOL_VERSION, endpoint: '/mcp' },
  },
  schema: MCP_SCHEMA,
  setup(api: ExtensionApi) {
    const config = parseConfig(api.config);
    for (const tool of CORE_MCP_TOOLS) api.contributeMcpTool(tool);
    // 写工具照常贡献：可见性由「令牌档位 ∩ 站点 enabledScopes ∩ 站点写闸门」在请求期裁剪
    for (const tool of MCP_WRITE_TOOLS) api.contributeMcpTool(tool);
    // 版块文案配置（admin）：另受站点点开关 forumWriteOn 控制，关闭时请求期整组摘除
    for (const tool of MCP_FORUM_TOOLS) api.contributeMcpTool(tool);
    for (const res of CORE_MCP_RESOURCES) api.contributeMcpResource(res);
    api.registerRoute('POST', '/mcp', makeHandler(config));

    // 审计表保留 30 天：只用于排障与限流溯源，长期留存对免费层的写额度是纯负担
    api.registerCron({
      pattern: CRON_DAILY,
      name: 'mcp:audit-gc',
      run: async (cron) => {
        const db = api.ctx?.db;
        if (!db) return;
        const cutoff = cron.now - 30 * 86400;
        cron.waitUntil(db.prepare('DELETE FROM bbs_mcp_audit WHERE create_date < ?').bind(cutoff).run().catch(() => undefined));
      },
    });
  },
};

function makeHandler(bootConfig: McpConfig) {
  return async (raw: unknown): Promise<unknown> => {
    const c = raw as McpCtx;
    const db = c.get('db') as D1b;
    const cache = c.get('cache') as Cache;

    // ① 身份：令牌是唯一载体（无 cookie），失败一律 401 + WWW-Authenticate
    const auth = await authenticate(db, c.req.header('authorization'));
    if (!auth.ok) return unauthorized(auth.message);
    const actor = auth.actor;

    // ② 站点策略：runlevel / 小黑屋 / 注册审核（与核心中间件同口径，见 auth.ts 注释）
    const setting = await loadSetting(cache, db);
    const level = Number(setting.runlevel ?? 5);
    const readDeny = banDeny(actor, false) ?? runlevelDeny(level, actor, false);
    if (readDeny) return jsonResponse(rpcError(null, RPC_ERROR.INVALID_REQUEST, readDeny), 403);
    // 写口径：MUTE / 待审账号 / 只读档位 → 写类工具整体不出现（模型不会误选）
    const writeDeny = banDeny(actor, true) ?? approvalDeny(actor, true) ?? runlevelDeny(level, actor, true);

    // ③ 限流：per-isolate 内存计数，零外部写（config 随本次装配，见 setup 的闭包说明）
    const cfg = bootConfig;
    if (!allowRequest(actor.tokenId, cfg.rateLimitPerMin)) {
      return jsonResponse(rpcError(null, RPC_ERROR.INVALID_REQUEST, 'Rate limit exceeded'), 429, { 'retry-after': '60' });
    }

    // ④ 请求体：先看声明长度，再按实际长度复检（防 chunked 绕过）
    const declared = Number(c.req.header('content-length') ?? 0);
    if (declared > MAX_BODY) return jsonResponse(rpcError(null, RPC_ERROR.INVALID_REQUEST, 'Request body too large'), 413);
    let body: unknown;
    try {
      const text = await c.req.raw.text();
      if (text.length > MAX_BODY) return jsonResponse(rpcError(null, RPC_ERROR.INVALID_REQUEST, 'Request body too large'), 413);
      body = text.trim() ? JSON.parse(text) : null;
    } catch {
      return jsonResponse(rpcError(null, RPC_ERROR.PARSE_ERROR, 'Parse error'), 400);
    }

    // ⑤ 工具表：请求期读已装配好的运行时（此时所有启用插件的 setup 都已完成，顺序无关）
    const rt = await getExtensions(cache, db, c.env);
    const clientIp = c.req.header('cf-connecting-ip') ?? '';
    // 版块文案工具受站点点开关控制：关闭时整组摘除（tools/list 与 tools/call 同源，模型不会误选）
    const tools = cfg.forumWriteOn ? rt.mcpTools : rt.mcpTools.filter((t) => !MCP_FORUM_TOOL_NAMES.includes(t.name));
    const deps: DispatchDeps = {
      db,
      cache,
      env: c.env,
      lang: String(setting.lang ?? 'zh-cn'),
      actor,
      config: { ...cfg, enabledScopes: writeDeny ? 'read' : cfg.enabledScopes },
      tools,
      resources: rt.mcpResources,
      ipHash: await ipFingerprint(clientIp),
      // 写工具要把 IP 落到 userip 等风控列，口径与 HTTP 端 ipLongOf(c) 完全一致
      ip: clientIp ? ipToLong(clientIp) : 0,
      t: c.get('t') as ApiT,
    };

    const result = await dispatchBatch(body, deps);
    // last_used_at 节流写（60s 窗口），避免每个请求一次 D1 写
    const now = Math.floor(Date.now() / 1000);
    if (shouldTouch(actor.lastUsedAt, now)) await touchToken(db, actor.tokenId, now);

    if (result === null) return new Response(null, { status: 202, headers: { 'cache-control': 'no-store' } });
    const accept = c.req.header('accept') ?? '';
    return accept.includes('text/event-stream') ? sseResponse(result) : jsonResponse(result);
  };
}
