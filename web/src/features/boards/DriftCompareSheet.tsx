import type { BoardTileView } from "@pa/server/console-protocol";
import { LoadingMark } from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { errorText } from "#/lib/errors";
import { tileDriftQueryOptions, useUpgradeTileMutation } from "#/queries";
import {
  Alert,
  AlertTitle,
  Button,
  Sheet,
  SheetDescription,
  SheetHeader,
  SheetPanel,
  SheetPopup,
  SheetTitle,
  toastManager,
} from "#/ui/index";
import { driftTargets } from "./board_model";
import { DriftInspector } from "./DriftInspector";

type ArtifactTile = Extract<BoardTileView, { kind: "artifact"; available: true }>;

/**
 * Pinned and latest runs of one tile side by side, as per-cell deltas. The board's owner may
 * upgrade the tile's logic pin, vintage pin or both; a view someone else shared is copied first.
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
  const shared = tile.artifact.owner === "shared";

  function runUpgrade(target: "logic" | "vintage" | "both"): void {
    upgrade.mutate(
      { board_id: boardId, tile_id: tile.id, target },
      {
        onSuccess: () => {
          toastManager.add({
            type: "success",
            title: `已升级视图《${tile.artifact.title}》`,
            ...(shared && { description: "已复制为你的副本后升级，原共享视图保持不变。" }),
          });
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

  const { logic: logicDrift, vintage: vintageDrift } = driftTargets(data.drift);

  return (
    <>
      <DriftInspector comparison={data.comparison} diff={data.diff} drift={data.drift} />

      {canUpgrade && (logicDrift || vintageDrift) ? (
        <div className="flex flex-wrap items-center justify-end gap-2">
          {shared ? (
            <p className="mr-auto text-secondary text-2xs">
              这是他人共享的视图，升级时会先复制为你的副本，原视图不受影响。
            </p>
          ) : null}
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
        <p className="text-secondary text-2xs">只有看板所有者可以升级锁定版本。</p>
      ) : null}
    </>
  );
}
