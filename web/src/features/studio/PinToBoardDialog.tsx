import type { CrystalBoxPayload, ViewPresentation } from "@pa/kernel/protocol";
import type { BoardPreset, BoardVisibility } from "@pa/server/console-protocol";
import { LoadingMark } from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import { type FormEvent, type ReactElement, useId, useMemo, useState } from "react";
import { errorText } from "#/lib/errors";
import { boardsQueryOptions, usePinRunMutation } from "#/queries";
import {
  ChoiceCards,
  ChoiceLine,
  type ChoiceOption,
  UPDATE_OPTIONS,
  VISIBILITY_OPTIONS,
} from "#/shared/Choice";
import { PRESET_LABELS } from "#/shared/labels";
import { boardPin } from "#/shared/saved_view";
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
  FieldLabel,
  Form,
  Hint,
  Input,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  toastManager,
} from "#/ui/index";

const PRESET_OPTIONS: readonly ChoiceOption<BoardPreset>[] = [
  { value: "dashboard", label: PRESET_LABELS.dashboard },
  { value: "report", label: PRESET_LABELS.report },
];

/** The entry of the board list that asks for a new board. */
const NEW_BOARD = "new";

/**
 * Saves the current exploration card, with pins and visibility matching the chosen
 * board, and shows it on that existing or new board in one step that succeeds or fails as a whole.
 */
export function PinToBoardDialog({
  payload,
  presentation,
  open,
  onOpenChange,
  onPinned,
  onOpenBoard,
}: {
  payload: CrystalBoxPayload;
  /** How its reader chose to see the card, where they chose at all. */
  presentation?: ViewPresentation;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPinned?: (boardId: string) => void;
  onOpenBoard?: (boardId: string) => void;
}): ReactElement {
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup className="sm:max-w-lg">
        {open ? (
          <PinToBoardForm
            key={payload.run_id}
            onDone={(boardId) => {
              onOpenChange(false);
              onPinned?.(boardId);
            }}
            onOpenBoard={onOpenBoard}
            payload={payload}
            presentation={presentation}
          />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}

function PinToBoardForm({
  payload,
  presentation,
  onDone,
  onOpenBoard,
}: {
  payload: CrystalBoxPayload;
  presentation?: ViewPresentation;
  onDone: (boardId: string) => void;
  onOpenBoard?: (boardId: string) => void;
}): ReactElement {
  const fieldId = useId();
  const boards = useQuery(boardsQueryOptions({ scope: "mine" }));
  const pin = usePinRunMutation();

  const editableBoards = useMemo(
    () => (boards.data ?? []).filter((b) => b.owner === "self" && !b.archived),
    [boards.data],
  );

  const [title, setTitle] = useState(payload.title);
  const [target, setTarget] = useState<string>();
  const [newBoardTitle, setNewBoardTitle] = useState("");
  const [newBoardPreset, setNewBoardPreset] = useState<BoardPreset>("dashboard");
  const [newBoardVisibility, setNewBoardVisibility] = useState<BoardVisibility>("private");
  const [intentOverride, setIntentOverride] = useState<"live" | "snapshot" | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const activeBoard =
    target === NEW_BOARD
      ? undefined
      : (editableBoards.find((b) => b.id === target) ??
        editableBoards.find((b) => b.preset === "dashboard") ??
        editableBoards[0]);
  const targetPreset = activeBoard?.preset ?? newBoardPreset;
  const targetShared = (activeBoard?.visibility ?? newBoardVisibility) === "shared";
  const intent: "live" | "snapshot" =
    targetPreset === "report" ? "snapshot" : (intentOverride ?? "live");

  const notes = [
    ...(targetPreset === "report" ? ["定稿汇报的数字固定不变，停在现在的结果。"] : []),
    ...(activeBoard && targetShared
      ? ["看板是团队共享的，团队成员也能看到，但只看到自己权限内的数据。"]
      : []),
  ];

  const canSubmit =
    Boolean(title.trim()) &&
    boards.data !== undefined &&
    Boolean(activeBoard ?? newBoardTitle.trim()) &&
    !pin.isPending;

  async function handleSubmit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (!canSubmit) return;
    setSubmitError(null);
    try {
      const visibility: BoardVisibility = targetShared ? "shared" : "private";
      const pinned = await pin.mutateAsync({
        ...boardPin(payload, { title: title.trim(), visibility, intent, presentation }),
        board: activeBoard
          ? { kind: "existing", id: activeBoard.id, revision: activeBoard.revision }
          : { kind: "new", title: newBoardTitle.trim(), preset: newBoardPreset, visibility },
      });
      toastManager.add({
        type: "success",
        title: `已添加到${activeBoard ? "看板" : "新看板"}「${pinned.title}」`,
        ...(onOpenBoard && {
          actionProps: { children: "查看看板", onClick: () => onOpenBoard(pinned.id) },
        }),
      });
      onDone(pinned.id);
    } catch (error) {
      setSubmitError(errorText(error) ?? "添加到看板失败");
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>添加到看板</DialogTitle>
      </DialogHeader>
      <Form className="contents" onSubmit={(event) => void handleSubmit(event)}>
        <DialogPanel className="grid gap-4">
          {submitError ? (
            <Alert variant="error">
              <AlertTitle>{submitError}</AlertTitle>
            </Alert>
          ) : null}

          <Field>
            <FieldLabel htmlFor={`${fieldId}-title`}>名称</FieldLabel>
            <Input
              id={`${fieldId}-title`}
              maxLength={200}
              onChange={(event) => setTitle(event.target.value)}
              value={title}
            />
          </Field>

          {boards.isPending ? (
            <LoadingMark className="py-4" />
          ) : (
            <Select
              items={[
                ...editableBoards.map(({ id, title: label }) => ({ value: id, label })),
                { value: NEW_BOARD, label: "新建看板" },
              ]}
              onValueChange={(next) => next && setTarget(next)}
              value={activeBoard?.id ?? NEW_BOARD}
            >
              <SelectTrigger label="看板">
                <SelectValue />
              </SelectTrigger>
              <SelectPopup>
                {editableBoards.map((board) => (
                  <SelectItem key={board.id} value={board.id}>
                    {board.title}
                  </SelectItem>
                ))}
                <SelectItem value={NEW_BOARD}>新建看板</SelectItem>
              </SelectPopup>
            </Select>
          )}

          {boards.data && !activeBoard ? (
            <>
              <Field>
                <FieldLabel htmlFor={`${fieldId}-board-title`}>新看板名称</FieldLabel>
                <Input
                  id={`${fieldId}-board-title`}
                  maxLength={200}
                  onChange={(event) => setNewBoardTitle(event.target.value)}
                  value={newBoardTitle}
                />
              </Field>
              <ChoiceLine
                label="类型"
                onChange={setNewBoardPreset}
                options={PRESET_OPTIONS}
                value={newBoardPreset}
              />
              <ChoiceLine
                label="谁能看"
                onChange={setNewBoardVisibility}
                options={VISIBILITY_OPTIONS}
                value={newBoardVisibility}
              />
            </>
          ) : null}

          {targetPreset === "report" ? null : (
            <ChoiceCards
              label="更新方式"
              onChange={setIntentOverride}
              options={UPDATE_OPTIONS}
              value={intent}
            />
          )}
          {notes.length > 0 ? <Hint className="leading-5">{notes.join("")}</Hint> : null}
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button variant="tertiary" />}>取消</DialogClose>
          <Button disabled={!canSubmit} loading={pin.isPending} type="submit" variant="primary">
            添加
          </Button>
        </DialogFooter>
      </Form>
    </>
  );
}
