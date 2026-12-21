import type { QueryComparisonDelta, BoardTileView } from "@pa/kernel/protocol";
import { formatMeasureDelta, formatMeasureValue, LoadingMark } from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { errorText } from "#/lib/errors";
import { tileDriftQueryOptions, useUpgradeTileMutation } from "#/queries";
import {
  Alert,
  AlertTitle,
  Badge,
  Button,
  EmptyPanel,
  Sheet,
  SheetDescription,
  SheetHeader,
  SheetPanel,
  SheetPopup,
  SheetSection,
  SheetTitle,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  toastManager,
} from "#/ui/index";
import { describeDrift, driftEmptyMessage } from "./board_model";

type ArtifactTile = Extract<BoardTileView, { kind: "artifact"; available: true }>;

function deltaKey(entry: QueryComparisonDelta, overall: boolean): string {
  return JSON.stringify([overall, entry.key_values, entry.measure_key, entry.clock_label]);
}

/**
 * Pinned and latest runs of one tile side by side, as per-cell deltas. The owner may upgrade the
 * tile's logic pin, vintage pin or both; nobody else can move a pin.
 */
export function DriftCompareSheet({
  boardId,
  tile,
  canUpgrade,
  onClose,
}: {
  boardId: string;
  tile: ArtifactTile | null;
  canUpgrade: boolean;
  onClose: () => void;
}): ReactElement {
  return (
    <Sheet onOpenChange={(open) => !open && onClose()} open={tile != null}>
      <SheetPopup className="sm:max-w-3xl" side="right">
        <SheetHeader>
          <SheetTitle>版本对比</SheetTitle>
          <SheetDescription>{tile?.artifact.title}</SheetDescription>
        </SheetHeader>
        <SheetPanel className="flex flex-col gap-5">
          {tile ? (
            <DriftBody boardId={boardId} canUpgrade={canUpgrade} onDone={onClose} tile={tile} />
          ) : null}
        </SheetPanel>
      </SheetPopup>
    </Sheet>
  );
}

function DriftBody({
  boardId,
  tile,
  canUpgrade,
  onDone,
}: {
  boardId: string;
  tile: ArtifactTile;
  canUpgrade: boolean;
  onDone: () => void;
}): ReactElement {
  const comparison = useQuery(tileDriftQueryOptions(boardId, tile.id));
  const upgrade = useUpgradeTileMutation();
  const error = errorText(comparison.error);
  const data = comparison.data;

  function runUpgrade(target: "logic" | "vintage" | "both"): void {
    upgrade.mutate(
      { board_id: boardId, tile_id: tile.id, target },
      {
        onSuccess: () => {
          toastManager.add({ type: "success", title: `已升级视图《${tile.artifact.title}》` });
          onDone();
        },
        onError: (reason) =>
          toastManager.add({ type: "error", title: errorText(reason) ?? "升级失败" }),
      },
    );
  }

  if (error) {
    return (
      <Alert variant="error">
        <AlertTitle>{error}</AlertTitle>
      </Alert>
    );
  }
  if (!data) return <LoadingMark className="py-16" />;

  const lines = describeDrift(data.drift);
  const logicDrift = lines.some((line) => line.label !== "数据" && line.drifted);
  const vintageDrift = lines.some((line) => line.label === "数据" && line.drifted);
  const { deltas, overall_delta = [], suppressed_delta_count } = data.comparison;
  const emptyMessage = driftEmptyMessage(data.comparison);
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
        {data.diff?.changed ? (
          <p className="text-secondary text-2xs leading-5">结构变化：{data.diff.summary}</p>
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
            {suppressed_delta_count} 个单元格因匿名保护未参与对比。
          </p>
        ) : null}
      </SheetSection>

      {canUpgrade && (logicDrift || vintageDrift) ? (
        <div className="flex flex-wrap justify-end gap-2">
          {logicDrift ? (
            <Button
              disabled={upgrade.isPending}
              onClick={() => runUpgrade("logic")}
              variant="secondary"
            >
              升级逻辑
            </Button>
          ) : null}
          {vintageDrift ? (
            <Button
              disabled={upgrade.isPending}
              onClick={() => runUpgrade("vintage")}
              variant="secondary"
            >
              升级数据
            </Button>
          ) : null}
          {logicDrift && vintageDrift ? (
            <Button
              loading={upgrade.isPending}
              onClick={() => runUpgrade("both")}
              variant="primary"
            >
              全部升级
            </Button>
          ) : null}
        </div>
      ) : !canUpgrade ? (
        <p className="text-secondary text-2xs">只有视图所有者可以升级锁定版本。</p>
      ) : null}
    </>
  );
}
