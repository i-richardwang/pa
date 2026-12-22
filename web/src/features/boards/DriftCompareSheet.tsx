import type { BoardTileView } from "@pa/server/console-protocol";
import { LoadingMark } from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { errorText } from "#/lib/errors";
import { tileDriftQueryOptions, useUpgradeTileMutation } from "#/queries";
import { DriftInspector } from "#/shared/DriftInspector";
import { DriftUpgradeActions, type UpgradeTarget } from "#/shared/DriftUpgradeActions";
import {
  Alert,
  AlertTitle,
  Sheet,
  SheetDescription,
  SheetHeader,
  SheetPanel,
  SheetPopup,
  SheetTitle,
  toastManager,
  toastMutationFailure,
} from "#/ui/index";
import { COPY_ON_UPGRADE } from "./board_model";

type ArtifactTile = Extract<BoardTileView, { kind: "artifact"; available: true }>;

/**
 * Pinned and latest runs of one tile side by side, as per-cell deltas. The board's owner may
 * upgrade the tile's logic pin, vintage pin or both; a view others rely on is copied first.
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

  function runUpgrade(target: UpgradeTarget): void {
    upgrade.mutate(
      { board_id: boardId, tile_id: tile.id, target },
      {
        onSuccess: ({ copied }) => {
          toastManager.add({
            type: "success",
            title: `已升级视图《${tile.artifact.title}》`,
            ...(copied && { description: "已复制为独立副本后升级，原视图不受影响。" }),
          });
          onDone();
        },
        onError: (reason) => toastMutationFailure("升级失败", reason),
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

  return (
    <>
      <DriftInspector comparison={data.comparison} diff={data.diff} drift={data.drift} />
      {canUpgrade ? (
        <DriftUpgradeActions
          drift={data.drift}
          note={COPY_ON_UPGRADE}
          onUpgrade={runUpgrade}
          pending={upgrade.isPending ? upgrade.variables.target : null}
        />
      ) : (
        <p className="text-secondary text-2xs">只有看板所有者可以升级锁定版本。</p>
      )}
    </>
  );
}
