import type { CrystalBoxPayload, RankingConflict } from "@pa/kernel/protocol";
import { useState } from "react";
import type { CardHost, ViewEditPatch } from "../../card_host.ts";
import { columnTitle, type DrillHistoryEntry } from "../../view_edit.ts";
import { CardPopup } from "../CardPopup.tsx";
import { chipButton, PopupFooter, quietButton } from "../control_kit.tsx";
import type { ControlProps } from "./control_props.ts";

interface PendingRanking extends RankingConflict {
  visitKey: unknown;
  patch: ViewEditPatch;
  nextDrillPath?: (next: CrystalBoxPayload) => readonly DrillHistoryEntry[];
}

const directions = { desc: "降序", asc: "升序" } as const;

/** Changing any ranking key, including one used only to break ties, can change which rows enter Top N. */
export function useRankingChoice({
  payload,
  host,
  visitKey,
}: ControlProps & { visitKey: unknown }) {
  const [pending, setPending] = useState<PendingRanking | null>(null);
  const { edit } = host;
  if (pending && (pending.visitKey !== visitKey || !edit)) setPending(null);
  if (!edit) return { host };

  const close = () => setPending(null);
  const request: NonNullable<CardHost["edit"]> = (patch, _choose, nextDrillPath) => {
    close();
    edit(
      patch,
      (conflict) => setPending({ ...conflict, visitKey, patch, nextDrillPath }),
      nextDrillPath,
    );
  };
  const editor = { ...host, edit: request };
  if (!pending || host.busy) return { host: editor };
  const { limit, removed, options } = pending;
  const names = removed.map((key) => columnTitle(key, host.dimensions, payload.columns));
  const apply = (resolution: ViewEditPatch) =>
    request({ ...pending.patch, ...resolution }, undefined, pending.nextDrillPath);
  return {
    host: editor,
    decision: (
      <div>
        <CardPopup
          className={chipButton}
          label="重新选择排名依据"
          trigger={`重新选择前 ${limit} 项的排序`}
          open
          onOpenChange={(open) => !open && close()}
        >
          <p className="px-1 pb-2 text-secondary text-xs">
            {names.length > 0 && `原排序依据「${names.join("、")}」已移除或更换。`}
            {options.length > 0 && `请选择新的排序，取前 ${limit} 项。`}
          </p>
          <div className="pa-fade-y max-h-52 overflow-y-auto">
            {options.map(({ key, title }) => (
              <div key={key} className="flex items-center gap-1 px-1 text-primary text-xs">
                <span className="min-w-0 flex-1 break-words">{title}</span>
                {(["desc", "asc"] as const).map((direction) => (
                  <button
                    type="button"
                    key={direction}
                    className={quietButton}
                    aria-label={`按${title}${directions[direction]}`}
                    onClick={() => apply({ sort: [{ column: key, direction }] })}
                  >
                    {directions[direction]}
                  </button>
                ))}
              </div>
            ))}
          </div>
          <PopupFooter>
            <button type="button" className={quietButton} onClick={close}>
              放弃修改
            </button>
            <button type="button" className={quietButton} onClick={() => apply({ limit: null })}>
              同时取消前 {limit} 项
            </button>
          </PopupFooter>
        </CardPopup>
      </div>
    ),
  };
}
