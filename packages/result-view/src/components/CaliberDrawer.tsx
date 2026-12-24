import { type CrystalBoxPayload, versionLabel } from "@pa/kernel/protocol";
import { useId, useState } from "react";
import type { CardHost } from "../card_host.ts";
import { DefinitionView } from "./DefinitionView.tsx";
import { DisclosureButton } from "./Disclosure.tsx";
import { Receipt } from "./Receipt.tsx";
import { MetricChanges } from "./RecipeDiffView.tsx";

/** What a card's figures mean: its definition, what this run met, and the recipe behind both. */
function Caliber({
  payload,
  copyText,
  diffTold,
}: {
  payload: CrystalBoxPayload;
  copyText?: CardHost["copyText"];
  /** The card above already offers how its figures depart from the official ones. */
  diffTold: boolean;
}) {
  const [diffOpen, setDiffOpen] = useState(false);
  const diffId = useId();
  const { reading, run_facts, title, hybrid_unit, diffs = [] } = payload;
  const own = diffs.find(({ unit_id }) => unit_id === hybrid_unit.id);
  return (
    <DefinitionView
      reading={reading}
      runFacts={run_facts}
      title={title}
      recipe={hybrid_unit}
      diff={own?.diff}
      calls={diffs}
      copyText={copyText}
      traceIdentity={[
        [
          "指标",
          `${payload.unit_id} ${versionLabel({ unit_id: payload.unit_id, version: payload.unit_version })}`,
        ],
        ["数据版本", payload.publication_version],
        ["运行", payload.run_id],
      ]}
    >
      {diffs.length > 0 && !diffTold && (
        <div className="space-y-2">
          <DisclosureButton
            open={diffOpen}
            panelId={diffId}
            onToggle={() => setDiffOpen(!diffOpen)}
          >
            与官方指标的差异
          </DisclosureButton>
          {diffOpen && (
            <div id={diffId}>
              <MetricChanges changes={diffs} reading={reading} />
            </div>
          )}
        </div>
      )}
    </DefinitionView>
  );
}

export function CaliberDrawer({
  payload,
  copyText,
  recordsElsewhere = false,
  receipt,
  expanded = false,
}: {
  payload: CrystalBoxPayload;
  copyText?: CardHost["copyText"];
  /** The result has records behind it that this surface does not open. */
  recordsElsewhere?: boolean;
  /** What an action on the card came to; it takes the place of the standing note. */
  receipt?: string | null;
  /** Shown whole, in a popup of its own. */
  expanded?: boolean;
}) {
  const [opened, setOpen] = useState(false);
  const id = useId();
  const open = expanded || opened;
  return (
    <section className={`@container ${expanded ? "p-1.5" : "shrink-0"}`}>
      {expanded ? (
        <h3 className="font-medium text-primary text-sm">口径说明</h3>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
          <DisclosureButton open={open} panelId={id} onToggle={() => setOpen(!open)}>
            口径说明
          </DisclosureButton>
          <Receipt>{receipt}</Receipt>
          {recordsElsewhere && !receipt && (
            <span data-drill-hint="true" className="text-2xs text-secondary">
              实名明细需在 PA Web 控制台查看
            </span>
          )}
        </div>
      )}
      {open && (
        <div id={id} className="max-w-[72ch] pt-2.5">
          <Caliber
            key={payload.run_id}
            payload={payload}
            copyText={copyText}
            diffTold={!expanded}
          />
        </div>
      )}
    </section>
  );
}
