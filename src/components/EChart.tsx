import { useEffect, useMemo, useRef } from 'react';
import type { CSSProperties } from 'react';
import { init, use } from 'echarts/core';
import type { ECharts, EChartsCoreOption } from 'echarts/core';
import { PieChart } from 'echarts/charts';
import { TooltipComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';

// 按需注册：当前只用到饼图（双环与任务分布均以饼图实现）和 tooltip
use([PieChart, TooltipComponent, CanvasRenderer]);

export interface EChartProps {
  option: EChartsCoreOption;
  className?: string;
  style?: CSSProperties;
  /** 初始化完成后回传实例，供页面做图例联动（highlight / showTip） */
  onReady?: (chart: ECharts) => void;
}

/**
 * ECharts 薄封装：统一初始化、ResizeObserver 自适应与销毁，页面只负责传 option。
 * option 里带 formatter 函数，无法做深比较，因此用序列化结果作为更新信号；
 * 数值或颜色变化时签名随之变化才会 setOption，避免父组件每次渲染都重建画布。
 */
export default function EChart({ option, className, style, onReady }: EChartProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<ECharts | null>(null);
  const readyRef = useRef(onReady);
  readyRef.current = onReady;
  const signature = useMemo(() => JSON.stringify(option), [option]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const chart = init(host, undefined, { renderer: 'canvas' });
    chartRef.current = chart;
    readyRef.current?.(chart);
    const observer = new ResizeObserver(() => chart.resize());
    observer.observe(host);
    return () => {
      observer.disconnect();
      chart.dispose();
      chartRef.current = null;
    };
  }, []);

  useEffect(() => {
    chartRef.current?.setOption(option, { notMerge: true });
    // 仅以序列化签名触发；formatter 逻辑本身不随渲染变化
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);

  return <div ref={hostRef} className={className} style={style} aria-hidden="true" />;
}
