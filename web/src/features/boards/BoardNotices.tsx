import type { BoardView } from "@pa/server/console-protocol";
import { TriangleAlertIcon } from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { useBatchUpgradeBoardMutation } from "#/queries";
import {
  Button,
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  toastManager,
  toastMutationFailure,
} from "#/ui/index";
import { batchUpgradeToast, driftedParts, driftedTiles, UPGRADE_CONSEQUENCE } from "./board_model";

/** Something on the board waits for its owner: one sentence and the way to settle it. */
export function BoardNotice({
  action,
  children,
}: {
  action: ReactNode;
  children: ReactNode;
}): ReactElement {
  return (
    <div
      className="flex items-center gap-2 rounded-lg bg-yellow-base/8 py-1.5 pr-1.5 pl-3 text-primary text-xs"
      data-slot="board-notice"
      role="status"
    >
      <TriangleAlertIcon aria-hidden="true" className="size-3.5 shrink-0 text-yellow-strong" />
      <span className="min-w-0 flex-1">{children}</span>
      {action}
    </div>
  );
}

/** Moves every view that lags its metric or data to the latest, after showing which ones. */
export function UpgradeBoardDialog({
  board,
  open,
  onOpenChange,
}: {
  board: BoardView;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}): ReactElement {
  const upgrade = useBatchUpgradeBoardMutation();
  const drifted = driftedTiles(board.tiles);
  function confirm(): void {
    upgrade.mutate(board.id, {
      onSuccess: (result) => {
        onOpenChange(false);
        toastManager.add(batchUpgradeToast(result));
      },
      onError: (reason) => toastMutationFailure("升级失败", reason),
    });
  }
  return (
    <Dialog onOpenChange={upgrade.isPending ? undefined : onOpenChange} open={open}>
      <DialogPopup className="sm:max-w-md" closeProps={{ disabled: upgrade.isPending }}>
        <DialogHeader>
          <DialogTitle>升级到最新口径与数据</DialogTitle>
        </DialogHeader>
        <DialogPanel className="flex flex-col gap-4">
          <DialogDescription>{UPGRADE_CONSEQUENCE}</DialogDescription>
          <ul className="flex flex-col divide-y-[0.5px] divide-trans-10 text-sm">
            {drifted.map((tile) => (
              <li className="flex items-baseline gap-3 py-2.5 last:pb-0" key={tile.id}>
                <span className="min-w-0 flex-1 truncate" title={tile.artifact.title}>
                  {tile.artifact.title}
                </span>
                <span className="shrink-0 text-secondary text-xs">{driftedParts([tile])}</span>
              </li>
            ))}
          </ul>
        </DialogPanel>
        <DialogFooter>
          <DialogClose disabled={upgrade.isPending} render={<Button variant="tertiary" />}>
            取消
          </DialogClose>
          <Button loading={upgrade.isPending} onClick={confirm} variant="primary">
            全部升级
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
