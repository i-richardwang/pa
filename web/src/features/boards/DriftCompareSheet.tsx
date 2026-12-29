import { useQuery } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { tileDriftQueryOptions, useUpgradeTileMutation } from "#/queries";
import { DriftInspector } from "#/shared/DriftInspector";
import { DriftUpgradeActions, type UpgradeTarget } from "#/shared/DriftUpgradeActions";
import { LoadFailure } from "#/shared/LoadFailure";
import {
  Hint,
  useOverlayTarget,
  Sheet,
  SheetDescription,
  SheetHeader,
  SheetPanel,
  SheetTitle,
  toastManager,
  toastMutationFailure,
  Spinner,
} from "#/ui/index";
import { UPGRADE_CONSEQUENCE, type ViewTile } from "./board_model";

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
  tile: ViewTile | null;
  canUpgrade: boolean;
  onClose: () => void;
}): ReactElement {
  const upgrade = useUpgradeTileMutation();
  const { shown: shownTile, onClosed } = useOverlayTarget(tile);
  return (
    <Sheet
      busy={upgrade.isPending}
      onClosed={onClosed}
      onOpenChange={(open) => !open && onClose()}
      open={tile != null}
      header={
        <SheetHeader>
          <SheetTitle>版本对比</SheetTitle>
          <SheetDescription>{shownTile?.artifact.title}</SheetDescription>
        </SheetHeader>
      }
    >
      {shownTile ? (
        <DriftBody
          upgrade={upgrade}
          boardId={boardId}
          canUpgrade={canUpgrade}
          onDone={onClose}
          tile={shownTile}
        />
      ) : null}
    </Sheet>
  );
}

function DriftBody({
  upgrade,
  boardId,
  tile,
  canUpgrade,
  onDone,
}: {
  boardId: string;
  tile: ViewTile;
  canUpgrade: boolean;
  upgrade: ReturnType<typeof useUpgradeTileMutation>;
  onDone: () => void;
}): ReactElement {
  const comparison = useQuery(tileDriftQueryOptions(boardId, tile.id));
  const { data, error } = comparison;
  // What can no longer be replayed has nothing to compare, and an upgrade is the way out of that.
  const drift = (!error && data?.drift) || tile.artifact.drift;

  function runUpgrade(target: UpgradeTarget): void {
    if (upgrade.isPending) return;
    upgrade.mutate(
      { board_id: boardId, tile_id: tile.id, target },
      {
        onSuccess: ({ copied }) => {
          toastManager.add({
            type: "success",
            title: `已升级「${tile.artifact.title}」`,
            ...(copied && { description: "已先复制一份再升级，原视图不变。" }),
          });
          onDone();
        },
        onError: (reason) => toastMutationFailure("升级失败", reason),
      },
    );
  }

  if (!data && !error)
    return (
      <SheetPanel>
        <div className="flex justify-center py-16">
          <Spinner aria-label="正在比较两个版本" size="lg" />
        </div>
      </SheetPanel>
    );

  return (
    <>
      <SheetPanel>
        {error ? (
          <LoadFailure error={error} retry={() => void comparison.refetch()} />
        ) : data ? (
          <DriftInspector
            comparison={data.comparison}
            drift={drift}
            reading={data.latest.reading}
          />
        ) : null}
      </SheetPanel>
      <footer className="shrink-0 border-trans-10 border-t-0.5 px-6 py-3 empty:hidden">
        {canUpgrade ? (
          <DriftUpgradeActions
            drift={drift}
            note={UPGRADE_CONSEQUENCE}
            onUpgrade={runUpgrade}
            pending={upgrade.isPending ? upgrade.variables.target : null}
          />
        ) : (
          <Hint>只有看板的创建者可以升级。</Hint>
        )}
      </footer>
    </>
  );
}
