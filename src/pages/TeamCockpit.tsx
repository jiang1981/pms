import { useApi } from '../hooks/useApi';
import { api } from '../lib/api';
import { todayLabel } from '../lib/format';
import { ManagementCockpit, TaskRiskBoard } from '../components/ManagementCockpit';
import { ErrorBlock, LoadingBlock, PageHeader } from '../components/ui';

export default function TeamCockpit() {
  const { data, loading, error, reload } = useApi(api.getTeamCockpit, []);

  if (loading && !data) {
    return (
      <div className="page">
        <PageHeader eyebrow={todayLabel()} title="团队驾驶舱" description="正在按团队成员口径汇总…" />
        <div className="panel">
          <LoadingBlock label="正在加载团队数据…" />
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="page">
        <PageHeader eyebrow={todayLabel()} title="团队驾驶舱" description="团队数据加载遇到问题。" />
        <ErrorBlock message={error || '暂无数据'} onRetry={reload} />
      </div>
    );
  }

  const { scope, management } = data;

  return (
    <div className="page">
      <PageHeader
        eyebrow={todayLabel()}
        title="团队驾驶舱"
        description={`共 ${scope.teamCount} 个团队 / ${scope.memberCount} 名成员，需求、项目、任务与日报只统计团队成员名下的数据。`}
      />
      <ManagementCockpit data={management} riskSlot={<TaskRiskBoard data={management} />} />
    </div>
  );
}
