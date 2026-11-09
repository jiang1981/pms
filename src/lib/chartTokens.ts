import { useEffect, useState } from 'react';

/** 图表用到的设计 token：ECharts 画布不解析 CSS 变量，统一在这里读取为实际色值 */
export interface ChartTokens {
  accent: string;
  warning: string;
  danger: string;
  info: string;
  ink: string;
  ink700: string;
  line: string;
  lineStrong: string;
  surface: string;
  surfaceSoft: string;
}

const TOKEN_VARS: Record<keyof ChartTokens, string> = {
  accent: '--accent-600',
  warning: '--warning-600',
  danger: '--danger-600',
  info: '--info-600',
  ink: '--ink-500',
  ink700: '--ink-700',
  line: '--line',
  lineStrong: '--line-strong',
  surface: '--surface',
  surfaceSoft: '--surface-soft'
};

export function readChartTokens(): ChartTokens {
  const style = getComputedStyle(document.documentElement);
  const read = (name: string) => style.getPropertyValue(name).trim();
  const tokens = {} as ChartTokens;
  (Object.keys(TOKEN_VARS) as (keyof ChartTokens)[]).forEach((key) => {
    tokens[key] = read(TOKEN_VARS[key]);
  });
  return tokens;
}

/**
 * 读取当前主题色值；监听根节点主题属性变化，换肤后图表自动重新取色。
 * 本项目目前只有浅色主题，属性监听为后续暗色主题预留，不额外引入监听成本。
 */
export function useChartTokens(): ChartTokens {
  const [tokens, setTokens] = useState<ChartTokens>(readChartTokens);
  useEffect(() => {
    const refresh = () => {
      const next = readChartTokens();
      setTokens((prev) => {
        const keys = Object.keys(next) as (keyof ChartTokens)[];
        return keys.every((key) => prev[key] === next[key]) ? prev : next;
      });
    };
    const observer = new MutationObserver(refresh);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'data-theme', 'style']
    });
    return () => observer.disconnect();
  }, []);
  return tokens;
}
