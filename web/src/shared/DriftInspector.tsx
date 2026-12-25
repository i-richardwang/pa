import {
  comparisonGaps,
  type Definition,
  dotted,
  formatMeasureDelta,
  measureTitle,
  formatMeasureValue,
  type QueryComparison,
  type QueryComparisonDelta,
} from "@pa/kernel/protocol";
import type { ArtifactDrift } from "@pa/server/console-protocol";
import { MetricChanges, SIGN_TONE } from "@pa/result-view";
import { type ReactElement, useState } from "react";
import { describeDrift, driftEmptyMessage } from "./drift";
import {
  Button,
  MetaList,
  SheetSection,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "#/ui/index";

type DeltaRow = { key: string; group: string; entry: QueryComparisonDelta };

function deltaRows({ overall_delta = [], deltas }: QueryComparison): DeltaRow[] {
  const row = (entry: QueryComparisonDelta, overall: boolean): DeltaRow => {
    const values = Object.values(entry.key_values).map((value) =>
      value === null ? "未分类" : String(value),
    );
    // A month both sides share tells the row apart; two different ones stand by their own values.
    const shared = entry.clock_label === entry.reference_clock_label ? entry.clock_label : null;
    return {
      key: JSON.stringify([overall, entry.key_values, entry.measure_key, entry.clock_label]),
      group: dotted([shared, ...(overall || !values.length ? ["整体"] : values)].filter(Boolean)),
      entry,
    };
  };
  return [...overall_delta.map((d) => row(d, true)), ...deltas.map((d) => row(d, false))];
}

/** Whether the two sides stand at different months, as after new data arrived. */
const movedClock = (entry: QueryComparisonDelta) =>
  entry.clock_label !== entry.reference_clock_label;

/** The pair of months every row shares, said once beside the title instead of in each row. */
function sharedMonths(rows: readonly DeltaRow[]): string | null {
  const first = rows[0]?.entry;
  if (!first?.reference_clock_label || !first.clock_label || !movedClock(first)) return null;
  const same = rows.every(
    ({ entry }) =>
      entry.reference_clock_label === first.reference_clock_label &&
      entry.clock_label === first.clock_label,
  );
  return same ? `${first.reference_clock_label} → ${first.clock_label}` : null;
}

function DeltaTable({
  rows,
  dated,
}: {
  rows: readonly DeltaRow[];
  /** Whether each row states its own months. */
  dated: boolean;
}): ReactElement {
  const named = new Set(rows.map(({ entry }) => entry.measure_key)).size > 1;
  const sole = !named && rows[0]?.entry;
  const titleOf = (entry: QueryComparisonDelta) =>
    measureTitle({ ...entry, title: entry.measure_title });
  return (
    <Table>
      {sole && titleOf(sole) !== sole.measure_title && (
        <caption className="caption-top pb-1 text-left text-secondary">{titleOf(sole)}</caption>
      )}
      <TableHeader>
        <TableRow>
          <TableHead className="w-full pl-0">分组</TableHead>
          <TableHead className="text-right">当前</TableHead>
          <TableHead className="text-right">最新</TableHead>
          <TableHead className="pr-0 text-right">变化</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody className="text-xs">
        {rows.map(({ key, group, entry }) => {
          const delta = formatMeasureDelta(entry);
          const side = (value: number, clock: string | undefined) => (
            <TableCell className="py-2 text-right tabular-nums">
              {formatMeasureValue(value, entry)}
              {dated && clock && movedClock(entry) ? (
                <span className="block text-2xs text-secondary">{clock}</span>
              ) : null}
            </TableCell>
          );
          return (
            <TableRow key={key}>
              <TableCell className="wrap-anywhere w-full min-w-24 whitespace-normal break-keep py-2 pl-0">
                {group}
                {named ? (
                  <span className="block text-2xs text-secondary">{titleOf(entry)}</span>
                ) : null}
              </TableCell>
              {side(entry.reference_value, entry.reference_clock_label)}
              {side(entry.current_value, entry.clock_label)}
              <TableCell className={`py-2 pr-0 text-right tabular-nums ${SIGN_TONE[delta.sign]}`}>
                {delta.diff}
                {delta.change ? (
                  <span className="text-2xs max-sm:block sm:ml-1.5">{delta.change}</span>
                ) : null}
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

/**
 * How a saved view lags the latest logic and data: which of them moved on, what changed in the
 * definition of each metric, and every comparable value that differs.
 */
export function DriftInspector({
  drift,
  comparison,
  reading,
}: {
  drift: ArtifactDrift;
  comparison: QueryComparison;
  /** What the latest run computed, which names the metrics it calls. */
  reading?: Definition;
}): ReactElement {
  const [showSame, setShowSame] = useState(false);
  const lines = describeDrift(drift);
  const drifted = lines.filter((line) => line.drifted);
  const emptyMessage = driftEmptyMessage(comparison);
  const rows = deltaRows(comparison);
  const changed = rows.filter(({ entry }) => entry.diff !== 0);
  const same = rows.length - changed.length;
  const shown = showSame ? rows : changed;
  const months = sharedMonths(shown);
  const { suppressed_delta_count: hidden, diffs } = comparison;
  const gaps = comparisonGaps(comparison, "最新版本", "锁定版本");

  return (
    <div>
      <SheetSection>
        <MetaList
          items={(drifted.length ? drifted : lines).map((line) => ({
            label: line.label,
            value: <span title={line.versions}>{line.detail}</span>,
          }))}
        />
      </SheetSection>
      {diffs?.length ? (
        <SheetSection title="口径变化">
          <MetricChanges changes={diffs} defaultExpanded reading={reading} />
        </SheetSection>
      ) : null}
      <SheetSection
        action={months ? <span className="text-secondary text-xs">{months}</span> : null}
        title="数值变化"
      >
        {emptyMessage !== null ? (
          <p className="text-secondary text-xs">{emptyMessage}</p>
        ) : (
          <>
            {changed.length === 0 ? (
              <p className="text-secondary text-xs">数值没有变化</p>
            ) : (
              <DeltaTable dated={!months} rows={shown} />
            )}
            {changed.length > 0 && same > 0 ? (
              <Button
                aria-expanded={showSame}
                className="-ml-3 self-start md:-ml-2.5"
                onClick={() => setShowSame(!showSame)}
                size="xs"
                variant="tertiary-subtle"
              >
                {showSame ? "只看有变化的" : `显示没有变化的 ${same} 行`}
              </Button>
            ) : null}
          </>
        )}
        {gaps && emptyMessage === null ? <p className="text-secondary text-xs">{gaps}</p> : null}
        {hidden > 0 && emptyMessage === null ? (
          <p className="text-secondary text-xs">另有 {hidden} 个数值因人数过少隐藏。</p>
        ) : null}
      </SheetSection>
    </div>
  );
}
