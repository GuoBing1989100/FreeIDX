/**
 * 付费收入（后台独立入口）：与「积分设置 → 付费收入」标签同一份 IncomeCard，
 * 此处单独成页是因为站长查看收入不应先进积分设置再找标签。
 */
import { useAdminT } from '../t';
import { PageTitle } from '../ui';
import { IncomeCard } from './points-extra';

export function PayIncomePage() {
  const t = useAdminT();
  return (
    <div className="space-y-3">
      <PageTitle>{t('admin_credit_income')}</PageTitle>
      <IncomeCard />
    </div>
  );
}
