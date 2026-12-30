import { usePageDraft } from "./page_draft";
import type { CrystalBoxPayload } from "@pa/kernel/protocol";
import { LoadingMark, type SaveSource } from "@pa/result-view";
import {
  boardLayout,
  type BoardLayout,
  type BoardPreset,
  type BoardSummary,
  type BoardVisibility,
  suggestTileSize,
} from "@pa/server/console-protocol";
import { useQuery } from "@tanstack/react-query";
import { type FormEvent, type ReactElement, useMemo, useState } from "react";
import { errorText } from "#/lib/errors";
import { boardsQueryOptions, usePinRunMutation } from "#/queries";
import { BoardLayoutChoice, UPDATE_OPTIONS, VISIBILITY_OPTIONS } from "#/shared/choice_options";
import { LoadFailure } from "#/shared/LoadFailure";
import { boardPinForm, hasDiagnosticComparison } from "#/shared/saved_view";
import {
  ChoiceCards,
  ChoiceLine,
  type OverlayControl,
  DialogClose,
  Hint,
  Input,
  toastManager,
  Alert,
  Button,
  Dialog,
  DialogBody,
  DialogFooter,
  DialogForm,
  Field,
  Select,
} from "#/ui/index";
import { useSavePresentation } from "./SavePresentationChoice";

/** The entry of the board list that asks for a new board. */
const NEW_BOARD = "new";

/**
 * Saves the current exploration card, with pins and visibility matching the chosen
 * board, and shows it on that existing or new board in one step that succeeds or fails as a whole.
 */
export function PinToBoardDialog({
  payload,
  saveSource,
  overlay,
  onOpenBoard,
}: {
  payload: CrystalBoxPayload;
  /** Immutable snapshot of the reader's saveable presentation state. */
  saveSource: SaveSource;
  overlay: OverlayControl;
  onOpenBoard: (boardId: string) => void;
}): ReactElement {
  const pin = usePinRunMutation();
  return (
    <Dialog title="添加到看板" size="lg" {...overlay} busy={pin.isPending}>
      <PinToBoardForm
        pin={pin}
        onDone={() => overlay.onOpenChange(false)}
        onOpenBoard={onOpenBoard}
        payload={payload}
        saveSource={saveSource}
      />
    </Dialog>
  );
}

type TargetChoice =
  | { readonly kind: "uninitialized" }
  | { readonly kind: "unselected" }
  | { readonly kind: "new" }
  | {
      readonly kind: "board";
      readonly id: string;
      readonly visibility: BoardVisibility;
      readonly preset: BoardPreset;
    };

function defaultChoice(editableBoards: readonly BoardSummary[]): TargetChoice {
  // Never default to a team-shared board: publishing a view to the team must be an explicit choice.
  const privateBoard =
    editableBoards.find((b) => b.visibility === "private" && b.preset === "dashboard") ??
    editableBoards.find((b) => b.visibility === "private");
  if (privateBoard) {
    return {
      kind: "board",
      id: privateBoard.id,
      visibility: privateBoard.visibility,
      preset: privateBoard.preset,
    };
  }
  if (editableBoards.length === 0) return { kind: "new" };
  return { kind: "unselected" };
}

function boardOptionLabel(board: BoardSummary): string {
  return board.visibility === "shared" ? `${board.title}（团队共享）` : board.title;
}

function PinToBoardForm({
  pin,
  payload,
  saveSource,
  onDone,
  onOpenBoard,
}: {
  payload: CrystalBoxPayload;
  saveSource: SaveSource;
  pin: ReturnType<typeof usePinRunMutation>;
  onDone: () => void;
  onOpenBoard: (boardId: string) => void;
}): ReactElement {
  const boards = useQuery(boardsQueryOptions({ scope: "mine" }));
  const submitting = pin.isPending;

  const editableBoards = useMemo(
    () => (boards.data ?? []).filter((b) => b.owner === "self" && !b.archived),
    [boards.data],
  );

  const [title, setTitle] = useState(payload.title);
  // Lock the initial target once loaded so background refetches never silently redirect submission.
  const [choice, setChoice] = useState<TargetChoice>(() =>
    boards.data !== undefined ? defaultChoice(editableBoards) : { kind: "uninitialized" },
  );
  if (choice.kind === "uninitialized" && boards.data !== undefined) {
    setChoice(defaultChoice(editableBoards));
  }
  const [newBoardTitle, setNewBoardTitle] = useState("");
  const [newBoardLayout, setNewBoardLayout] = useState<BoardLayout>("grid");
  const [newBoardVisibility, setNewBoardVisibility] = useState<BoardVisibility>("private");
  const [intentOverride, setIntentOverride] = useState<"live" | "snapshot" | null>(null);

  usePageDraft(
    title !== payload.title ||
      newBoardTitle !== "" ||
      newBoardLayout !== "grid" ||
      newBoardVisibility !== "private" ||
      intentOverride !== null,
  );
  const liveBoard =
    choice.kind === "board" ? editableBoards.find((b) => b.id === choice.id) : undefined;
  const targetMissing = choice.kind === "board" && boards.data !== undefined && !liveBoard;
  const targetVisibilityChanged =
    choice.kind === "board" &&
    liveBoard !== undefined &&
    liveBoard.visibility !== choice.visibility;
  const targetPresetChanged =
    choice.kind === "board" && liveBoard !== undefined && liveBoard.preset !== choice.preset;
  const targetDrifted = targetVisibilityChanged || targetPresetChanged;
  const targetNeedsSelection = choice.kind === "unselected";
  const activeBoard = !targetDrifted ? liveBoard : undefined;
  const creatingNew = choice.kind === "new";
  const targetLayout = activeBoard ? boardLayout(activeBoard) : newBoardLayout;
  const targetName = targetLayout === "document" ? "报告" : "看板";
  const targetPreset = activeBoard?.preset ?? "dashboard";
  const targetShared = (activeBoard?.visibility ?? newBoardVisibility) === "shared";
  const intent: "live" | "snapshot" =
    targetPreset === "report" ? "snapshot" : (intentOverride ?? "live");
  const visibility: BoardVisibility = targetShared ? "shared" : "private";

  const effectivePins = useMemo(
    () => boardPinForm(payload, { title: title.trim() || payload.title, visibility, intent }),
    [payload, title, visibility, intent],
  );
  const strategyKey = JSON.stringify({
    board: activeBoard?.id ?? (creatingNew ? `new:${newBoardLayout}` : ""),
    preset: targetPreset,
    intent,
  });
  const diagnosticComparison = hasDiagnosticComparison(payload);
  const presentation = useSavePresentation(payload, saveSource, effectivePins, strategyKey, {
    dropComparison: diagnosticComparison,
  });
  const submitError = presentation.error
    ? (errorText(presentation.error) ?? "添加到看板失败")
    : null;
  const notes = [
    ...(targetPreset === "report" ? ["已定稿，添加时将保存当前结果，数字固定不变。"] : []),
    ...(activeBoard && targetShared ? ["团队成员可见，数据按各自权限展示。"] : []),
  ];
  const driftMessage = targetMissing
    ? "所选看板已不可用，请重新选择或新建。"
    : targetVisibilityChanged
      ? liveBoard?.visibility === "shared"
        ? "所选看板已变为团队共享，请重新选择确认，或改选其他看板。"
        : "所选看板的可见范围已变更，请重新选择确认。"
      : targetPresetChanged
        ? "所选看板已定稿，请重新选择确认后再添加。"
        : null;

  const canSubmit =
    Boolean(title.trim()) &&
    boards.data !== undefined &&
    !targetMissing &&
    !targetDrifted &&
    !targetNeedsSelection &&
    Boolean(activeBoard ?? (creatingNew && newBoardTitle.trim())) &&
    !submitting;

  async function handleSubmit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (!canSubmit) return;
    await presentation.submit(
      async (artifact) => {
        const pinned = await pin.mutateAsync({
          artifact,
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
        toastManager.add({
          type: "success",
          title: `已添加到${activeBoard ? "" : "新"}${targetName}「${pinned.title}」`,
          actionProps: { children: `查看${targetName}`, onClick: () => onOpenBoard(pinned.id) },
        });
        onDone();
      },
      () => {
        if (activeBoard) void boards.refetch();
      },
    );
  }

  // Keep a missing choice represented while the options refresh. Removing it would let
  // the select restore its initial value and redirect the save without a user selection.
  const targets = editableBoards.map((board) => ({
    value: board.id,
    label: boardOptionLabel(board),
    disabled: false,
  }));
  if (targetMissing) targets.push({ value: choice.id, label: "原看板已不可用", disabled: true });
  const selectValue =
    choice.kind === "board" && !targetDrifted ? choice.id : creatingNew ? NEW_BOARD : null;

  return (
    <DialogForm onSubmit={(event) => void handleSubmit(event)}>
      <DialogBody>
        <div className="grid gap-4">
          {submitError ? <Alert tone="danger" title={submitError} role="alert" /> : null}
          {diagnosticComparison ? (
            <Alert
              tone="warning"
              title="该对比仅用于当前查看，添加到看板后仅保留当前侧结果"
              role="alert"
            />
          ) : null}

          <Field label="名称">
            <Input
              maxLength={200}
              onChange={(event) => {
                presentation.editMetadata();
                setTitle(event.target.value);
              }}
              value={title}
            />
          </Field>

          {boards.isPending || (boards.isFetching && !boards.data) ? (
            <LoadingMark label="正在读取看板列表" className="py-4" />
          ) : boards.error && !boards.data ? (
            <LoadFailure error={boards.error} retry={() => void boards.refetch()} />
          ) : (
            <div className="grid gap-1.5">
              <Field label="看板">
                <Select
                  options={[...targets, { value: NEW_BOARD, label: "新建看板或报告" }]}
                  onValueChange={(next) => {
                    if (!next) return;
                    presentation.changeTarget();
                    if (next === NEW_BOARD) {
                      setChoice({ kind: "new" });
                      return;
                    }
                    const picked = editableBoards.find((board) => board.id === next);
                    if (picked) {
                      setChoice({
                        kind: "board",
                        id: picked.id,
                        visibility: picked.visibility,
                        preset: picked.preset,
                      });
                    }
                  }}
                  value={selectValue}
                  placeholder={targetDrifted ? "请重新选择看板" : "请选择看板"}
                />
              </Field>
              {driftMessage ? (
                <Hint className="text-danger leading-5" role="alert">
                  {driftMessage}
                </Hint>
              ) : targetNeedsSelection ? (
                <Hint className="leading-5">
                  当前仅有团队共享看板，请手动选择目标或新建看板，避免误公开数据。
                </Hint>
              ) : null}
            </div>
          )}

          {boards.data && creatingNew ? (
            <>
              <Field label={`新${targetName}名称`}>
                <Input
                  maxLength={200}
                  onChange={(event) => {
                    presentation.editMetadata();
                    setNewBoardTitle(event.target.value);
                  }}
                  value={newBoardTitle}
                />
              </Field>
              <BoardLayoutChoice
                onChange={(next) => {
                  presentation.changeTarget();
                  setNewBoardLayout(next);
                }}
                value={newBoardLayout}
              />
              <ChoiceLine
                label="谁能看"
                onChange={(next) => {
                  presentation.editMetadata();
                  setNewBoardVisibility(next);
                }}
                options={VISIBILITY_OPTIONS}
                value={newBoardVisibility}
              />
            </>
          ) : null}

          {activeBoard || creatingNew ? (
            <>
              {targetPreset === "report" ? null : (
                <ChoiceCards
                  label="更新方式"
                  onChange={(next) => {
                    presentation.changeTarget();
                    setIntentOverride(next);
                  }}
                  options={UPDATE_OPTIONS}
                  value={intent}
                />
              )}
              {presentation.options}
              {notes.length > 0 ? <Hint className="leading-5">{notes.join("")}</Hint> : null}
            </>
          ) : null}
        </div>
      </DialogBody>
      <DialogFooter>
        <DialogClose disabled={submitting} render={<Button variant="tertiary" />}>
          取消
        </DialogClose>
        <Button unavailable={!canSubmit} loading={submitting} type="submit" variant="primary">
          {diagnosticComparison ? "仅添加当前侧" : "添加"}
        </Button>
      </DialogFooter>
    </DialogForm>
  );
}
