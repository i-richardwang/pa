import type { ReactNode } from "react";
import { PLOT_FRAME, PLOT_PADDING, PLOT_RADIUS } from "../chart_config.ts";
import { VIEW_SCENES, type ViewScene } from "../scene.ts";

export type PlotInset = { left: number; right: number; top: number; bottom: number };

/** plot：坐标图绘图区细框；rank：排名面板；table：表格与热力矩阵面板。 */
export type PlotFrame = "plot" | "rank" | "table";

// edge 为边框与圆角，inset 为带框时的面板留白；grow 决定铺满场景下面板是否占满剩余高度。
const FRAMES: Record<PlotFrame, { edge: string; inset: string; grow: boolean }> = {
  plot: { edge: "border-0.5 border-trans-15", inset: "", grow: true },
  rank: { edge: "rounded-lg border border-trans-10", inset: "p-5", grow: false },
  table: { edge: "rounded-xl border border-trans-10", inset: "my-3 p-4 md:p-5", grow: true },
};

export function PlotSlab({
  scene,
  frame,
  rect,
  children,
}: {
  scene: ViewScene;
  frame: PlotFrame;
  rect?: PlotInset;
  children?: ReactNode;
}) {
  const framed = PLOT_FRAME[scene];
  const pad = PLOT_PADDING[scene];
  const { edge, inset, grow } = FRAMES[frame];
  // 绘图区圆角须与 ECharts 网格对齐的常量一致，其余面板用圆角类名。
  const radius = framed && frame === "plot" ? PLOT_RADIUS : undefined;
  if (rect) {
    return (
      <div
        aria-hidden={children ? undefined : "true"}
        className={`absolute overflow-hidden ${framed ? edge : ""}`}
        data-slot="plot-surface"
        style={{
          insetInlineStart: rect.left,
          insetInlineEnd: rect.right,
          top: rect.top,
          bottom: rect.bottom,
          borderRadius: radius,
        }}
      >
        {children}
      </div>
    );
  }
  const fill = VIEW_SCENES[scene].fill ? `flex min-h-0 flex-col ${grow ? "flex-1" : ""}` : "";
  return (
    <div
      className={`overflow-hidden ${framed ? `${edge} ${inset}` : ""} ${fill}`}
      data-slot="plot-surface"
      style={{ borderRadius: radius, marginInlineStart: pad.left, marginInlineEnd: pad.right }}
    >
      {children}
    </div>
  );
}
