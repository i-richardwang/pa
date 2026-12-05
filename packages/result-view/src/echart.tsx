import { useRef, useEffect } from "react";
import * as echarts from "echarts/core";
import { LineChart, BarChart, PieChart } from "echarts/charts";
import { GridComponent, TooltipComponent, LegendComponent } from "echarts/components";
import { SVGRenderer } from "echarts/renderers";
import { CHART_SERIES, CHART_CHROME, FONT_FAMILY } from "./design_tokens.ts";
import {
  chartTitles,
  drillCell,
  formatValue,
  type ViewModel,
  type DrillAction,
} from "./compiler.ts";
echarts.use([
  LineChart,
  BarChart,
  PieChart,
  GridComponent,
  TooltipComponent,
  LegendComponent,
  SVGRenderer,
]);
type ChartModel = Extract<ViewModel, { labels: string[] }>;
export function EChart({ model, onDrilldown }: { model: ChartModel; onDrilldown?: DrillAction }) {
  const host = useRef<HTMLDivElement>(null);
  const drillRef = useRef(onDrilldown);
  drillRef.current = onDrilldown;
  useEffect(() => {
    const el = host.current!;
    const chart = echarts.init(el, undefined, { renderer: "svg" });
    const theme = matchMedia("(prefers-color-scheme: dark)");
    const render = () => {
      const dark =
        getComputedStyle(el).colorScheme === "dark" ||
        (getComputedStyle(el).colorScheme !== "light" && theme.matches);
      const mode = dark ? "dark" : "light";
      const axisLine = { lineStyle: { color: CHART_CHROME.gridEdge[mode] } };
      const palette = CHART_SERIES.map((c) => (dark ? c.dark : c.light));
      const fg = getComputedStyle(el).color;
      const pie = model.type === "pie";
      const series = model.series.map((s, i) => {
        const color = dark
          ? (CHART_SERIES.find((c) => c.light === s.color)?.dark ?? s.color)
          : s.color;
        return {
          type: s.form,
          name: s.name,
          yAxisIndex: s.axis,
          ...(pie ? { radius: ["0%", "66%"], center: ["50%", "52%"] } : { itemStyle: { color } }),
          label: {
            show: model.prefs.show_labels ?? false,
            color: fg,
            formatter: (p: { dataIndex: number }) =>
              formatValue(s.points[p.dataIndex]?.value ?? null, s.col),
          },
          data: model.labels.map((name, j) => ({
            name,
            value: s.points[j]?.value ?? null,
            ...(pie
              ? { itemStyle: { color: j === 0 ? color : palette[(i + j) % palette.length] } }
              : {}),
          })),
          tooltip: { valueFormatter: (n: number) => formatValue(n, s.col) },
        };
      });
      chart.setOption(
        {
          animation: false,
          textStyle: { color: fg, fontFamily: FONT_FAMILY },
          tooltip: {
            trigger: "item",
            renderMode: "richText",
            backgroundColor: CHART_CHROME.surface[mode],
            borderColor: CHART_CHROME.gridEdge[mode],
            textStyle: { color: fg },
          },
          legend: { type: "scroll", bottom: 0, textStyle: { color: fg } },
          ...(pie
            ? {}
            : {
                grid: {
                  top: 18,
                  left: 56,
                  right: model.series.some((s) => s.axis) ? 58 : 20,
                  bottom: 64,
                },
                xAxis: {
                  type: "category",
                  data: model.labels,
                  axisLine,
                  axisLabel: { color: CHART_CHROME.valueText[mode] },
                },
                yAxis: Array.from(
                  { length: Math.max(...model.series.map((s) => s.axis)) + 1 },
                  (_, i) => ({
                    type: "value",
                    axisLine,
                    splitLine: { lineStyle: { color: CHART_CHROME.gridLine[mode] } },
                    axisLabel: {
                      color: CHART_CHROME.valueText[mode],
                      formatter: (v: number) =>
                        formatValue(v, model.series.find((s) => s.axis === i)!.col),
                    },
                  }),
                ),
              }),
          series,
        },
        true,
      );
    };
    render();
    chart.on("click", (event) => {
      const s = model.series[event.seriesIndex ?? 0],
        p = s?.points[event.dataIndex];
      if (p) {
        const d = drillCell(model.result, p.row, s.col);
        if (d) drillRef.current?.(d);
      }
    });
    const resize = new ResizeObserver(() => chart.resize());
    resize.observe(el);
    const observer = new MutationObserver(render);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["style", "class", "data-theme"],
    });
    theme.addEventListener("change", render);
    return () => {
      theme.removeEventListener("change", render);
      observer.disconnect();
      resize.disconnect();
      chart.dispose();
    };
  }, [model]);
  return (
    <div
      ref={host}
      className="rv-chart"
      role="img"
      aria-label={`${chartTitles[model.type]}，${model.labels.length} 个类别，${model.series.length} 个系列：${model.series.map((s) => s.name).join("、")}`}
    />
  );
}
