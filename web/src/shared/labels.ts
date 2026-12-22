import type { BoardPreset, Role, WorkspaceSource } from "@pa/server/console-protocol";

export const ROLE_LABELS: Record<Role, string> = {
  admin: "管理员",
  analyst: "分析师",
  viewer: "查看者",
};

export const PRESET_LABELS: Record<BoardPreset, string> = {
  dashboard: "经营看板",
  report: "定稿汇报",
};

export const PRIVACY_TIER_LABELS: Record<WorkspaceSource["privacy_tier"], string> = {
  governed_business: "标准",
  strict_anonymous: "强匿名",
};
