/**
 * 三个遗留功能扩展（manifest 仅供后台扩展目录可见）：
 *  - idx_view_boost                    虚拟点击：浏览量自增倍数（thread/routes.ts 读路由增量 ceil(beishu)）
 *  - idx_quick_reply   快速回复限制：单帖单用户回帖上限拦截（write/routes.ts）+ 前台下拉数据公开端点
 *  - idx_insert_code           插入代码：八个页面注入位原始 HTML 的公开读取端点（GET /api/insert-codes）
 * 与支付通道同理不进 EXTENSION_MODULES（不贡献 bootstrap/事件/注册路由，避免热路径预载 config）；
 * 行为侧由核心路由经 isEnabled(manifest, state) 判定启停，配置存 ext:{id}:config（后台通用表单读写）。
 */
import type { ExtensionManifest, ExtSchema, ExtField } from '@freeidx/shared';
import type { ExtensionApi, ExtensionModule } from '../core/extensions/registry';
import { L } from '../core/i18n';

const manifestOf = (id: string, name: Record<string, string>): ExtensionManifest => ({
  id,
  name,
  version: '1.0.0',
  installed: 1,
  enable: 0, // 出厂停用：浏览倍增/回帖拦截/代码注入均非常规默认，后台启用后才生效
});

/** 虚拟点击扩展：配置 { beishu }，浏览量增量 = ceil(beishu) */
export const IDX_EXT_ID = 'idx_view_boost';
export const IDX_MANIFEST: ExtensionManifest = manifestOf(IDX_EXT_ID, L('虚拟点击', '虛擬點擊'));
const IDX_SCHEMA: ExtSchema = {
  brief: L('虚拟点击：帖子浏览量按设定的倍数自动增加，用于前台热度展示。', '虛擬點擊：帖子瀏覽量按設定的倍數自動增加，用於前台熱度展示。'),
  intro: L('启用后每次浏览会按倍数增加浏览量：填 3 → 每次浏览 +3；填 0.5 → 每次浏览 +1（小数会向上取整）。倍数留空或 ≤0 时按 1（即正常计数）。', '啟用後每次瀏覽會按倍數增加瀏覽量：填 3 → 每次瀏覽 +3；填 0.5 → 每次瀏覽 +1（小數會向上取整）。倍數留空或 ≤0 時按 1（即正常計數）。'),
  fields: [
    {
      key: 'beishu',
      type: 'text',
      label: L('浏览量倍数', '瀏覽量倍數'),
      placeholder: L('如 3（留空或 ≤0 按 1）', '如 3（留空或 ≤0 按 1）'),
      help: L('每次浏览增加的浏览量倍数，填正数生效。注意：仅用于前台展示，不代表真实访问量。', '每次瀏覽增加的瀏覽量倍數，填正數生效。注意：僅用於前台展示，不代表真實訪問量。'),
    },
  ],
};
export const idxViewBoostModule: ExtensionModule = {
  manifest: IDX_MANIFEST,
  schema: IDX_SCHEMA,
  setup(_api: ExtensionApi): void {
    /* 行为接在核心 thread 读路由（views 增量），无注册点 */
  },
};

/** 快速回复限制扩展：配置键为存储键（勿改名） */
export const QUICK_REPLY_EXT_ID = 'idx_quick_reply';
export const QUICK_REPLY_MANIFEST: ExtensionManifest = manifestOf(QUICK_REPLY_EXT_ID, L('快速回复限制', '快速回覆限制'));
const QUICK_REPLY_SCHEMA: ExtSchema = {
  brief: L('快速回复限制：同一用户在单帖内的回帖数达上限后禁止继续回帖，并为回帖框提供常用语下拉。', '快速回覆限制：同一使用者在單帖內的回覆數達上限後禁止繼續回覆，並為回覆框提供常用語下拉。'),
  intro: L('启用后：回帖前校验「单帖回帖上限」——当帖子回帖数达到上限且该用户在本帖的回帖数也已达到上限时拦截；同时前台可按「默认回复语 + 备选回复语」渲染快速回复下拉。', '啟用後：回覆前校驗「單帖回覆上限」——當帖子回覆數達到上限且該使用者在本帖的回覆數也已達到上限時攔截；同時前台可按「預設回覆語 + 備選回覆語」渲染快速回覆下拉。'),
  fields: [
    {
      key: 'is_quick_reply_message',
      type: 'switch',
      label: L('启用限制与快捷语', '啟用限制與快捷語'),
      onValue: 1,
      offValue: 0,
      defaultOn: false,
      help: L('开启后达到上限的用户回帖会被拦截，前台快速回复下拉同步生效。', '開啟後達到上限的使用者回覆會被攔截，前台快速回覆下拉同步生效。'),
    },
    {
      key: 'quick_reply_message_default',
      type: 'text',
      label: L('默认回复语', '預設回覆語'),
      placeholder: L('如：感谢分享！', '如：感謝分享！'),
      help: L('下拉框第一项（默认选中），保存时不能为空。', '下拉框第一項（預設選中），儲存時不能為空。'),
    },
    {
      key: 'quick_reply_message',
      type: 'textarea',
      rows: 4,
      label: L('备选回复语', '備選回覆語'),
      placeholder: L('多条用 # 分隔，如：谢谢分享#学到了#顶一个', '多條用 # 分隔，如：謝謝分享#學到了#頂一個'),
      help: L('下拉框其余选项，多条之间用 # 分隔。', '下拉框其餘選項，多條之間用 # 分隔。'),
    },
    {
      key: 'post_message_count_by_uid',
      type: 'text',
      label: L('单帖回帖上限', '單帖回覆上限'),
      placeholder: L('如 10', '如 10'),
      help: L('同一用户在单个主题内最多可回帖次数；帖子现有回帖数达到该值后开始逐帖校验，保存时不能为 0。', '同一使用者在單個主題內最多可回覆次數；帖子現有回覆數達到該值後開始逐帖校驗，儲存時不能為 0。'),
    },
    {
      key: 'post_message_error',
      type: 'text',
      label: L('超出限制提示语', '超出限制提示語'),
      placeholder: L('如：您在本帖的回帖数已达上限，休息一下吧～', '如：您在本帖的回覆數已達上限，休息一下吧～'),
      help: L('达到上限后再回帖时向用户展示的提示，保存时不能为空。', '達到上限後再回覆時向使用者展示的提示，儲存時不能為空。'),
    },
  ],
};
export const idxQuickReplyModule: ExtensionModule = {
  manifest: QUICK_REPLY_MANIFEST,
  schema: QUICK_REPLY_SCHEMA,
  setup(_api: ExtensionApi): void {
    /* 拦截接在核心 write 回帖路由，下拉数据走 /api/quick-reply-message */
  },
};

/** 插入代码扩展：八个注入位原始 HTML，键名为存储键（勿改名） */
export const INSERT_CODE_EXT_ID = 'idx_insert_code';
const INSERT_CODE_MANIFEST: ExtensionManifest = manifestOf(INSERT_CODE_EXT_ID, L('插入代码', '插入程式碼'));
export const INSERT_CODE_KEYS = [
  'footer_end_htm',
  'footer_footer_left_end_htm',
  'footer_footer_right_end_htm',
  'footer_start_htm',
  'index_main_start_htm',
  'index_site_brief_after_htm',
  'thread_user_after_htm',
  'thread_message_after_htm',
] as const;

/** 注入位字段由 INSERT_CODE_KEYS 派生（键名单一来源），label/help 为各位置说明 */
const INSERT_CODE_FIELD_META: Record<(typeof INSERT_CODE_KEYS)[number], { label: ReturnType<typeof L>; help: ReturnType<typeof L> }> = {
  footer_end_htm: {
    label: L('页脚末尾', '頁腳末尾'),
    help: L('全站页脚最末尾（</body> 前），适合放全站统计/全局脚本。', '全站頁腳最末尾（</body> 前），適合放全站統計/全域腳本。'),
  },
  footer_footer_left_end_htm: {
    label: L('页脚左列末尾', '頁腳左列末尾'),
    help: L('页脚左侧栏目（站点信息列）末尾。', '頁腳左側欄目（站點資訊列）末尾。'),
  },
  footer_footer_right_end_htm: {
    label: L('页脚右列末尾', '頁腳右列末尾'),
    help: L('页脚右侧栏目（友情链接/联系方式列）末尾。', '頁腳右側欄目（友情連結/聯絡方式列）末尾。'),
  },
  footer_start_htm: {
    label: L('页脚顶部', '頁腳頂部'),
    help: L('页脚区块开始处。', '頁腳區塊開始處。'),
  },
  index_main_start_htm: {
    label: L('首页列表顶部', '首頁列表頂部'),
    help: L('首页主题列表区开始处。', '首頁主題列表區開始處。'),
  },
  index_site_brief_after_htm: {
    label: L('首页侧栏', '首頁側欄'),
    help: L('首页侧栏「站点简介」之后。', '首頁側欄「站點簡介」之後。'),
  },
  thread_user_after_htm: {
    label: L('帖子侧栏用户卡后', '帖子側欄使用者卡後'),
    help: L('帖子页侧栏楼主用户信息卡之后。', '帖子頁側欄樓主使用者資訊卡之後。'),
  },
  thread_message_after_htm: {
    label: L('帖子楼层内容后', '帖子樓層內容後'),
    help: L('帖子页每个楼层正文之后。', '帖子頁每個樓層正文之後。'),
  },
};
const INSERT_CODE_SCHEMA: ExtSchema = {
  brief: L('插入代码：在页脚、首页、帖子页等 8 个页面位置注入自定义 HTML，适合统计脚本、验证代码、自定义挂件。', '插入程式碼：在頁腳、首頁、帖子頁等 8 個頁面位置注入自訂 HTML，適合統計腳本、驗證碼、自訂掛件。'),
  intro: L('启用后，下面各位置填写的 HTML 会按对应位置显示在前台页面；留空的位置不显示。内容按原样输出，请自行确保 HTML 安全可信。', '啟用後，下面各位置填寫的 HTML 會按對應位置顯示在前台頁面；留空的位置不顯示。內容按原樣輸出，請自行確保 HTML 安全可信。'),
  fields: INSERT_CODE_KEYS.map(
    (key): ExtField => ({
      key,
      type: 'textarea',
      rows: 3,
      label: INSERT_CODE_FIELD_META[key].label,
      help: INSERT_CODE_FIELD_META[key].help,
    }),
  ),
};
export const idxInsertCodeModule: ExtensionModule = {
  manifest: INSERT_CODE_MANIFEST,
  schema: INSERT_CODE_SCHEMA,
  setup(_api: ExtensionApi): void {
    /* 注入位经 GET /api/insert-codes 下发，前端按位置渲染 */
  },
};
