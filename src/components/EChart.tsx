import { useEffect, useMemo, useRef } from 'react';
import type { CSSProperties } from 'react';
import { init, use } from 'echarts/core';
import type { ECharts, EChartsCoreOption } from 'echarts/core';
import { LineChart, PieChart } from 'echarts/charts';
import { GridComponent, LegendComponent, TooltipComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';

// 按需注册：双环与任务分布用饼图，任务燃尽与驾驶舱 EVM 用折线图；
// 坐标轴随 GridComponent 引入，axisPointer 随 TooltipComponent 引入，
// 驾驶舱两张折线图用了 legend，必须显式注册 LegendComponent，否则图例静默降级不渲染。
use([PieChart, LineChart, TooltipComponent, GridComponent, LegendComponent, CanvasRenderer]);

export interface EChartProps {
  option: EChartsCoreOption;
  className?: string;
  style?: CSSProperties;
  /**
   * 图表的可读替代：传入后图表容器成为 role="img" 并带名称；
   * 外层已有 role="img" + aria-label 的图表保持 aria-hidden，避免嵌套两个 img 角色。
   */
  ariaLabel?: string;
  /** 初始化完成后回传实例，供页面做图例联动（highlight / showTip） */
  onReady?: (chart: ECharts) => void;
}

/**
 * ECharts 薄封装：统一初始化、ResizeObserver 自适应与销毁，页面只负责传 option。
 * option 里带 formatter 函数，无法做深比较，因此用序列化结果作为更新信号；
 * 数值或颜色变化时签名随之变化才会 setOption，避免父组件每次渲染都重建画布。
 */
export default function EChart({ option, className, style, ariaLabel, onReady }: EChartProps) {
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

  return (
    <div
      ref={hostRef}
      className={className}
      style={style}
      {...(ariaLabel ? { role: 'img', 'aria-label': ariaLabel } : { 'aria-hidden': true })}
    />
  );
}
