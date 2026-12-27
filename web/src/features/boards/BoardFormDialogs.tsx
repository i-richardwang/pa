import type { BoardPreset, BoardView, BoardVisibility } from "@pa/server/console-protocol";
import { type FormEvent, type ReactElement, useEffect, useState } from "react";
import { errorText } from "#/lib/errors";
import { useCreateBoardMutation, useUpdateBoardMutation } from "#/queries";
import { ChoiceLine, VISIBILITY_OPTIONS } from "#/shared/Choice";
import { PRESET_LABELS } from "#/shared/labels";
import {
  Magpie,
  Alert,
  AlertDescription,
  AlertTitle,
  DialogClose,
  Input,
  Textarea,
  toastManager,
} from "#/ui/index";

type BoardDraft = {
  title: string;
  description: string;
  visibility: BoardVisibility;
  preset: BoardPreset;
};

const NEW_BOARD: BoardDraft = {
  title: "",
  description: "",
  visibility: "private",
  preset: "dashboard",
};

// 等原生弹窗记住返回位置并接到焦点，再交给首个输入框。触屏保留弹窗焦点，避免弹出键盘。
function focusBoardName(input: HTMLInputElement | null) {
  if (!input || window.matchMedia?.("(pointer: coarse)").matches) return;
  const dialog = input.closest('[role="dialog"]');
  if (!dialog) return;
  const focus = () => {
    if (document.activeElement === dialog && input.isConnected)
      input.focus({ preventScroll: true });
  };
  if (document.activeElement === dialog) focus();
  else dialog.addEventListener("focus", focus, { once: true });
  return () => dialog.removeEventListener("focus", focus);
}

/** Name, description and audience of a board, and what kind it is while that can still be chosen. */
function BoardForm({
  submitLabel,
  initial,
  privateTexts = 0,
  choosesPreset,
  pending,
  error,
  onSubmit,
}: {
  submitLabel: string;
  initial: BoardDraft;
  /** Text tiles only the owner has seen so far, which sharing would show to everyone. */
  privateTexts?: number;
  choosesPreset: boolean;
  pending: boolean;
  error: string | null;
  onSubmit: (draft: BoardDraft) => void;
}): ReactElement {
  const [draft, setDraft] = useState(initial);
  const shared = draft.visibility === "shared";
  const set = (patch: Partial<BoardDraft>) => {
    if (!pending) setDraft((current) => ({ ...current, ...patch }));
  };

  function handleSubmit(event: FormEvent): void {
    event.preventDefault();
    if (!pending) {
      onSubmit({
        ...draft,
        title: draft.title.trim(),
        description: draft.description.trim(),
      });
    }
  }

  return (
    <Magpie.DialogForm onSubmit={handleSubmit}>
      <Magpie.DialogBody>
        <div className="grid gap-4 text-xs">
          {error ? (
            <Alert variant="error">
              <AlertTitle>{error}</AlertTitle>
            </Alert>
          ) : null}
          <Magpie.Field
            validate={(value) => (String(value).trim() ? null : "请填写名称")}
            label="名称"
          >
            <Input
              ref={focusBoardName}
              maxLength={200}
              onChange={(event) => set({ title: event.target.value })}
              readOnly={pending}
              value={draft.title}
            />
          </Magpie.Field>
          <Magpie.Field label="说明（可选）">
            <Textarea
              className="[&_textarea]:min-h-10"
              maxLength={2000}
              onChange={(event) => set({ description: event.target.value })}
              readOnly={pending}
              value={draft.description}
            />
          </Magpie.Field>
          <div className="grid gap-3 pt-1" inert={pending}>
            {choosesPreset ? (
              <ChoiceLine<BoardPreset>
                hint={
                  draft.preset === "report"
                    ? "只收录固定口径、数据和时点的视图。"
                    : "可以同时放入随数据更新和固定不变的视图。"
                }
                label="类型"
                onChange={(preset) => set({ preset })}
                options={[
                  { value: "dashboard", label: PRESET_LABELS.dashboard },
                  { value: "report", label: PRESET_LABELS.report },
                ]}
                value={draft.preset}
              />
            ) : null}
            <ChoiceLine<BoardVisibility>
              hint={
                !shared
                  ? null
                  : privateTexts > 0
                    ? "看板中的视图也须共享给团队。"
                    : "视图须共享给团队，文字则按原文向所有查看者展示。"
              }
              label="谁能看"
              onChange={(visibility) => set({ visibility })}
              options={VISIBILITY_OPTIONS}
              value={draft.visibility}
            />
            {shared && privateTexts > 0 ? (
              <Alert variant="warning">
                <AlertDescription>
                  共享后，{privateTexts}{" "}
                  段文字会按原文向所有查看者展示，不受数据权限限制。请确认内容适合公开给团队。
                </AlertDescription>
              </Alert>
            ) : null}
          </div>
        </div>
      </Magpie.DialogBody>
      <Magpie.DialogFooter>
        <DialogClose disabled={pending} render={<Magpie.Button variant="ghost" />}>
          取消
        </DialogClose>
        <Magpie.Button loading={pending} type="submit" variant="primary">
          {submitLabel}
        </Magpie.Button>
      </Magpie.DialogFooter>
    </Magpie.DialogForm>
  );
}

export function CreateBoardDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (board: BoardView) => void;
}): ReactElement {
  const create = useCreateBoardMutation();
  const { reset } = create;
  useEffect(() => {
    if (open) reset();
  }, [open, reset]);

  return (
    <Magpie.Dialog busy={create.isPending} title="新建看板" open={open} onOpenChange={onOpenChange}>
      <BoardForm
        choosesPreset
        error={errorText(create.error)}
        initial={NEW_BOARD}
        onSubmit={({ description, ...draft }) =>
          create.mutate({ ...draft, ...(description && { description }) }, { onSuccess: onCreated })
        }
        pending={create.isPending}
        submitLabel="创建"
      />
    </Magpie.Dialog>
  );
}

export function BoardSettingsDialog({
  board,
  open,
  onOpenChange,
}: {
  board: BoardView;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}): ReactElement {
  const update = useUpdateBoardMutation();
  const { reset } = update;
  useEffect(() => {
    if (open) reset();
  }, [open, reset]);

  return (
    <Magpie.Dialog busy={update.isPending} title="看板设置" open={open} onOpenChange={onOpenChange}>
      <BoardForm
        choosesPreset={false}
        error={errorText(update.error)}
        initial={{ ...board, description: board.description ?? "" }}
        privateTexts={
          board.visibility === "private"
            ? board.tiles.filter((tile) => tile.kind === "markdown").length
            : 0
        }
        onSubmit={({ title, description, visibility }) =>
          update.mutate(
            {
              id: board.id,
              patch: {
                revision: board.revision,
                title,
                description: description || null,
                visibility,
              },
            },
            {
              onSuccess: () => {
                toastManager.add({ type: "success", title: "已更新看板设置" });
                onOpenChange(false);
              },
            },
          )
        }
        pending={update.isPending}
        submitLabel="保存"
      />
    </Magpie.Dialog>
  );
}
