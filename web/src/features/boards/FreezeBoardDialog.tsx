import { periodText } from "@pa/kernel/protocol";
import type { BoardView } from "@pa/server/console-protocol";
import { type FormEvent, type ReactElement, useState } from "react";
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
  Field,
  FieldError,
  FieldLabel,
  Form,
  Hint,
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
  const onError = (reason: unknown) => toastMutationFailure("冻结失败", reason);

  function submit(copyTitle: string | null): void {
    if (pending) return;
    if (copyTitle === null) {
      freeze.mutate(board.id, {
        onSuccess: () => {
          onOpenChange(false);
          toastManager.add({ type: "success", title: "已冻结为定稿汇报" });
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
            title: "已另存为定稿汇报，原看板不变",
          });
          onOpenBoard(copy.id);
        },
        onError,
      },
    );
  }

  return (
    <Dialog onOpenChange={pending ? undefined : onOpenChange} open={open}>
      <DialogPopup className="sm:max-w-md" closeProps={{ disabled: pending }}>
        <DialogHeader>
          <DialogTitle>冻结为定稿汇报</DialogTitle>
        </DialogHeader>
        {open ? (
          <FreezeForm
            asOf={asOf}
            board={board}
            filtered={filtered}
            pending={pending}
            onSubmit={submit}
          />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}

function FreezeForm({
  board,
  asOf,
  filtered,
  onSubmit,
  pending,
}: {
  board: BoardView;
  asOf: string | null;
  filtered: boolean;
  pending: boolean;
  /** A title for a new report or null to freeze the dashboard itself. */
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
    <Form className="contents" onSubmit={submit}>
      <DialogPanel className="grid gap-4 text-xs">
        <DialogDescription>
          定稿会锁定每张视图当前保存的口径、数据和时点。
          {filtered ? "页面上的临时筛选不会带入。" : null}
          {board.visibility === "shared" ? "汇报仍向团队共享。" : "汇报仍然仅自己可见。"}
        </DialogDescription>
        <RadioGroup<"clone" | "in_place">
          disabled={pending}
          className="gap-3"
          onValueChange={setMode}
          value={mode}
        >
          <RadioField label="另存为一份汇报" value="clone" />
          {mode === "clone" ? (
            <Field
              className="ml-6 w-auto"
              validate={(value) => (String(value).trim() ? null : "请填写汇报名称")}
            >
              <FieldLabel>汇报名称</FieldLabel>
              <Input
                maxLength={200}
                onChange={(event) => setCopyTitle(event.target.value)}
                readOnly={pending}
                value={title}
              />
              <FieldError />
            </Field>
          ) : null}
          <RadioField label="直接冻结当前看板" value="in_place" />
          {mode === "in_place" ? (
            <Hint className="ml-6">这块看板会变成定稿汇报，不能再改回经营看板。</Hint>
          ) : null}
        </RadioGroup>
      </DialogPanel>
      <DialogFooter>
        <DialogClose disabled={pending} render={<Button variant="tertiary" />}>
          取消
        </DialogClose>
        <Button loading={pending} type="submit" variant="primary">
          {mode === "clone" ? "另存为定稿" : "冻结当前看板"}
        </Button>
      </DialogFooter>
    </Form>
  );
}
