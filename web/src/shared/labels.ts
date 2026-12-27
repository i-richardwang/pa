import type { BoardLayout, Role, WorkspaceSource } from "@pa/server/console-protocol";

export const ROLE_LABELS: Record<Role, string> = {
  admin: "管理员",
  user: "普通用户",
};

export const BOARD_LAYOUT_LABELS: Record<BoardLayout, string> = {
  grid: "经营看板",
  document: "分析报告",
};

export const BOARD_LAYOUT_OPTIONS = [
  {
    value: "grid",
    label: BOARD_LAYOUT_LABELS.grid,
    description: "并排对照多张视图，跟踪关键指标。",
  },
  {
    value: "document",
    label: BOARD_LAYOUT_LABELS.document,
    description: "在正文中穿插图表，说明分析结论。",
  },
] as const;

export const PRIVACY_TIER_LABELS: Record<WorkspaceSource["privacy_tier"], string> = {
  governed_business: "标准",
  strict_anonymous: "强匿名",
};
