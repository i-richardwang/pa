import type { ArtifactDrift } from "@pa/server/console-protocol";
import type { ReactElement } from "react";
import { Button } from "#/ui/index";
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
  note: string;
  /** The upgrade in flight. */
  pending: UpgradeTarget | null;
  onUpgrade: (target: UpgradeTarget) => void;
}): ReactElement | null {
  const { logic, vintage } = driftTargets(drift);
  if (!logic && !vintage) return null;
  const action = (target: UpgradeTarget, label: string) => (
    <Button
      disabled={pending !== null}
      loading={pending === target}
      onClick={() => onUpgrade(target)}
      variant={target === "both" ? "primary" : "secondary"}
    >
      {label}
    </Button>
  );
  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      <p className="mr-auto text-2xs text-secondary">{note}</p>
      {logic ? action("logic", "升级逻辑") : null}
      {vintage ? action("vintage", "升级数据") : null}
      {logic && vintage ? action("both", "全部升级") : null}
    </div>
  );
}
