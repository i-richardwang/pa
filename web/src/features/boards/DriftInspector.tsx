import type { DiffSummary, QueryComparison, QueryComparisonDelta } from "@pa/kernel/protocol";
import type { ArtifactDrift } from "@pa/server/console-protocol";
import { formatMeasureDelta, formatMeasureValue } from "@pa/result-view";
import type { ReactElement } from "react";
import {
  Badge,
  EmptyPanel,
  SheetSection,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "#/ui/index";
import { describeDrift, driftEmptyMessage } from "./board_model";

function deltaKey(entry: QueryComparisonDelta, overall: boolean): string {
  return JSON.stringify([overall, entry.key_values, entry.measure_key, entry.clock_label]);
}

/**
 * How a saved view lags the latest logic and data: the state of each pin, the structural change
 * between the two logic versions, and every comparable cell's value under both.
 */
export function DriftInspector({
  drift,
  comparison,
  diff,
}: {
  drift: ArtifactDrift;
  comparison: QueryComparison;
  diff?: DiffSummary;
}): ReactElement {
  const lines = describeDrift(drift);
  const { deltas, overall_delta = [], suppressed_delta_count } = comparison;
  const emptyMessage = driftEmptyMessage(comparison);
  const rows = [...overall_delta, ...deltas];
  const allIdentical = emptyMessage === null && rows.every((entry) => entry.diff === 0);

  return (
    <>
      <SheetSection title="锁定状态">
        <ul className="flex flex-col gap-1.5 text-xs">
          {lines.map((line) => (
            <li className="flex items-center gap-2" key={line.label}>
              <Badge variant={line.drifted ? "warning" : "neutral"}>{line.label}</Badge>
              <span className="text-primary">{line.detail}</span>
            </li>
          ))}
        </ul>
        {diff?.changed ? (
          <p className="text-secondary text-2xs leading-5">结构变化：{diff.summary}</p>
        ) : null}
      </SheetSection>

      <SheetSection title={`取值变化（最新 − 锁定）`}>
        {emptyMessage !== null ? (
          <EmptyPanel text={emptyMessage} />
        ) : (
          <>
            {allIdentical ? (
              <p className="text-secondary text-2xs">所有可比单元格取值完全一致。</p>
            ) : null}
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>维度</TableHead>
                  <TableHead>指标</TableHead>
                  <TableHead className="text-right">锁定</TableHead>
                  <TableHead className="text-right">最新</TableHead>
                  <TableHead className="text-right">变化</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((entry, index) => {
                  const delta = formatMeasureDelta(entry);
                  return (
                    <TableRow key={deltaKey(entry, index < overall_delta.length)}>
                      <TableCell className="max-w-48 truncate text-secondary">
                        {index < overall_delta.length
                          ? "整体"
                          : Object.values(entry.key_values)
                              .map((value) => (value === null ? "未分类" : String(value)))
                              .join(" · ") || "—"}
                      </TableCell>
                      <TableCell>{entry.measure_title}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        {entry.reference_clock_label && (
                          <span className="block text-secondary">
                            {entry.reference_clock_label}
                          </span>
                        )}
                        {formatMeasureValue(entry.reference_value, entry)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {entry.clock_label && (
                          <span className="block text-secondary">{entry.clock_label}</span>
                        )}
                        {formatMeasureValue(entry.current_value, entry)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        <span
                          className={
                            entry.diff > 0
                              ? "text-chart-positive"
                              : entry.diff < 0
                                ? "text-chart-negative"
                                : ""
                          }
                        >
                          {delta.diff}
                          {delta.change && (
                            <span className="ml-1 text-2xs">（{delta.change}）</span>
                          )}
                        </span>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </>
        )}
        {suppressed_delta_count > 0 ? (
          <p className="text-secondary text-2xs">
            {suppressed_delta_count} 个单元格受隐私保护阈值隐藏，未参与对比。
          </p>
        ) : null}
      </SheetSection>
    </>
  );
}
