import {
  boardLayout,
  type BoardLayout,
  type BoardView,
  type BoardVisibility,
} from "@pa/server/console-protocol";
import { usePageDraft } from "#/shared/page_draft";
import { createContext, type FormEvent, type ReactElement, useLayoutEffect, useState } from "react";
import { errorText } from "#/lib/errors";
import { useCreateBoardMutation, useUpdateBoardMutation } from "#/queries";
import { BoardLayoutChoice, VISIBILITY_OPTIONS } from "#/shared/choice_options";
import {
  ChoiceLine,
  DialogClose,
  focusDialogInput,
  Input,
  Textarea,
  toastManager,
  Alert,
  Button,
  Dialog,
  DialogBody,
  DialogFooter,
  DialogForm,
  Field,
} from "#/ui/index";

type BoardDraft = {
  title: string;
  description: string;
  visibility: BoardVisibility;
  layout_mode: BoardLayout;
};

const NEW_BOARD: BoardDraft = {
  title: "",
  description: "",
  visibility: "private",
  layout_mode: "grid",
};

/** Name, description and audience of a board, and what kind it is while that can still be chosen. */
function BoardForm({
  submitLabel,
  initial,
  privateTexts = 0,
  choosesLayout,
  pending,
  error,
  onSubmit,
}: {
  submitLabel: string;
  initial: BoardDraft;
  /** Text tiles only the owner has seen so far, which sharing would show to everyone. */
  privateTexts?: number;
  choosesLayout: boolean;
  pending: boolean;
  error: string | null;
  onSubmit: (draft: BoardDraft) => void;
}): ReactElement {
  const [draft, setDraft] = useState(initial);
  usePageDraft(
    draft.title !== initial.title ||
      draft.description !== initial.description ||
      draft.visibility !== initial.visibility ||
      draft.layout_mode !== initial.layout_mode,
  );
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
    <DialogForm onSubmit={handleSubmit}>
      <DialogBody>
        <div className="grid gap-4 text-xs">
          {error ? <Alert tone="danger" title={error} role="alert" /> : null}
          <Field
            validationMode="onSubmit"
            validate={(value) => (String(value).trim() ? null : "请填写名称")}
            label="名称"
          >
            <Input
              ref={focusDialogInput}
              maxLength={200}
              onChange={(event) => set({ title: event.target.value })}
              readOnly={pending}
              value={draft.title}
            />
          </Field>
          <Field label="说明（可选）">
            <Textarea
              className="[&_textarea]:min-h-10"
              maxLength={2000}
              onChange={(event) => set({ description: event.target.value })}
              readOnly={pending}
              value={draft.description}
            />
          </Field>
          <div className="grid gap-4" inert={pending}>
            {choosesLayout ? (
              <BoardLayoutChoice
                onChange={(layout_mode) => set({ layout_mode })}
                value={draft.layout_mode}
              />
            ) : null}
            <ChoiceLine<BoardVisibility>
              hint={
                !shared
                  ? "可添加私有视图和团队共享视图。"
                  : privateTexts > 0
                    ? "看板中的视图也须共享给团队。"
                    : "视图须共享，文字则按原文向所有查看者展示。"
              }
              label="谁能看"
              onChange={(visibility) => set({ visibility })}
              options={VISIBILITY_OPTIONS}
              value={draft.visibility}
            />
            {shared && privateTexts > 0 ? (
              <Alert
                tone="warning"
                role="alert"
                title={
                  <>
                    共享后，{privateTexts}{" "}
                    段文字会按原文向所有查看者展示，不受数据权限限制。请确认内容适合公开给团队。
                  </>
                }
              />
            ) : null}
          </div>
        </div>
      </DialogBody>
      <DialogFooter>
        <DialogClose disabled={pending} render={<Button variant="tertiary" />}>
          取消
        </DialogClose>
        <Button loading={pending} type="submit" variant="primary">
          {submitLabel}
        </Button>
      </DialogFooter>
    </DialogForm>
  );
}

export const CreateBoard = createContext<() => void>(() => {});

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
  useLayoutEffect(() => {
    if (open) reset();
  }, [open, reset]);

  return (
    <Dialog
      disablePointerDismissal
      busy={create.isPending}
      title="新建看板或报告"
      open={open}
      onOpenChange={onOpenChange}
    >
      <BoardForm
        choosesLayout
        error={errorText(create.error)}
        initial={NEW_BOARD}
        onSubmit={({ description, ...draft }) =>
          create.mutate(
            { ...draft, preset: "dashboard", ...(description && { description }) },
            { onSuccess: onCreated },
          )
        }
        pending={create.isPending}
        submitLabel="创建"
      />
    </Dialog>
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
  useLayoutEffect(() => {
    if (open) reset();
  }, [open, reset]);

  return (
    <Dialog
      disablePointerDismissal
      busy={update.isPending}
      title="看板设置"
      open={open}
      onOpenChange={onOpenChange}
    >
      <BoardForm
        choosesLayout={false}
        error={errorText(update.error)}
        initial={{
          ...board,
          layout_mode: boardLayout(board),
          description: board.description ?? "",
        }}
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
    </Dialog>
  );
}
