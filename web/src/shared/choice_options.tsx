import { FileTextIcon, LayoutDashboardIcon, LockKeyholeIcon, UsersRoundIcon } from "lucide-react";
import type { BoardLayout } from "@pa/server/console-protocol";
import { ChoiceLine, type ChoiceOption } from "#/ui/index";
import { BOARD_LAYOUT_OPTIONS } from "./labels";

const LAYOUT_OPTIONS = BOARD_LAYOUT_OPTIONS.map((option) => ({
  ...option,
  icon:
    option.value === "grid" ? <LayoutDashboardIcon aria-hidden /> : <FileTextIcon aria-hidden />,
}));

export function BoardLayoutChoice({
  value,
  onChange,
}: {
  value: BoardLayout;
  onChange: (layout: BoardLayout) => void;
}) {
  return (
    <ChoiceLine
      label="类型"
      value={value}
      options={LAYOUT_OPTIONS}
      onChange={onChange}
      hint={LAYOUT_OPTIONS.find((option) => option.value === value)?.description}
    />
  );
}

export const VISIBILITY_OPTIONS = [
  { value: "private", label: "仅自己", icon: <LockKeyholeIcon aria-hidden /> },
  { value: "shared", label: "团队共享", icon: <UsersRoundIcon aria-hidden /> },
] as const;

/** How a saved card keeps up with its data, in the words every surface uses for it. */
export const UPDATE_OPTIONS = [
  { value: "live", label: "持续跟踪（随数据更新）", description: "每次打开都用最新数据" },
  {
    value: "snapshot",
    label: "保存当前结果（固定不变）",
    description: "数字停在现在，适合汇报留档",
  },
] as const satisfies readonly ChoiceOption<"live" | "snapshot">[];
