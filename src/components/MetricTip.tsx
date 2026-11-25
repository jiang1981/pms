import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ReactNode } from 'react';

/**
 * EVM / 健康度区块里缩写的统一说明。
 * 口径与 server/earned-value.js、server/health.js 保持一致：阈值默认 SPI/CPI ≥0.9 正常、<0.9 黄、<0.8 红。
 */
export const METRIC_TIPS: Record<string, { full: string; body: string }> = {
  PV: {
    full: 'PV 计划价值（Planned Value）',
    body: '按基线计划日期折算，截至今天「本应完成」的预算工时：Σ 任务 BAC × 计划完成比例。只反映计划要求，不代表已完成成果。'
  },
  EV: {
    full: 'EV 挣值（Earned Value）',
    body: '已完成工作折算的预算工时：Σ 任务 BAC × 确认进度（验收通过前最高 90%）。只反映已确认的产出，不含未确认的自报进度。'
  },
  AC: {
    full: 'AC 实际成本（Actual Cost）',
    body: '已完成工作实际投入的累计工时，取自任务实际工时（日报与工时填报写回）。与 EV 对比可判断成本效率。'
  },
  BAC: {
    full: 'BAC 完工预算（Budget at Completion）',
    body: '项目全部叶子任务的预算工时之和，锁定基线后作为 EVM 的分母；与执行统计里的「总工时」同值。'
  },
  SPI: {
    full: 'SPI 进度绩效指数（Schedule Performance Index）',
    body: 'SPI = EV ÷ PV。≥1 符合计划；0.9–1 略慢于计划；<0.9 黄色预警，<0.8 红色预警。PV 为 0 或不足 BAC 10% 时只展示、不参与评分。'
  },
  CPI: {
    full: 'CPI 成本绩效指数（Cost Performance Index）',
    body: 'CPI = EV ÷ AC。≥1 成本效率正常；0.9–1 需关注；<0.9 黄色预警，<0.8 红色预警。AC 为 0 时不计算。'
  },
  EAC: {
    full: 'EAC 完工估算（Estimate at Completion）',
    body: 'EAC = AC + ETC（剩余工时），按当前投入与剩余工作量推算的项目总成本。高于 BAC 即预计超预算。'
  },
  ETC: {
    full: 'ETC 完工尚需（Estimate to Complete）',
    body: 'ETC = 剩余工时 = EAC − AC。当前页面以「剩余工时」呈现，与执行统计中的剩余工时同值。'
  },
  VAC: {
    full: 'VAC 完工偏差（Variance at Completion）',
    body: 'VAC = BAC − EAC。≥0 预计不超预算；<0 预计超支，负值的绝对值即预计超出的工时。'
  }
};

/** 触发词只加虚线下划线，不增加图标或额外行高，避免挤动指标行。
 *  字号/字重/颜色/行高/字距一律继承上下文；下划线固定 1px，避免标题与图例深浅粗细不一。 */
const triggerClass =
  `relative inline cursor-help border-0 bg-transparent p-0 text-inherit tracking-[inherit] [text-decoration-thickness:1px] underline decoration-dotted decoration-[color:var(--ink-300)] underline-offset-[2px] transition-colors after:absolute after:top-1/2 after:left-1/2 after:h-6 after:w-6 after:-translate-x-1/2 after:-translate-y-1/2 after:content-[''] hover:text-[color:var(--ink-800)] hover:decoration-[var(--ink-400)]`;

/* 气泡挂到 body：指标常位于 overflow-hidden / overflow-auto 容器内（图表卡、五维表），
   就地绝对定位会被裁剪；固定定位再按视口夹取，窄屏也不会越界。 */
const bubbleClass =
  'pointer-events-none fixed z-[80] rounded-[8px] border border-[var(--line)] bg-[var(--surface)] px-[10px] py-[7px] text-left text-[length:var(--text-meta)] font-normal leading-[1.6] whitespace-normal text-[color:var(--ink-600)] shadow-[var(--shadow-card)]';

const bubbleTitleClass = 'mb-[2px] block font-[650] text-[color:var(--ink-800)]';

export function MetricTip({
  term,
  children,
  className = ''
}: {
  term: string;
  children?: ReactNode;
  className?: string;
}) {
  const tip = METRIC_TIPS[term];
  const buttonRef = useRef<HTMLButtonElement>(null);
  const bubbleRef = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number; width: number } | null>(null);
  const id = useId();

  /* 先按触发词居中定位，再按气泡实际高度决定向上还是向下展开 */
  const place = useCallback(() => {
    if (!buttonRef.current) return;
    const rect = buttonRef.current.getBoundingClientRect();
    const width = Math.min(272, window.innerWidth - 16);
    const left = Math.min(Math.max(8, rect.left + rect.width / 2 - width / 2), window.innerWidth - width - 8);
    setPos({ left, top: rect.bottom + 6, width });
  }, []);

  useLayoutEffect(() => {
    if (open) place();
    else setPos(null);
  }, [open, place]);

  useLayoutEffect(() => {
    if (!open || !pos || !bubbleRef.current || !buttonRef.current) return;
    const bubble = bubbleRef.current.getBoundingClientRect();
    const rect = buttonRef.current.getBoundingClientRect();
    if (pos.top + bubble.height > window.innerHeight - 8) {
      const top = Math.max(8, rect.top - bubble.height - 6);
      if (Math.abs(top - pos.top) > 0.5) setPos({ ...pos, top });
    }
  }, [open, pos]);

  useEffect(() => {
    if (!open) return undefined;
    /* 滚动/缩放时跟随触发词重新定位，而不是直接关闭：键盘 Tab 聚焦时浏览器也会滚动页面 */
    let frame = 0;
    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        place();
      });
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    window.addEventListener('scroll', schedule, true);
    window.addEventListener('resize', schedule);
    window.addEventListener('keydown', onKey);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener('scroll', schedule, true);
      window.removeEventListener('resize', schedule);
      window.removeEventListener('keydown', onKey);
    };
  }, [open, place]);

  if (!tip) return <>{children ?? term}</>;

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={`${triggerClass} ${className}`}
        aria-describedby={open ? id : undefined}
        onMouseEnter={() => setOpen(true)}
        onMouseLeave={() => {
          if (document.activeElement !== buttonRef.current) setOpen(false);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
      >
        {children ?? term}
      </button>
      {open && pos
        ? createPortal(
            <span
              ref={bubbleRef}
              id={id}
              role="tooltip"
              className={bubbleClass}
              style={{ left: pos.left, top: pos.top, width: pos.width }}
            >
              <strong className={bubbleTitleClass}>{tip.full}</strong>
              {tip.body}
            </span>,
            document.body
          )
        : null}
    </>
  );
}

/* 长句里出现缩写时自动加说明；前后紧邻字母数字的不算（避免误伤普通英文词） */
const ABBR_SPLIT = /(?<![A-Za-z0-9])(BAC|EAC|ETC|VAC|SPI|CPI|PV|EV|AC)(?![A-Za-z0-9])/g;

/** 把一段含缩写的文案拆成「普通文本 + 可悬停说明」的片段，不改字号与行高 */
export function AbbrText({ text }: { text: string }) {
  const parts = text.split(ABBR_SPLIT);
  return (
    <>
      {parts.map((part, index) =>
        index % 2 === 1 && METRIC_TIPS[part] ? (
          <MetricTip key={index} term={part}>
            {part}
          </MetricTip>
        ) : (
          part
        )
      )}
    </>
  );
}
