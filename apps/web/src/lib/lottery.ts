/**
 * 发现页抽奖轮盘前台 API（v16，迁移 0048）。
 * 概率权重不下发：state.prizes 仅含展示字段，抽奖结果由服务端权重随机决定。
 */
import { apiGet, apiSend } from './api';

/** 活动配置（config.open 为服务端按开关+时间窗算出的当前是否可抽） */
export interface LotteryConfigDTO {
  enabled: number;
  mode: number;
  daily_limit: number;
  cost_credit_type: number;
  cost_amount: number;
  daily_start: number;
  daily_end: number;
  start_at: number;
  end_at: number;
  title: string;
  subtitle: string;
  big_win_threshold: number;
  big_win_limit: number;
  open: boolean;
  reason: string;
}

/** 公开奖品（无 weight/stock 之外的敏感字段；stock 仅用于展示剩余，-1 无限） */
export interface LotteryPrizeDTO {
  id: number;
  name: string;
  /** 0 谢谢参与 / 1 金币 / 2 经验 / 3 狗币(分) / 4 金币卡密 */
  reward_type: number;
  amount: number;
  icon: string;
  sort: number;
  stock: number;
}

export interface LotteryMyDTO {
  today_count: number;
  /** -1 = 不限次数 */
  remain: number;
  balances: { golds: number; credits: number; rmbs: number };
}

export interface LotteryState {
  config: LotteryConfigDTO;
  prizes: LotteryPrizeDTO[];
  my: LotteryMyDTO | null;
}

export interface LotteryDrawResult {
  prize: { id: number; name: string; reward_type: number; amount: number; icon: string };
  /** 转盘目标下标（以 state.prizes 顺序为准；前端优先按 prize.id 重算） */
  index: number;
  record: {
    id: number;
    card_code: string;
    reward_amount: number;
    reward_type: number;
    cost: number;
    create_date: number;
  };
  balances: { golds: number; credits: number; rmbs: number };
  today_count: number;
  remain: number;
}

export interface LotteryRecordDTO {
  id: number;
  uid: number;
  prize_id: number;
  prize_name: string;
  reward_type: number;
  reward_amount: number;
  card_code: string;
  cost: number;
  biz_key: string;
  create_date: number;
}

/** GET /api/lottery/state：活动配置 + 公开奖品 + 登录态次数/余额 */
export function getLotteryState(): Promise<LotteryState> {
  return apiGet<LotteryState>('/api/lottery/state');
}

/** POST /api/lottery/draw：抽奖（biz_key 可选，缺省服务端生成；同 key 幂等） */
export function drawLottery(bizKey?: string): Promise<LotteryDrawResult> {
  return apiSend<LotteryDrawResult>('POST', '/api/lottery/draw', bizKey ? { biz_key: bizKey } : {});
}

/** GET /api/lottery/records：我的中奖记录（分页） */
export function getMyLotteryRecords(page = 1, size = 20): Promise<{ list: LotteryRecordDTO[]; page: number; size: number }> {
  return apiGet<{ list: LotteryRecordDTO[]; page: number; size: number }>(`/api/lottery/records?page=${page}&size=${size}`);
}

/** 公开大奖公示条目（v23；v24 带出奖励类型，按类型格式化金额/单位） */
export interface LotteryBigWinDTO {
  id: number;
  uid: number;
  username: string;
  avatar: number;
  prize_name: string;
  reward_type: number;
  reward_amount: number;
  create_date: number;
}

export interface LotteryBigWins {
  list: LotteryBigWinDTO[];
  threshold: number;
}

/** GET /api/lottery/big-wins：公开大奖公示（游客可读，仅金币达标中奖） */
export function getLotteryBigWins(): Promise<LotteryBigWins> {
  return apiGet<LotteryBigWins>('/api/lottery/big-wins');
}
