import type { CrystalBoxPayload } from "@pa/kernel/protocol";
import type { ResolvedPins } from "@pa/server/console-protocol";
import { CalendarClockIcon } from "lucide-react";
import type { ReactElement } from "react";
import { Magpie, MetaList } from "#/ui/index";
import { resolvedPinsBadge } from "./studio_model";

const FIXED = "固定不变";
const FOLLOWS = "随数据更新";
/** What each pin does with its part of the card, in the words of the save dialog. */
const PIN_MODE_LABEL = {
  logic: { pinned: FIXED, follow: "跟随官方口径" },
  vintage: { pinned: FIXED, latest: FOLLOWS },
  clock: { fixed: FIXED, relative: FOLLOWS, trial: "临时改过" },
} as const;

/** How an opened saved view keeps up with its logic, data and clock. */
export function PinsLine({
  pins,
  card,
}: {
  pins: ResolvedPins;
  card: CrystalBoxPayload;
}): ReactElement {
  const { label } = resolvedPinsBadge(pins, card);
  const { logic, vintage, clock } = pins;
  return (
    <Magpie.Popover
      align="start"
      aria-label="更新方式"
      trigger={
        <Magpie.Button
          icon={<CalendarClockIcon />}
          aria-label={label}
          className="max-w-full text-secondary"
          size="sm"
          title={`更新方式 · ${label}`}
          variant="ghost"
        >
          <span className="truncate">{label}</span>
        </Magpie.Button>
      }
    >
      <MetaList
        items={[
          {
            label: "口径",
            value: <span title={`v${logic.unit_version}`}>{PIN_MODE_LABEL.logic[logic.mode]}</span>,
          },
          {
            label: "数据",
            value: (
              <span title={vintage.publication_version}>
                {PIN_MODE_LABEL.vintage[vintage.mode]}
              </span>
            ),
          },
          { label: "月份", value: PIN_MODE_LABEL.clock[clock.mode] },
        ]}
      />
    </Magpie.Popover>
  );
}
