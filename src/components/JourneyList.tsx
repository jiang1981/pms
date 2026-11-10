import { useState, type ReactNode } from 'react';
import { BellRing, Check, ChevronDown, CircleSlash, Clock3, History, MessageCircle, X } from 'lucide-react';
import { Avatar, Badge, EmptyState } from './ui';
import { formatShortDateTime } from '../lib/format';
import type { Tone } from '../lib/types';
import './change-timeline.css';
import './requirement-flow.css';

/** 流程留痕节点：与需求详情的 req-node 体系共用同一套结构与样式 */
export interface JourneyNode {
  key: string;
  title: string;
  typeLabel?: string;
  typeTone?: Tone;
  statusLabel: string;
  statusTone: Tone;
  mark: 'approved' | 'rejected' | 'notified' | 'skipped' | 'pending' | 'reply';
  index: number;
  people: string[];
  decidedBy?: string | null;
  decidedAt?: string | null;
  showDecided: boolean;
  duty?: string;
  skip?: string;
  note?: string;
  checklist: string[];
}

/** 一条父记录：创建、评审、变更、状态流转、转项目、备注等统一事件模型 */
export interface JourneyEvent {
  key: string;
  category: string;
  tone: Tone;
  title: string;
  actor: string;
  time: string;
  statusLabel?: string;
  statusTone?: Tone;
  /** 一行摘要：节点数 / 已决数 / 当前节点等 */
  summary?: string;
  detail?: string;
  nodes?: JourneyNode[];
  notifiers?: string[];
  /** 创建记录的可折叠初始信息 */
  facts?: { label: string; value: string }[];
  /** 变更对比、关联项目/合并需求等页面内补充内容 */
  extra?: ReactNode;
  defaultOpen?: boolean;
}

const JOURNEY_PAGE = 10;

/**
 * 父事件圆点状态：驳回 / 进行中 / 通过之外，neutral 与 info 都是已经发生过的留痕，
 * 统一落到 is-done 实心态；默认空心圆点只代表「还没有结论」，不能用来承载历史事件。
 */
function dotStateClass(tone: Tone) {
  if (tone === 'danger') return 'is-rejected';
  if (tone === 'warning') return 'is-active';
  if (tone === 'success') return 'is-approved';
  return 'is-done';
}

function JourneyNodeItem({ node }: { node: JourneyNode }) {
  return (
    <li className={`req-node is-${node.mark}${node.mark === 'pending' ? ' is-active' : ''}`}>
      <span className="req-node-mark">
        {node.mark === 'approved' ? (
          <Check size={12} />
        ) : node.mark === 'rejected' ? (
          <X size={12} />
        ) : node.mark === 'notified' ? (
          <BellRing size={12} />
        ) : node.mark === 'reply' ? (
          <MessageCircle size={12} />
        ) : node.mark === 'skipped' ? (
          <CircleSlash size={12} />
        ) : (
          node.index
        )}
      </span>
      <div className="req-node-body">
        <div className="req-node-top">
          <strong>{node.title}</strong>
          {node.typeLabel ? <Badge tone={node.typeTone ?? 'neutral'}>{node.typeLabel}</Badge> : null}
          <Badge tone={node.statusTone} dot>
            {node.statusLabel}
          </Badge>
          <span className="req-node-people">
            {node.people.map((name) => (
              <span className="req-node-person" key={name}>
                <Avatar name={name} size={19} />
                {name}
              </span>
            ))}
          </span>
        </div>
        {node.duty ? <p className="req-node-duty">{node.duty}</p> : null}
        {node.skip ? <p className="req-node-skip">{node.skip}</p> : null}
        {node.showDecided ? (
          <div className="req-node-decided">
            {node.decidedBy ? <Avatar name={node.decidedBy} size={19} /> : null}
            <strong>{node.decidedBy ?? node.people[0] ?? '—'}</strong>
            {node.decidedAt ? <em>{formatShortDateTime(node.decidedAt)}</em> : null}
          </div>
        ) : null}
        {node.checklist.length ? (
          <div className="req-node-checklist">
            {node.checklist.map((item, index) => (
              <span key={`${item}-${index}`}>
                <Check size={11} />
                {item}
              </span>
            ))}
          </div>
        ) : null}
        {node.note ? <p className="req-node-note">{node.note}</p> : null}
      </div>
    </li>
  );
}

/** 项目历程 / 需求历程共用：单 panel 内按时间倒序的混合事件列表 */
export default function JourneyList({
  events,
  emptyDescription
}: {
  events: JourneyEvent[];
  emptyDescription: string;
}) {
  const [limit, setLimit] = useState(JOURNEY_PAGE);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  if (!events.length) {
    return (
      <div className="journey-body">
        <EmptyState compact icon={History} title="暂无历程记录" description={emptyDescription} />
      </div>
    );
  }

  return (
    <div className="journey-body">
      <ul className="change-tl journey-list">
        {events.slice(0, limit).map((event) => {
          const isOpen = expanded[event.key] ?? Boolean(event.defaultOpen);
          const nodes = event.nodes ?? [];
          const facts = event.facts ?? [];
          const hasDetails = nodes.length > 0 || facts.length > 0 || Boolean(event.extra);
          const childrenId = `journey-children-${event.key}`;
          const toggleOpen = () => setExpanded((prev) => ({ ...prev, [event.key]: !isOpen }));
          const head = (
            <>
              <Badge tone={event.tone}>{event.category}</Badge>
              <strong className="journey-title">{event.title}</strong>
              {event.statusLabel ? (
                <Badge tone={event.statusTone ?? 'neutral'} dot>
                  {event.statusLabel}
                </Badge>
              ) : null}
              {event.actor && event.actor !== '未留痕' ? (
                <span className="change-tl-who">
                  <Avatar name={event.actor} size={16} /> {event.actor}
                </span>
              ) : (
                <span className="change-tl-who">操作人未留痕</span>
              )}
              <span className="change-tl-time">
                <Clock3 size={10} /> {formatShortDateTime(event.time)}
              </span>
              {hasDetails ? (
                <ChevronDown
                  size={12}
                  className={`journey-caret${isOpen ? ' is-open' : ''}`}
                  aria-hidden="true"
                />
              ) : null}
            </>
          );
          return (
            <li key={event.key} className={`change-tl-node ${dotStateClass(event.tone)}`}>
              <span className="change-tl-dot" />
              <div className="change-tl-body">
                {hasDetails ? (
                  <button
                    type="button"
                    className="change-tl-head journey-parent"
                    aria-expanded={isOpen}
                    aria-controls={childrenId}
                    onClick={toggleOpen}
                  >
                    {head}
                  </button>
                ) : (
                  <div className="change-tl-head">{head}</div>
                )}
                {event.summary ? <p className="journey-summary">{event.summary}</p> : null}
                {event.detail ? <p className="change-tl-reason">{event.detail}</p> : null}
                {hasDetails ? (
                  <div id={childrenId} className="journey-children" hidden={!isOpen}>
                    {facts.length ? (
                      <dl className="journey-facts">
                        {facts.map((fact) => (
                          <div key={fact.label}>
                            <dt>{fact.label}</dt>
                            <dd>{fact.value}</dd>
                          </div>
                        ))}
                      </dl>
                    ) : null}
                    {event.extra}
                    {nodes.length ? (
                      <ol
                        className={`req-node-list journey-node-list${nodes.length > 6 ? ' is-scroll' : ''}`}
                      >
                        {nodes.map((node) => (
                          <JourneyNodeItem node={node} key={node.key} />
                        ))}
                      </ol>
                    ) : null}
                    {event.notifiers?.length ? (
                      <p className="req-flow-cc">
                        结论知会
                        {event.notifiers.map((name) => (
                          <span className="req-flow-cc-person" key={name}>
                            <Avatar name={name} size={18} /> {name}
                          </span>
                        ))}
                      </p>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
      {events.length > limit ? (
        <div className="journey-more">
          <button className="btn btn-ghost btn-sm" onClick={() => setLimit((value) => value + JOURNEY_PAGE)}>
            <History size={13} /> 加载更多（剩余 {events.length - limit} 条）
          </button>
        </div>
      ) : null}
    </div>
  );
}
