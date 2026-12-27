/**
 * ads 独立插件（T3-9，§17）：广告位管理 + AdSense 集成 + ads.txt，出厂 installed=1、enable=0。
 * 停用即 bootstrap 不注入 `ads` 字段、ads.txt 路由不接线（前端插槽随之收起、零残留）。
 * 数据归插件独占（bbs_ad_slot 表 schema 归核心）；配置 ext:ads:config、密钥 ext:ads:secret（AES-GCM）。
 */
import { RunLevel } from '@freeidx/shared';
import type { ExtSchema } from '@freeidx/shared';
import type { ExtensionApi, ExtensionModule } from '../core/extensions/registry';
import { loadSetting } from '../core/loaders';
import { loadExtConfig, loadExtSecret, type SecretsEnv } from '../core/ext-store';
import type { D1b } from '../core/db';
import type { Cache } from '../core/cache';
import { L } from '../core/i18n';

const nowSec = (): number => Math.floor(Date.now() / 1000);

/** 后台配置表单 schema（插件自声明）：client/publisherId 为私密项，键名与 ext:ads:config/secret 一一对应（勿改名） */
const ADS_SCHEMA: ExtSchema = {
  brief: L('广告位管理与 AdSense 集成：按位置、时段投放 HTML/图片/AdSense 广告，自动输出 ads.txt 授权文件。', '廣告位管理與 AdSense 整合：按位置、時段投放 HTML/圖片/AdSense 廣告，自動輸出 ads.txt 授權檔。'),
  intro: L('下方只配置 AdSense 账号与全局参数，全部可选：不填时仅 html/图片位投放，ads.txt 返回 404。广告位（位置、类型、投放时段）在本页下方「广告位」表格里管理。', '下方只設定 AdSense 帳號與全域參數，全部可選：不填時僅 html/圖片位投放，ads.txt 回傳 404。廣告位（位置、類型、投放時段）在本頁下方「廣告位」表格裡管理。'),
  fields: [
    {
      key: 'client',
      target: 'secret',
      type: 'password',
      label: L('AdSense 客户端 ID', 'AdSense 客戶端 ID'),
      placeholder: L('ca-pub-XXXXXXXXXXXXXXXX，留空保持不变', 'ca-pub-XXXXXXXXXXXXXXXX，留空保持不變'),
      help: L('AdSense 后台 → 广告 → 按广告单元，代码里 data-ad-client 的值（ca-pub- 开头）。填入后 adsense 类型广告位才会投放（未填时此类位自动隐藏）。', 'AdSense 後台 → 廣告 → 按廣告單元，程式碼裡 data-ad-client 的值（ca-pub- 開頭）。填入後 adsense 類型廣告位才會投放（未填時此類位自動隱藏）。'),
    },
    {
      key: 'publisherId',
      target: 'secret',
      type: 'password',
      label: L('ads.txt 发布商 ID', 'ads.txt 發布商 ID'),
      placeholder: L('pub-XXXXXXXXXXXXXXXX，留空保持不变', 'pub-XXXXXXXXXXXXXXXX，留空保持不變'),
      help: L('AdSense 后台 → 账号 → 设置 → 账户信息里的发布商 ID（pub- 开头，不带 ca- 前缀）。填入后 /ads.txt 才会输出授权行。', 'AdSense 後台 → 帳號 → 設定 → 帳戶資訊裡的發布商 ID（pub- 開頭，不帶 ca- 前綴）。填入後 /ads.txt 才會輸出授權行。'),
    },
    {
      key: 'cmp',
      type: 'switch',
      label: L('同意管理（CMP）标记', '同意管理（CMP）標記'),
      onValue: 1,
      offValue: 0,
      defaultOn: false,
      help: L('开启后前台 bootstrap 携带 cmp=1，前端可据此对欧盟访客展示 Cookie 同意弹窗（需前台主题支持）。', '開啟後前台 bootstrap 攜帶 cmp=1，前端可據此對歐盟訪客展示 Cookie 同意彈窗（需前台主題支援）。'),
    },
    {
      key: 'placeholder',
      type: 'kv',
      label: L('广告位占位高度', '廣告位佔位高度'),
      keyLabel: L('广告位位置', '廣告位位置'),
      valueLabel: L('占位高度 px', '佔位高度 px'),
      keyPattern: '^[a-z][a-z0-9_-]{0,30}$',
      numeric: true,
      placeholder: L('如 header', '如 header'),
      help: L('广告未加载时预留的占位高度（数字，单位 px），键为广告位位置标识（与「广告位」页的位置一致，如 header），可减少页面抖动（CLS）。', '廣告未載入時預留的佔位高度（數字，單位 px），鍵為廣告位位置標識（與「廣告位」頁的位置一致，如 header），可減少頁面抖動（CLS）。'),
    },
  ],
};

interface AdSlotOut {
  id: number;
  position: string;
  type: string;
  config: Record<string, unknown>;
  sort: number;
}

/** 时间窗内、启用、且 adsense 位需已配置 client 方可见（§17.3 未配置 client 自动隐藏全部 adsense 位） */
async function queryActiveSlots(db: D1b, hasClient: boolean): Promise<AdSlotOut[]> {
  const now = nowSec();
  const r = await db
    .prepare<{ id: number; position: string; type: string; config: string; sort: number }>(
      `SELECT id,position,type,config,sort FROM bbs_ad_slot
       WHERE enabled = 1 AND (start_date = 0 OR start_date <= ?) AND (end_date = 0 OR end_date >= ?)
       ORDER BY sort DESC, id ASC LIMIT 50`,
    )
    .bind(now, now)
    .all();
  const out: AdSlotOut[] = [];
  for (const row of r.results) {
    if (row.type === 'adsense' && !hasClient) continue;
    let cfg: Record<string, unknown> = {};
    try {
      cfg = JSON.parse(row.config || '{}') as Record<string, unknown>;
    } catch {
      cfg = {};
    }
    out.push({ id: Number(row.id), position: String(row.position), type: String(row.type), config: cfg, sort: Number(row.sort) });
  }
  return out;
}

function httpDate(v: number): string {
  return new Date(v * 1000).toUTCString();
}

/** ads.txt（契约③ registerRoute）：发布商 ID 存 ext:ads:secret；未配置则 404（不输出空文件干扰收录） */
async function adsTxt(c: unknown): Promise<Response> {
  const ctx = c as { get: (k: string) => unknown; env: SecretsEnv };
  const db = ctx.get('db') as D1b;
  const secret = await loadExtSecret(db, 'ads', ctx.env);
  const publisher = typeof secret.publisherId === 'string' ? secret.publisherId.trim() : '';
  if (!publisher) return new Response(null, { status: 404 });
  const line = `google.com, ${publisher}, DIRECT, f08c47fec0942fa0`;
  return new Response(`${line}\n`, {
    status: 200,
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      // HTTP 头不支持括号注释：日期改用标准 last-modified 承载（原 `max-age=3600 (2026-…)` 属畸形指令）
      'cache-control': 'public, max-age=3600, s-maxage=3600',
      'last-modified': httpDate(nowSec()),
    },
  });
}

export const adsPlugin: ExtensionModule = {
  manifest: {
    id: 'ads',
    name: L('广告系统', '廣告系統'),
    version: '1.0.0',
    installed: 1,
    enable: 0, // 出厂停用：论坛默认无广告（§17、决策 8）
    capabilities: { types: ['html', 'image', 'adsense'] },
  },
  schema: ADS_SCHEMA,
  setup(api: ExtensionApi) {
    api.registerRoute('GET', '/ads.txt', adsTxt);
    // 契约 ⑦：已启用广告位配置随核心 bootstrap 一次下发，不产生额外请求
    api.contributeBootstrap(async (ext) => {
      const ctx = api.ctx;
      if (!ctx) return;
      const { db, cache, env } = ctx as { db: D1b; cache: Cache; env?: SecretsEnv };
      // runlevel 关站短路，广告自动停投（§17.4）
      const setting = await loadSetting(cache, db);
      if (setting.runlevel <= RunLevel.CLOSED_SITE) return;
      const [config, secret] = await Promise.all([
        loadExtConfig(cache, db, 'ads'),
        loadExtSecret(db, 'ads', env),
      ]);
      const client = typeof secret.client === 'string' ? secret.client.trim() : '';
      const slots = await queryActiveSlots(db, client !== '');
      const placeholder = (config.placeholder && typeof config.placeholder === 'object' ? config.placeholder : {}) as Record<string, number>;
      ext['ads'] = {
        client: client || null,
        cmp: config.cmp === 1 ? 1 : 0,
        placeholder,
        slots,
      };
    });
  },
};
