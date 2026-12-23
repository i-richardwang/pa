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
  choosesPreset,
  pending,
  error,
  onSubmit,
}: {
  heading: ReactNode;
  submitLabel: string;
  initial: BoardDraft;
  choosesPreset: boolean;
  pending: boolean;
  error: string | null;
  onSubmit: (draft: BoardDraft) => void;
}): ReactElement {
  const fieldId = useId();
  const [draft, setDraft] = useState(initial);
  const set = (patch: Partial<BoardDraft>) => setDraft((current) => ({ ...current, ...patch }));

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
              value={draft.description}
            />
          </Field>
          <div className="grid gap-3 pt-1">
            {choosesPreset ? (
              <ChoiceLine<BoardPreset>
                hint={draft.preset === "report" ? "数字固定不变，适合留档和汇报" : null}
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
              hint={draft.visibility === "shared" ? "其中的视图也必须是团队共享的" : null}
              label="谁能看"
              onChange={(visibility) => set({ visibility })}
              options={VISIBILITY_OPTIONS}
              value={draft.visibility}
            />
          </div>
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button variant="tertiary" />}>取消</DialogClose>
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
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup className="sm:max-w-md">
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
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup className="sm:max-w-md">
        {open ? (
          <BoardForm
            choosesPreset={false}
            error={errorText(update.error)}
            heading="看板设置"
            initial={{ ...board, description: board.description ?? "" }}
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
