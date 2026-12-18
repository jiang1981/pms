import { api } from '../lib/api';
import { useApi } from '../hooks/useApi';
import { useSession } from '../lib/session';
import { ErrorBlock, LoadingBlock } from '../components/ui';
import { CockpitPanels, CockpitSummary, TaskRiskBoard } from '../components/ManagementCockpit';
import Board from './Board';

/**
 * 经营（部门）· 项目组合页签。
 *
 * S1.1：原「团队驾驶舱」（/team/cockpit）并入本页签——驾驶舱的本期结论、21 项指标 CSV
 * 回到页首，需求 / 软件 / 交付 / 近 7 天进度写回等面板跟在部门泳道之后，
 * 周会要用的「结论 + 指标 + 项目明细 + 面板」在同一个页签内一次取全。
 *
 * 驾驶舱数据本身按 team:view + dataScope 在服务端收敛（S0-3），没有该权限时只显示项目组合，
 * 不额外暴露任何跨部门数据。查询参数由 Board 统一读写，页签切换不会重置部门。
 */
export default function OperationsPortfolio() {
  const { can } = useSession();
  const withCockpit = can('team:view');
  const cockpit = useApi(
    () => (withCockpit ? api.getTeamCockpit() : Promise.resolve(null)),
    [withCockpit]
  );

  const summary = !withCockpit ? null : cockpit.data ? (
    <CockpitSummary data={cockpit.data.management} />
  ) : cockpit.error ? (
    <ErrorBlock message={cockpit.error} onRetry={cockpit.reload} />
  ) : (
    <LoadingBlock label="正在汇总部门经营指标…" />
  );

  const panels = cockpit.data ? (
    <CockpitPanels
      data={cockpit.data.management}
      riskSlot={<TaskRiskBoard data={cockpit.data.management} />}
    />
  ) : null;

  return <Board cockpitSummary={summary} cockpitPanels={panels} />;
}
