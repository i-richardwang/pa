import type { CrystalBoxPayload } from "@pa/kernel/protocol";
import type { ResolvedPins } from "@pa/server/console-protocol";
import { ChevronDownIcon, LockIcon, RefreshCwIcon } from "lucide-react";
import type { ReactElement } from "react";
import { Popover, PopoverPopup, PopoverTrigger } from "#/ui/index";
import { resolvedPinsBadge } from "./studio_model";

const PIN_MODE_LABEL: Record<string, string> = {
  pinned: "锁定",
  latest: "最新",
  follow: "跟随",
  fixed: "固定",
  relative: "相对",
  trial: "试算",
};

/** How an opened saved view keeps up with its logic, data and clock. */
export function PinsLine({
  pins,
  card,
}: {
  pins: ResolvedPins;
  card: CrystalBoxPayload;
}): ReactElement {
  const badge = resolvedPinsBadge(pins, card);
  const metricCount = card.view_spec.metrics.length;
  const logicDetail =
    metricCount > 1 ? `${metricCount} 项指标` : `${card.title} v${pins.logic.unit_version}`;
  return (
    <Popover>
      <PopoverTrigger
        render={
          <button
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-trans-10 bg-surface-secondary px-2.5 py-0.5 text-2xs text-primary hover:bg-trans-5 pa-focus"
            type="button"
          />
        }
      >
        {badge.tone === "success" ? (
          <LockIcon aria-hidden="true" className="size-3 text-positive" />
        ) : (
          <RefreshCwIcon aria-hidden="true" className="size-3 text-secondary" />
        )}
        <span>{badge.label}</span>
        <ChevronDownIcon aria-hidden="true" className="size-3 text-tertiary" />
      </PopoverTrigger>
      <PopoverPopup align="start" className="w-72 p-3 text-2xs">
        <div className="flex flex-col gap-2">
          <div className="font-book text-primary text-xs">已存视图更新规则</div>
          <div className="flex items-center justify-between gap-2 text-secondary">
            <span>指标口径</span>
            <span className="truncate text-primary">
              {PIN_MODE_LABEL[pins.logic.mode]} · {logicDetail}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2 text-secondary">
            <span>数据版本</span>
            <span className="truncate font-mono text-primary">
              {PIN_MODE_LABEL[pins.vintage.mode]} · {pins.vintage.publication_version}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2 text-secondary">
            <span>观察时点</span>
            <span className="text-primary">{PIN_MODE_LABEL[pins.clock.mode]}</span>
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
