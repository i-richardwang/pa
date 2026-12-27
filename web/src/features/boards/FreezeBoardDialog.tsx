import { periodText } from "@pa/kernel/protocol";
import type { BoardView } from "@pa/server/console-protocol";
import { type FormEvent, type ReactElement, useState } from "react";
import { useCloneFreezeBoardMutation, useFreezeBoardMutation } from "#/queries";
import {
  ChoiceCards,
  DialogClose,
  Input,
  Magpie,
  toastManager,
  toastMutationFailure,
} from "#/ui/index";

/** Locks all views without changing the layout: into a copy by default, or in place. */
export function FreezeBoardDialog({
  board,
  asOf,
  filtered,
  open,
  onOpenChange,
  onOpenBoard,
}: {
  board: BoardView;
  /** The latest data period, which names the copy. */
  asOf: string | null;
  /** Whether the page lays conditions over the views, which a frozen board does not keep. */
  filtered: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpenBoard: (id: string) => void;
}): ReactElement {
  const freeze = useFreezeBoardMutation();
  const clone = useCloneFreezeBoardMutation();
  const pending = freeze.isPending || clone.isPending;
  const onError = (reason: unknown) => toastMutationFailure("定稿失败", reason);

  function submit(copyTitle: string | null): void {
    if (pending) return;
    if (copyTitle === null) {
      freeze.mutate(board.id, {
        onSuccess: () => {
          onOpenChange(false);
          toastManager.add({ type: "success", title: "已定稿" });
        },
        onError,
      });
      return;
    }
    clone.mutate(
      { id: board.id, title: copyTitle },
      {
        onSuccess: (copy) => {
          onOpenChange(false);
          toastManager.add({
            type: "success",
            title: "已另存为定稿，原页不变",
          });
          onOpenBoard(copy.id);
        },
        onError,
      },
    );
  }

  return (
    <Magpie.Dialog
      title="定稿"
      description={
        <>
          定稿会保留排版，固定每张视图的口径、数据和时点。
          {filtered ? "页面上的临时筛选不会带入。" : null}
          {board.visibility === "shared" ? "定稿仍向团队共享。" : "定稿仍然仅自己可见。"}
        </>
      }
      busy={pending}
      onOpenChange={onOpenChange}
      open={open}
    >
      <FreezeForm asOf={asOf} board={board} pending={pending} onSubmit={submit} />
    </Magpie.Dialog>
  );
}

function FreezeForm({
  board,
  asOf,
  onSubmit,
  pending,
}: {
  board: BoardView;
  asOf: string | null;
  pending: boolean;
  /** A title for a copy or null to freeze in place. */
  onSubmit: (copyTitle: string | null) => void;
}): ReactElement {
  const [mode, setMode] = useState<"clone" | "in_place">("clone");
  const [copyTitle, setCopyTitle] = useState<string>();
  const title =
    copyTitle ?? `${board.title.slice(0, 180)} · ${asOf ? periodText(asOf) : "最新"}定稿`;
  function submit(event: FormEvent): void {
    event.preventDefault();
    onSubmit(mode === "clone" ? title.trim() : null);
  }

  return (
    <Magpie.DialogForm onSubmit={submit}>
      <Magpie.DialogBody>
        <div className="grid gap-4">
          <ChoiceCards<"clone" | "in_place">
            label="定稿方式"
            disabled={pending}
            options={[
              { value: "clone", label: "另存为副本", description: "原页保持不变" },
              {
                value: "in_place",
                label: "直接在原页定稿",
                description: "只能添加固定视图，不能恢复自动更新",
              },
            ]}
            onChange={setMode}
            value={mode}
          />
          {mode === "clone" ? (
            <Magpie.Field
              key="copy"
              validationMode="onSubmit"
              label="副本名称"
              validate={(value) => (String(value).trim() ? null : "请填写副本名称")}
            >
              <Input
                maxLength={200}
                onChange={(event) => setCopyTitle(event.target.value)}
                readOnly={pending}
                value={title}
              />
            </Magpie.Field>
          ) : (
            <Magpie.Field key="current" label="当前页面">
              <Input readOnly value={board.title} />
            </Magpie.Field>
          )}
        </div>
      </Magpie.DialogBody>
      <Magpie.DialogFooter>
        <DialogClose disabled={pending} render={<Magpie.Button variant="ghost" />}>
          取消
        </DialogClose>
        <Magpie.Button
          loading={pending}
          type="submit"
          variant={mode === "clone" ? "primary" : "danger"}
        >
          {mode === "clone" ? "另存为定稿" : "确认定稿"}
        </Magpie.Button>
      </Magpie.DialogFooter>
    </Magpie.DialogForm>
  );
}
