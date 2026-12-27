import type { CrystalBoxPayload } from "@pa/kernel/protocol";
import type { ResolvedPins } from "@pa/server/console-protocol";
import { CalendarClockIcon } from "lucide-react";
import type { ReactElement } from "react";
import { Button, MetaList, Popover, PopoverPopup, PopoverTrigger } from "#/ui/index";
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
    <Popover>
      <PopoverTrigger
        render={
          <Button
            aria-label={label}
            className="shrink-0 text-secondary @max-lg/page:w-8 @max-lg/page:px-0"
            size="xs"
            title={`更新方式 · ${label}`}
            variant="tertiary"
          />
        }
      >
        <span className="@max-lg/page:hidden">{label}</span>
        <CalendarClockIcon aria-hidden="true" className="hidden @max-lg/page:inline" />
      </PopoverTrigger>
      <PopoverPopup align="start" aria-label="更新方式" className="p-4" width="medium">
        <MetaList
          items={[
            {
              label: "口径",
              value: (
                <span title={`v${logic.unit_version}`}>{PIN_MODE_LABEL.logic[logic.mode]}</span>
              ),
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
      </PopoverPopup>
    </Popover>
  );
}
