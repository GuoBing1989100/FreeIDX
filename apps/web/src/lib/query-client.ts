/** 共享 QueryClient：main.tsx 挂载用，auth store 在登录/登出后失效全量查询以刷新服务端按访问者下发的权限/计数 */
import { QueryClient } from '@tanstack/react-query';
import { Code } from '@freeidx/shared';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      /** 缓存保留 5min：列表/详情来回切换不重复请求，超出后释放内存 */
      gcTime: 5 * 60_000,
      /**
       * 弱网重试（UX 项 B）：从 1 次提到 2 次，配逐步退避（0.6s → 1.5s）。
       * 单次请求 8s 超时（api.ts），2 次重试把「一次抖动就白屏」的概率压下去；
       * 退避而不是立刻重连，是为了给移动网那一跳的 TCP 重传留出恢复窗口。
       * 业务错（4xx 信封码）不重试：码是确定的，重试只会让用户多点几次同样的失败。
       */
      retry: (failureCount, error) => {
        const code = (error as { code?: number } | null)?.code;
        if (code === Code.NOT_LOGIN || code === Code.NO_PERMISSION || code === Code.NOT_FOUND) return false;
        return failureCount < 2;
      },
      retryDelay: (attempt) => Math.min(600 * 2 ** attempt, 2_000),
      /**
       * 关闭「回到标签页就重取」（性能/用量项 D3）。
       * 长驻标签页的用户每次切回来都会让全部过期查询各打一次 Worker 请求（首页 5~8 个），
       * 对免费层请求额度是纯放大，而 30s 新鲜度对论坛内容已经够用。
       * 需要即时性的场景由写操作/登录态变更显式 invalidate（见 store/auth 与各页 mutation）。
       */
      refetchOnWindowFocus: false,
    },
  },
});
