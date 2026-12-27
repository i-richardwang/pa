import type { CrystalBoxPayload } from "@pa/kernel/protocol";
import {
  LoadingMark,
  planSavePresentation,
  type SaveSource,
  saveSourceForPayload,
} from "@pa/result-view";
import {
  boardLayout,
  type BoardLayout,
  type BoardVisibility,
  suggestTileSize,
} from "@pa/server/console-protocol";
import { useQuery } from "@tanstack/react-query";
import { type FormEvent, type ReactElement, useMemo, useRef, useState } from "react";
import { errorText } from "#/lib/errors";
import { boardsQueryOptions, usePinRunMutation } from "#/queries";
import { BoardLayoutChoice, UPDATE_OPTIONS, VISIBILITY_OPTIONS } from "#/shared/choice_options";
import { boardPinForm, saveArtifactInput, saveTargetForPins } from "#/shared/saved_view";
import {
  ChoiceCards,
  ChoiceLine,
  Magpie,
  Alert,
  AlertTitle,
  DialogClose,
  Hint,
  Input,
  toastManager,
} from "#/ui/index";
import {
  isPresentationConflict,
  planWithConflictRecovery,
  resolveSaveSelection,
  SavePresentationChoice,
} from "./SavePresentationChoice";

/** The entry of the board list that asks for a new board. */
const NEW_BOARD = "new";

/**
 * Saves the current exploration card, with pins and visibility matching the chosen
 * board, and shows it on that existing or new board in one step that succeeds or fails as a whole.
 */
export function PinToBoardDialog({
  payload,
  saveSource,
  instanceKey,
  open,
  onOpenChange,
  onPinned,
  onOpenBoard,
}: {
  payload: CrystalBoxPayload;
  /** Immutable snapshot of the reader's saveable presentation state. */
  saveSource?: SaveSource;
  /** Unique modal instance identity so reopening the same run starts fresh. */
  instanceKey?: number | string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPinned?: (boardId: string) => void;
  onOpenBoard?: (boardId: string) => void;
}): ReactElement {
  return (
    <Magpie.Dialog title="添加到看板" size="lg" onOpenChange={onOpenChange} open={open}>
      {open ? (
        <PinToBoardForm
          key={instanceKey ?? payload.run_id}
          onDone={(boardId) => {
            onOpenChange(false);
            onPinned?.(boardId);
          }}
          onOpenBoard={onOpenBoard}
          payload={payload}
          saveSource={saveSource}
        />
      ) : null}
    </Magpie.Dialog>
  );
}

interface PinFailure {
  readonly strategyKey: string;
  readonly conflict: boolean;
  readonly error: unknown;
}

function PinToBoardForm({
  payload,
  saveSource,
  onDone,
  onOpenBoard,
}: {
  payload: CrystalBoxPayload;
  saveSource?: SaveSource;
  onDone: (boardId: string) => void;
  onOpenBoard?: (boardId: string) => void;
}): ReactElement {
  const boards = useQuery(boardsQueryOptions({ scope: "mine" }));
  const pin = usePinRunMutation();
  const inFlightRef = useRef(false);
  const [submitting, setSubmitting] = useState(false);

  const editableBoards = useMemo(
    () => (boards.data ?? []).filter((b) => b.owner === "self" && !b.archived),
    [boards.data],
  );

  const [title, setTitle] = useState(payload.title);
  const [target, setTarget] = useState<string>();
  const [newBoardTitle, setNewBoardTitle] = useState("");
  const [newBoardLayout, setNewBoardLayout] = useState<BoardLayout>("grid");
  const [newBoardVisibility, setNewBoardVisibility] = useState<BoardVisibility>("private");
  const [intentOverride, setIntentOverride] = useState<"live" | "snapshot" | null>(null);
  const [choiceId, setChoiceId] = useState<string>("");
  const [submitFailure, setSubmitFailure] = useState<PinFailure | null>(null);

  // L2: once the reader explicitly selected a board, never silently redirect to another board if it vanishes.
  const explicitTargetMissing =
    target !== undefined && target !== NEW_BOARD && !editableBoards.some((b) => b.id === target);
  const activeBoard =
    target === NEW_BOARD
      ? undefined
      : target !== undefined
        ? editableBoards.find((b) => b.id === target)
        : (editableBoards.find((b) => b.preset === "dashboard") ?? editableBoards[0]);
  const creatingNew = target === NEW_BOARD || (target === undefined && !activeBoard);
  const targetLayout = activeBoard ? boardLayout(activeBoard) : newBoardLayout;
  const targetName = targetLayout === "document" ? "报告" : "看板";
  const targetPreset = activeBoard?.preset ?? "dashboard";
  const targetShared = (activeBoard?.visibility ?? newBoardVisibility) === "shared";
  const intent: "live" | "snapshot" =
    targetPreset === "report" ? "snapshot" : (intentOverride ?? "live");
  const visibility: BoardVisibility = targetShared ? "shared" : "private";

  // S1: derive final effective pins ONCE and share between save planning and submission.
  const effectivePins = useMemo(
    () => boardPinForm(payload, { title: title.trim() || payload.title, visibility, intent }),
    [payload, title, visibility, intent],
  );
  const strategyKey = JSON.stringify({
    board: activeBoard?.id ?? (creatingNew ? `new:${newBoardLayout}` : ""),
    logic: effectivePins.logic_mode,
    vintage: effectivePins.vintage_mode,
    clock: effectivePins.clock_mode,
    relative: effectivePins.clock_mode === "relative" ? effectivePins.relative : null,
  });
  const failureForStrategy = submitFailure?.strategyKey === strategyKey ? submitFailure : null;

  const source = useMemo(() => saveSource ?? saveSourceForPayload(payload), [saveSource, payload]);
  const saveTarget = useMemo(
    () => saveTargetForPins(payload, effectivePins),
    [payload, effectivePins],
  );
  const basePlan = useMemo(() => planSavePresentation(source, saveTarget), [source, saveTarget]);
  const plan = planWithConflictRecovery(basePlan, Boolean(failureForStrategy?.conflict));
  const { selectedOption, presentation: effectivePresentation } = resolveSaveSelection(
    plan,
    choiceId,
  );

  const submitError = failureForStrategy
    ? (errorText(failureForStrategy.error) ?? "添加到看板失败")
    : null;
  const notes = [
    ...(targetPreset === "report" ? ["已定稿，添加时将固定当前口径、数据与时点。"] : []),
    ...(activeBoard && targetShared ? ["团队成员可见，数据按各自权限展示。"] : []),
  ];

  const canSubmit =
    Boolean(title.trim()) &&
    boards.data !== undefined &&
    !explicitTargetMissing &&
    Boolean(activeBoard ?? (creatingNew && newBoardTitle.trim())) &&
    !submitting;

  function clearNonConflictFailure(): void {
    if (!inFlightRef.current) {
      setSubmitFailure((current) => (current?.conflict ? current : null));
    }
  }

  async function handleSubmit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (!canSubmit || inFlightRef.current) return;
    const submittedStrategyKey = strategyKey;
    inFlightRef.current = true;
    setSubmitting(true);
    try {
      const pinned = await pin.mutateAsync({
        artifact: saveArtifactInput(payload.run_id, effectivePins, effectivePresentation),
        size: suggestTileSize(payload),
        board: activeBoard
          ? { kind: "existing", id: activeBoard.id, revision: activeBoard.revision }
          : {
              kind: "new",
              title: newBoardTitle.trim(),
              layout_mode: newBoardLayout,
              preset: "dashboard",
              visibility,
            },
      });
      setSubmitFailure(null);
      toastManager.add({
        type: "success",
        title: `已添加到${activeBoard ? "" : "新"}${targetName}「${pinned.title}」`,
        ...(onOpenBoard && {
          actionProps: { children: `查看${targetName}`, onClick: () => onOpenBoard(pinned.id) },
        }),
      });
      onDone(pinned.id);
    } catch (error) {
      setSubmitFailure({
        strategyKey: submittedStrategyKey,
        conflict: isPresentationConflict(error),
        error,
      });
    } finally {
      inFlightRef.current = false;
      setSubmitting(false);
    }
  }

  return (
    <Magpie.DialogForm onSubmit={(event) => void handleSubmit(event)}>
      <Magpie.DialogBody>
        <div className="grid gap-4">
          {submitError ? (
            <Alert variant="error">
              <AlertTitle>{submitError}</AlertTitle>
            </Alert>
          ) : null}

          <Magpie.Field label="名称">
            <Input
              maxLength={200}
              onChange={(event) => {
                clearNonConflictFailure();
                setTitle(event.target.value);
              }}
              value={title}
            />
          </Magpie.Field>

          {boards.isPending ? (
            <LoadingMark className="py-4" />
          ) : (
            <div className="grid gap-1.5">
              <Magpie.Field label="看板">
                <Magpie.Select
                  options={[
                    ...editableBoards.map(({ id, title: label }) => ({ value: id, label })),
                    { value: NEW_BOARD, label: "新建看板或报告" },
                  ]}
                  onValueChange={(next) => {
                    if (!next) return;
                    if (!inFlightRef.current) setSubmitFailure(null);
                    setTarget(next);
                  }}
                  value={explicitTargetMissing ? null : (activeBoard?.id ?? NEW_BOARD)}
                  placeholder="请选择看板"
                />
              </Magpie.Field>
              {explicitTargetMissing ? (
                <Hint className="text-danger leading-5">所选看板已不可用，请重新选择或新建。</Hint>
              ) : null}
            </div>
          )}

          {boards.data && creatingNew ? (
            <>
              <Magpie.Field label={`新${targetName}名称`}>
                <Input
                  maxLength={200}
                  onChange={(event) => {
                    clearNonConflictFailure();
                    setNewBoardTitle(event.target.value);
                  }}
                  value={newBoardTitle}
                />
              </Magpie.Field>
              <BoardLayoutChoice
                onChange={(next) => {
                  if (!inFlightRef.current) setSubmitFailure(null);
                  setNewBoardLayout(next);
                }}
                value={newBoardLayout}
              />
              <ChoiceLine
                label="谁能看"
                onChange={(next) => {
                  clearNonConflictFailure();
                  setNewBoardVisibility(next);
                }}
                options={VISIBILITY_OPTIONS}
                value={newBoardVisibility}
              />
            </>
          ) : null}

          {targetPreset === "report" ? null : (
            <ChoiceCards
              label="更新方式"
              onChange={(next) => {
                if (!inFlightRef.current) setSubmitFailure(null);
                setIntentOverride(next);
              }}
              options={UPDATE_OPTIONS}
              value={intent}
            />
          )}
          <SavePresentationChoice
            onChange={setChoiceId}
            plan={plan}
            selectedOption={selectedOption}
          />
          {notes.length > 0 ? <Hint className="leading-5">{notes.join("")}</Hint> : null}
        </div>
      </Magpie.DialogBody>
      <Magpie.DialogFooter>
        <DialogClose render={<Magpie.Button variant="ghost" />}>取消</DialogClose>
        <Magpie.Button disabled={!canSubmit} loading={submitting} type="submit" variant="primary">
          添加
        </Magpie.Button>
      </Magpie.DialogFooter>
    </Magpie.DialogForm>
  );
}
