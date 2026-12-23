import type { ArtifactDrift } from "@pa/server/console-protocol";
import type { ReactElement } from "react";
import { Button, Hint } from "#/ui/index";
import { driftTargets } from "./drift";

export type UpgradeTarget = "logic" | "vintage" | "both";

/** Moves a drifted view to the latest logic, the latest data, or both; absent when neither lags. */
export function DriftUpgradeActions({
  drift,
  note,
  pending,
  onUpgrade,
}: {
  drift: ArtifactDrift;
  /** What else the upgrade touches. */
  note: string;
  /** The upgrade in flight. */
  pending: UpgradeTarget | null;
  onUpgrade: (target: UpgradeTarget) => void;
}): ReactElement | null {
  const { logic, vintage } = driftTargets(drift);
  if (!logic && !vintage) return null;
  const both = logic && vintage;
  const action = (target: UpgradeTarget, label: string, main: boolean) => (
    <Button
      disabled={pending !== null}
      loading={pending === target}
      onClick={() => onUpgrade(target)}
      variant={main ? "primary" : "tertiary"}
    >
      {label}
    </Button>
  );
  return (
    <div className="flex flex-wrap items-center justify-end gap-x-4 gap-y-2">
      <Hint className="mr-auto text-pretty">{note}</Hint>
      <div className="flex items-center gap-1.5">
        {logic ? action("logic", both ? "只升级口径" : "升级口径", !both) : null}
        {vintage ? action("vintage", both ? "只升级数据" : "升级数据", !both) : null}
        {both ? action("both", "全部升级", true) : null}
      </div>
    </div>
  );
}
