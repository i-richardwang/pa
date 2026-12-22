import type { BoardView } from "@pa/server/console-protocol";
import { type ReactElement, useState } from "react";
import { useCloneFreezeBoardMutation, useFreezeBoardMutation } from "#/queries";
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
  Input,
  RadioField,
  RadioGroup,
  toastManager,
  toastMutationFailure,
} from "#/ui/index";

/** Freezes a dashboard as a fully locked report: into a copy by default, or in place. */
export function FreezeBoardDialog({
  board,
  asOf,
  open,
  onOpenChange,
  onOpenBoard,
}: {
  board: BoardView;
  /** The latest data period, which names the copy. */
  asOf: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpenBoard: (id: string) => void;
}): ReactElement {
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>冻结为定稿汇报</DialogTitle>
          <DialogDescription>
            每张视图将锁定当前的口径版本、数据发布与观察时点，确保后续随时复现同一份汇报口径。
          </DialogDescription>
        </DialogHeader>
        {open ? (
          <FreezeForm
            asOf={asOf}
            board={board}
            onDone={() => onOpenChange(false)}
            onOpenBoard={onOpenBoard}
          />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}

function FreezeForm({
  board,
  asOf,
  onDone,
  onOpenBoard,
}: {
  board: BoardView;
  asOf: string | null;
  onDone: () => void;
  onOpenBoard: (id: string) => void;
}): ReactElement {
  const freeze = useFreezeBoardMutation();
  const clone = useCloneFreezeBoardMutation();
  const [mode, setMode] = useState<"clone" | "in_place">("clone");
  const [copyTitle, setCopyTitle] = useState<string>();
  const title = copyTitle ?? `${board.title.slice(0, 180)} · ${asOf ?? "最新"} 定稿`;
  const onError = (reason: unknown) => toastMutationFailure("冻结失败", reason);

  function submit(): void {
    if (mode === "in_place") {
      freeze.mutate(board.id, {
        onSuccess: () => {
          onDone();
          toastManager.add({ type: "success", title: "已冻结为定稿汇报" });
        },
        onError,
      });
      return;
    }
    clone.mutate(
      { id: board.id, title },
      {
        onSuccess: (copy) => {
          onDone();
          toastManager.add({
            type: "success",
            title: "已另存为定稿汇报副本，原经营看板保持不变",
          });
          onOpenBoard(copy.id);
        },
        onError,
      },
    );
  }

  return (
    <>
      <DialogPanel className="grid gap-3 text-xs">
        <RadioGroup<"clone" | "in_place"> onValueChange={setMode} value={mode}>
          <RadioField label="另存为定稿汇报副本（推荐）" value="clone" />
          {mode === "clone" ? (
            <Input
              aria-label="副本标题"
              maxLength={200}
              onChange={(event) => setCopyTitle(event.target.value)}
              value={title}
            />
          ) : null}
          <RadioField label="原地冻结当前看板 · 当前看板将停止自动更新" value="in_place" />
        </RadioGroup>
        <p className="text-secondary">按已保存的视图定稿，临时视口设置仅供预览。</p>
      </DialogPanel>
      <DialogFooter>
        <DialogClose render={<Button variant="tertiary" />}>取消</DialogClose>
        <Button
          disabled={mode === "clone" && !title.trim()}
          loading={freeze.isPending || clone.isPending}
          onClick={submit}
          variant="primary"
        >
          冻结
        </Button>
      </DialogFooter>
    </>
  );
}
