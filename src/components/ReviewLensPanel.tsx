import { ArrowRight, ListChecks, Settings2, ShieldCheck } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import type { ReviewLens, ReviewLensFlow, ReviewLensStep } from '../lib/types';
import { AvatarGroup, Badge } from './ui';

function StepCard({ step, flow }: { step: ReviewLensStep; flow: ReviewLensFlow }) {
  const navigate = useNavigate();
  return (
    <div className={`lens-step ${step.mine ? 'is-mine' : ''}`}>
      <span className="lens-sequence">{step.sequence}</span>
      <div className="lens-body">
        <div className="lens-title">
          <strong>{step.label}</strong>
          {step.mine ? <Badge tone="info">你的节点</Badge> : null}
          {step.pending > 0 ? <em className="lens-pending">{step.pending} 项待处理</em> : null}
        </div>
        <p className="lens-duty">{step.duty || '按审批流设置确认本节点的结论'}</p>
        {step.mine && step.checklist.length > 0 ? (
          <ul className="lens-checklist">
            {step.checklist.slice(0, 3).map((item) => (
              <li key={item}>
                <ListChecks size={11} />
                <span>{item}</span>
              </li>
            ))}
          </ul>
        ) : null}
        <div className="lens-foot">
          {step.candidates.length > 0 ? (
            <>
              <AvatarGroup names={step.candidates} limit={3} />
              <span className="lens-candidates">{step.candidates.join('、')}</span>
            </>
          ) : (
            <span className="lens-candidates">暂未配置该节点候选人</span>
          )}
          {flow.key === 'requirement' && (step.mine || step.pending > 0) ? (
            <button className="lens-link" onClick={() => navigate('/requirements')}>
              评审队列 <ArrowRight size={12} />
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export function ReviewLensPanel({
  lens,
  canConfigure,
  actorRoleLabel
}: {
  lens: ReviewLens;
  canConfigure: boolean;
  actorRoleLabel: string;
}) {
  const navigate = useNavigate();
  const requirement = lens.flows.find((flow) => flow.key === 'requirement');
  const otherFlows = lens.flows.filter((flow) => flow.key !== 'requirement' && flow.mySteps.length > 0);
  const myLabels = lens.flows.flatMap((flow) => flow.mySteps.map((step) => `${flow.label} · ${step.label}`));

  const description = lens.inChain
    ? `你所在节点：${myLabels.join('；')}。评审时按各自关注点逐项确认，结论会写入节点留痕。`
    : `你当前不在审批链路上。${actorRoleLabel}可以看到每个节点由谁把关、关注什么，方便对齐口径。`;

  return (
    <section className="panel lens-panel">
      <div className="panel-header">
        <div>
          <h2 className="panel-title">评审职责地图</h2>
          <p>{description}</p>
        </div>
        {canConfigure ? (
          <button className="section-link" onClick={() => navigate('/system/flows')}>
            <Settings2 size={13} />
            审批流设置
          </button>
        ) : null}
      </div>

      {requirement ? (
        <div className="lens-chain">
          <span className="lens-caption">
            <ShieldCheck size={12} />
            {requirement.label}
          </span>
          {requirement.steps.map((step) => (
            <StepCard key={step.key} step={step} flow={requirement} />
          ))}
        </div>
      ) : null}

      {otherFlows.length > 0 ? (
        <div className="lens-other">
          {otherFlows.map((flow) => (
            <div className="lens-other-row" key={flow.key}>
              <span className="lens-other-label">{flow.label}</span>
              <div className="lens-other-steps">
                {flow.mySteps.map((step) => (
                  <span className="lens-other-chip" key={step.key}>
                    <strong>{step.label}</strong>
                    <em>{step.duty}</em>
                    {step.pending > 0 ? <i>{step.pending}</i> : null}
                  </span>
                ))}
              </div>
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}
