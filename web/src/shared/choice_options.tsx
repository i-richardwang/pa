import {
  FileChartColumnIcon,
  LayoutDashboardIcon,
  LockKeyholeIcon,
  UsersRoundIcon,
} from "lucide-react";
import type { ChoiceOption } from "#/ui/index";
import { PRESET_LABELS } from "./labels";

export const BOARD_PRESET_OPTIONS = [
  { value: "dashboard", label: PRESET_LABELS.dashboard, icon: <LayoutDashboardIcon aria-hidden /> },
  { value: "report", label: PRESET_LABELS.report, icon: <FileChartColumnIcon aria-hidden /> },
] as const;

export const VISIBILITY_OPTIONS = [
  { value: "private", label: "仅自己", icon: <LockKeyholeIcon aria-hidden /> },
  { value: "shared", label: "团队共享", icon: <UsersRoundIcon aria-hidden /> },
] as const;

/** How a saved card keeps up with its data, in the words every surface uses for it. */
export const UPDATE_OPTIONS = [
  { value: "live", label: "随数据更新", description: "每次打开都用最新数据" },
  { value: "snapshot", label: "固定不变", description: "数字停在现在，适合汇报留档" },
] as const satisfies readonly ChoiceOption<"live" | "snapshot">[];
