import {
  recordBlockReason,
  RECORD_MISMATCH,
  clockSummary,
  type CrystalBoxPayload,
  type GovernanceGate,
  type QueryComparison,
  resultFilters,
  formatGovernanceGate,
  periodText,
  PRODUCT_NAME,
} from "@pa/kernel/protocol";
import { useId, useState } from "react";
import type { CardHost } from "../card_host.ts";
import { CopyButton } from "./CopyButton.tsx";
import { DisclosureButton } from "./Disclosure.tsx";
import { Entry, Facts } from "./ReadingView.tsx";
import { Receipt } from "./Receipt.tsx";

/** What a maintainer needs to find the run again. */
const traceOf = ({ view_spec, publication_version, run_id }: CrystalBoxPayload) =>
  [`视图 ${view_spec.id}`, `数据版本 ${publication_version}`, `运行 ${run_id}`].join("\n");

export function gateText(
  payload: CrystalBoxPayload,
  gate: GovernanceGate,
  { compact, reference }: { compact?: boolean; reference?: QueryComparison } = {},
) {
  if (gate.kind !== "censored") return formatGovernanceGate(gate);
  const columns = reference ? reference.measure_pairs.map((p) => p.reference) : payload.columns;
  const subject =
    gate.subject ??
    columns
      .filter((c) => gate.columns.includes(c.key))
      .map((c) => c.title)
      .join("、");
  const scope = subject ? `${subject} · ` : "";
  const selection = gate.selection?.length ? "入选依据 · " : "";
  if (compact && gate.excluded.length > 2)
    return `${selection}${scope}${gate.excluded.length} 个时点已排除未满观察期样本`;
  const period =
    gate.excluded.length === 1 &&
    (reference || payload.comparison || payload.meta.clock_points.length > 1)
      ? `${periodText(gate.excluded[0]!.clock_label)} `
      : "";
  return `${selection}${gate.subject ? "" : scope}${period}${formatGovernanceGate(gate)}`;
}

export const RECORD_BLOCK_TEXT = {
  mismatch: RECORD_MISMATCH,
  stale: "数据已更新，请重新查询后查看明细。",
  permission: "当前权限仅支持汇总分析。",
  unsupported: "该指标不支持查看构成记录。",
  suppressed: "样本受隐私保护，无法查看明细。",
  empty: "当前没有可查看的记录。",
};

function recordNotes(payload: CrystalBoxPayload) {
  const measures = payload.columns.filter((column) => column.role === "measure");
  const grouped = new Map<keyof typeof RECORD_BLOCK_TEXT, string[]>();
  for (const column of measures) {
    const reason = recordBlockReason(payload, column.key);
    if (!reason) continue;
    const titles = grouped.get(reason) ?? [];
    titles.push(column.title);
    grouped.set(reason, titles);
  }
  return [...grouped].map(([reason, titles]) => (
    <p key={reason} className="text-secondary">
      {titles.length < measures.length && `${titles.join("、")} · `}
      {RECORD_BLOCK_TEXT[reason]}
    </p>
  ));
}

/** What one run met: when it looked, how far the data reached and what kept figures back. */
export function RunBasis({
  payload,
  copyText,
}: {
  payload: CrystalBoxPayload;
  copyText?: CardHost["copyText"];
}) {
  const { clock_points, watermarks, gates } = payload.run_facts;
  const description = payload.view_spec.description?.trim() || payload.description?.trim();
  const through = Map.groupBy(watermarks, (w) => w.through);
  return (
    <div data-run-basis className="space-y-2 text-xs leading-5">
      {description && (
        <section className="space-y-1 border-b border-trans-10 pb-2">
          <h4 className="font-medium text-secondary">视图说明</h4>
          <p className="whitespace-pre-wrap wrap-anywhere">{description}</p>
        </section>
      )}
      <Facts>
        <Entry term="观察时点">
          {clock_points.length > 0 && (
            <p>{clockSummary({ kind: "series", points: clock_points }, clock_points)}</p>
          )}
        </Entry>
        <Entry term="数据截至">
          {[...through].map(([point, sources]) => (
            <p key={point} className="tabular-nums">
              {periodText(point)}
              <span className="ml-2 text-secondary">
                {sources.map(({ source_title }) => source_title).join("、")}
              </span>
            </p>
          ))}
        </Entry>
        <Entry term="当前筛选">
          {resultFilters(payload).map(({ label, filter }) => (
            <p key={JSON.stringify(filter)}>{label}</p>
          ))}
        </Entry>
        <Entry term="数据保护">
          {gates.map((gate) => (
            <p key={JSON.stringify(gate)}>{gateText(payload, gate)}</p>
          ))}
        </Entry>
        <Entry term="对照样本">
          {payload.comparison?.reference_exclusions?.map((gate) => (
            <p key={JSON.stringify(gate)}>
              {gateText(payload, gate, { reference: payload.comparison })}
            </p>
          ))}
        </Entry>
      </Facts>
      {recordNotes(payload)}
      {copyText && (
        <div className="-ml-1.5">
          <CopyButton name="排查标识" text={() => traceOf(payload)} copyText={copyText} />
        </div>
      )}
    </div>
  );
}

/** The foot of a card: what its run went by, and what an action on it came to. */
export function CardFooter({
  payload,
  copyText,
  recordsElsewhere,
  receipt,
}: {
  payload: CrystalBoxPayload;
  copyText?: CardHost["copyText"];
  /** The result has records behind it that this surface does not open. */
  recordsElsewhere: false | "link" | "hint";
  /** Takes the place of the standing note while it is there. */
  receipt?: string | null;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <footer className="@container shrink-0">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <DisclosureButton open={open} panelId={id} onToggle={() => setOpen(!open)}>
          运行依据
        </DisclosureButton>
        <Receipt>{receipt}</Receipt>
        {recordsElsewhere && !receipt && (
          <span data-drill-hint="true" className="text-2xs text-secondary">
            {recordsElsewhere === "link"
              ? `点击数值，在 ${PRODUCT_NAME} 查看明细`
              : `实名明细需在 ${PRODUCT_NAME} 查看`}
          </span>
        )}
      </div>
      {open && (
        <div id={id} className="max-w-[72ch] pt-2.5">
          <RunBasis payload={payload} copyText={copyText} />
        </div>
      )}
    </footer>
  );
}
