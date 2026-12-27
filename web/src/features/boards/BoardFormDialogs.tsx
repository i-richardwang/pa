import type { BoardPreset, BoardView, BoardVisibility } from "@pa/server/console-protocol";
import {
  type FormEvent,
  type ReactElement,
  type ReactNode,
  useEffect,
  useId,
  useState,
} from "react";
import { errorText } from "#/lib/errors";
import { useCreateBoardMutation, useUpdateBoardMutation } from "#/queries";
import { ChoiceLine, VISIBILITY_OPTIONS } from "#/shared/Choice";
import { PRESET_LABELS } from "#/shared/labels";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Dialog,
  DialogClose,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  Field,
  FieldError,
  FieldLabel,
  Form,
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

/** Name, description and audience of a board, and what kind it is while that can still be chosen. */
function BoardForm({
  heading,
  submitLabel,
  initial,
  privateTexts = 0,
  choosesPreset,
  pending,
  error,
  onSubmit,
}: {
  heading: ReactNode;
  submitLabel: string;
  initial: BoardDraft;
  /** Text tiles only the owner has seen so far, which sharing would show to everyone. */
  privateTexts?: number;
  choosesPreset: boolean;
  pending: boolean;
  error: string | null;
  onSubmit: (draft: BoardDraft) => void;
}): ReactElement {
  const fieldId = useId();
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
    <>
      <DialogHeader>
        <DialogTitle>{heading}</DialogTitle>
      </DialogHeader>
      <Form className="contents" onSubmit={handleSubmit}>
        <DialogPanel className="grid gap-4 text-xs">
          {error ? (
            <Alert variant="error">
              <AlertTitle>{error}</AlertTitle>
            </Alert>
          ) : null}
          <Field validate={(value) => (String(value).trim() ? null : "请填写名称")}>
            <FieldLabel htmlFor={`${fieldId}-title`}>名称</FieldLabel>
            <Input
              autoFocus
              id={`${fieldId}-title`}
              maxLength={200}
              onChange={(event) => set({ title: event.target.value })}
              readOnly={pending}
              value={draft.title}
            />
            <FieldError />
          </Field>
          <Field>
            <FieldLabel htmlFor={`${fieldId}-description`}>说明（可选）</FieldLabel>
            <Textarea
              className="[&_textarea]:min-h-10"
              id={`${fieldId}-description`}
              maxLength={2000}
              onChange={(event) => set({ description: event.target.value })}
              readOnly={pending}
              value={draft.description}
            />
          </Field>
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
        </DialogPanel>
        <DialogFooter>
          <DialogClose disabled={pending} render={<Button variant="tertiary" />}>
            取消
          </DialogClose>
          <Button loading={pending} type="submit" variant="primary">
            {submitLabel}
          </Button>
        </DialogFooter>
      </Form>
    </>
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
    <Dialog onOpenChange={create.isPending ? undefined : onOpenChange} open={open}>
      <DialogPopup className="sm:max-w-md" closeProps={{ disabled: create.isPending }}>
        {open ? (
          <BoardForm
            choosesPreset
            error={errorText(create.error)}
            heading="新建看板"
            initial={NEW_BOARD}
            onSubmit={({ description, ...draft }) =>
              create.mutate(
                { ...draft, ...(description && { description }) },
                { onSuccess: onCreated },
              )
            }
            pending={create.isPending}
            submitLabel="创建"
          />
        ) : null}
      </DialogPopup>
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
  useEffect(() => {
    if (open) reset();
  }, [open, reset]);

  return (
    <Dialog onOpenChange={update.isPending ? undefined : onOpenChange} open={open}>
      <DialogPopup className="sm:max-w-md" closeProps={{ disabled: update.isPending }}>
        {open ? (
          <BoardForm
            choosesPreset={false}
            error={errorText(update.error)}
            heading="看板设置"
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
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}
