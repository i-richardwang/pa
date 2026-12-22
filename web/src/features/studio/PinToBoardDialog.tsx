import type { CrystalBoxPayload } from "@pa/kernel/protocol";
import type { BoardPreset, BoardVisibility } from "@pa/server/console-protocol";
import { LoadingMark } from "@pa/result-view";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { LayoutDashboardIcon, LockIcon, PlusIcon, RefreshCwIcon } from "lucide-react";
import { type FormEvent, type ReactElement, useId, useMemo, useState } from "react";
import { nextTileLayout, PRESET_LABELS, toTileInputs } from "#/features/boards/board_model";
import { errorText } from "#/lib/errors";
import {
  boardQueryOptions,
  boardsQueryOptions,
  useCreateBoardMutation,
  useSaveArtifactMutation,
  useUpdateBoardMutation,
} from "#/queries";
import {
  Alert,
  AlertTitle,
  Badge,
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
  FieldLabel,
  Form,
  Input,
  RadioField,
  RadioGroup,
  ScrollArea,
  toastManager,
} from "#/ui/index";
import {
  applySaveIntent,
  defaultPinForm,
  saveArtifactInput,
  suggestTileSize,
} from "./studio_model";

/**
 * 一键添加到看板: saves the current exploration card (auto-matching pins & visibility to the
 * chosen board's preset) and pins it directly onto an existing or newly created board.
 */
export function PinToBoardDialog({
  payload,
  open,
  onOpenChange,
  onPinned,
  onOpenBoard,
}: {
  payload: CrystalBoxPayload;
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
          />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}

function PinToBoardForm({
  payload,
  onDone,
  onOpenBoard,
}: {
  payload: CrystalBoxPayload;
  onDone: (boardId: string) => void;
  onOpenBoard?: (boardId: string) => void;
}): ReactElement {
  const fieldId = useId();
  const queryClient = useQueryClient();
  const boards = useQuery(boardsQueryOptions({ scope: "mine" }));
  const saveArtifact = useSaveArtifactMutation();
  const createBoard = useCreateBoardMutation();
  const updateBoard = useUpdateBoardMutation();

  const editableBoards = useMemo(
    () => (boards.data ?? []).filter((b) => b.owner === "self" && !b.archived),
    [boards.data],
  );

  const [title, setTitle] = useState(payload.title);
  const [mode, setMode] = useState<"existing" | "new">("existing");
  const [selectedBoardId, setSelectedBoardId] = useState<string>("");
  const [newBoardTitle, setNewBoardTitle] = useState("");
  const [newBoardPreset, setNewBoardPreset] = useState<BoardPreset>("dashboard");
  const [newBoardVisibility, setNewBoardVisibility] = useState<BoardVisibility>("private");
  const [intentOverride, setIntentOverride] = useState<"live" | "snapshot" | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const effectiveMode =
    mode === "existing" && boards.data && editableBoards.length === 0 ? "new" : mode;
  const activeBoard =
    effectiveMode === "existing"
      ? (editableBoards.find((b) => b.id === selectedBoardId) ?? editableBoards[0])
      : undefined;
  const targetPreset: BoardPreset =
    effectiveMode === "new" ? newBoardPreset : (activeBoard?.preset ?? "dashboard");
  const targetShared =
    effectiveMode === "new"
      ? newBoardVisibility === "shared"
      : activeBoard?.visibility === "shared";
  const intent: "live" | "snapshot" =
    targetPreset === "report" ? "snapshot" : (intentOverride ?? "live");

  const pending = saveArtifact.isPending || createBoard.isPending || updateBoard.isPending;
  const canSubmit =
    Boolean(title.trim()) &&
    (effectiveMode === "new" ? Boolean(newBoardTitle.trim()) : Boolean(activeBoard)) &&
    !pending;

  async function handleSubmit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (!canSubmit) return;
    setSubmitError(null);
    try {
      const pinForm = applySaveIntent(
        {
          ...defaultPinForm(payload),
          title: title.trim(),
          visibility: targetShared ? "shared" : "private",
        },
        intent,
        payload,
      );
      const artifact = await saveArtifact.mutateAsync(saveArtifactInput(payload.run_id, pinForm));
      const tileSize = suggestTileSize(payload);

      if (effectiveMode === "new") {
        const created = await createBoard.mutateAsync({
          title: newBoardTitle.trim(),
          preset: newBoardPreset,
          visibility: newBoardVisibility,
        });
        await updateBoard.mutateAsync({
          id: created.id,
          patch: {
            tiles: [
              {
                kind: "artifact",
                artifact_id: artifact.id,
                layout: { x: 0, y: 0, ...tileSize },
              },
            ],
          },
        });
        toastManager.add({
          type: "success",
          title: `已添加到新看板「${created.title}」`,
          ...(onOpenBoard && {
            actionProps: { children: "查看看板", onClick: () => onOpenBoard(created.id) },
          }),
        });
        onDone(created.id);
        return;
      }

      if (!activeBoard) return;
      const fullBoard = await queryClient.fetchQuery(boardQueryOptions(activeBoard.id));
      const existingTiles = toTileInputs(fullBoard.tiles);
      await updateBoard.mutateAsync({
        id: activeBoard.id,
        patch: {
          revision: fullBoard.revision,
          tiles: [
            ...existingTiles,
            {
              kind: "artifact",
              artifact_id: artifact.id,
              layout: nextTileLayout(fullBoard.tiles, tileSize),
            },
          ],
        },
      });
      toastManager.add({
        type: "success",
        title: `已添加到看板「${activeBoard.title}」`,
        ...(onOpenBoard && {
          actionProps: { children: "查看看板", onClick: () => onOpenBoard(activeBoard.id) },
        }),
      });
      onDone(activeBoard.id);
    } catch (error) {
      setSubmitError(errorText(error) ?? "添加到看板失败");
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>添加到看板</DialogTitle>
        <DialogDescription>
          将当前分析保存并直接放入看板，系统会自动匹配目标看板的更新方式与共享范围。
        </DialogDescription>
      </DialogHeader>
      <Form className="contents" onSubmit={(event) => void handleSubmit(event)}>
        <DialogPanel className="grid gap-4">
          {submitError ? (
            <Alert variant="error">
              <AlertTitle>{submitError}</AlertTitle>
            </Alert>
          ) : null}

          <Field>
            <FieldLabel htmlFor={`${fieldId}-title`}>视图标题</FieldLabel>
            <Input
              id={`${fieldId}-title`}
              maxLength={200}
              onChange={(event) => setTitle(event.target.value)}
              value={title}
            />
          </Field>

          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-book text-primary text-xs">目标看板</span>
              {editableBoards.length > 0 ? (
                <Button
                  onClick={() => setMode((cur) => (cur === "existing" ? "new" : "existing"))}
                  size="xs"
                  variant="tertiary"
                >
                  {effectiveMode === "existing" ? (
                    <>
                      <PlusIcon aria-hidden="true" />
                      新建看板
                    </>
                  ) : (
                    "选择已有看板"
                  )}
                </Button>
              ) : null}
            </div>

            {boards.isPending ? (
              <LoadingMark className="py-6" />
            ) : effectiveMode === "existing" ? (
              <ScrollArea className="max-h-52" scrollFade>
                <div className="flex flex-col gap-1.5 pr-1">
                  {editableBoards.map((board) => {
                    const selected = activeBoard?.id === board.id;
                    return (
                      <button
                        aria-pressed={selected}
                        className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left transition-colors pa-focus ${
                          selected
                            ? "border-interactive-base bg-surface-secondary"
                            : "border-trans-10 hover:bg-trans-5"
                        }`}
                        key={board.id}
                        onClick={() => setSelectedBoardId(board.id)}
                        type="button"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <LayoutDashboardIcon
                            aria-hidden="true"
                            className="size-3.5 shrink-0 text-secondary"
                          />
                          <span className="truncate font-book text-primary text-xs">
                            {board.title}
                          </span>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <Badge variant={board.preset === "report" ? "success" : "neutral"}>
                            {PRESET_LABELS[board.preset]}
                          </Badge>
                          {board.visibility === "shared" ? <Badge>共享</Badge> : null}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </ScrollArea>
            ) : (
              <div className="grid gap-3 rounded-lg border border-trans-10 bg-surface-secondary p-3">
                <Field>
                  <FieldLabel htmlFor={`${fieldId}-board-title`}>新看板名称</FieldLabel>
                  <Input
                    id={`${fieldId}-board-title`}
                    maxLength={200}
                    onChange={(event) => setNewBoardTitle(event.target.value)}
                    placeholder="如：月度人力经营看板"
                    value={newBoardTitle}
                  />
                </Field>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="flex flex-col gap-1">
                    <span className="font-book text-2xs text-secondary">看板类型</span>
                    <RadioGroup<BoardPreset>
                      layout="wrap"
                      onValueChange={setNewBoardPreset}
                      value={newBoardPreset}
                    >
                      <RadioField label={PRESET_LABELS.dashboard} value="dashboard" />
                      <RadioField label={PRESET_LABELS.report} value="report" />
                    </RadioGroup>
                  </div>
                  <div className="flex flex-col gap-1">
                    <span className="font-book text-2xs text-secondary">可见范围</span>
                    <RadioGroup<BoardVisibility>
                      layout="wrap"
                      onValueChange={setNewBoardVisibility}
                      value={newBoardVisibility}
                    >
                      <RadioField label="仅自己" value="private" />
                      <RadioField label="团队共享" value="shared" />
                    </RadioGroup>
                  </div>
                </div>
              </div>
            )}
          </div>

          <div className="flex flex-col gap-2">
            <span className="font-book text-primary text-xs">视图更新方式</span>
            {targetPreset === "report" ? (
              <p className="rounded-lg bg-surface-secondary px-3 py-2 text-2xs text-secondary leading-5">
                定稿汇报看板将自动以 <strong>定格快照</strong>{" "}
                保存（锁定当前口径、数据版本与观察时点），确保后续打开数字完全复现。
              </p>
            ) : (
              <div className="grid gap-2 sm:grid-cols-2">
                <button
                  aria-pressed={intent === "live"}
                  className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-left text-xs transition-colors pa-focus ${
                    intent === "live"
                      ? "border-interactive-base bg-surface-secondary font-book text-primary"
                      : "border-trans-10 text-secondary hover:bg-trans-5"
                  }`}
                  onClick={() => setIntentOverride("live")}
                  type="button"
                >
                  <RefreshCwIcon aria-hidden="true" className="size-3.5 shrink-0" />
                  <span>动态追踪（随每月更新）</span>
                </button>
                <button
                  aria-pressed={intent === "snapshot"}
                  className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-left text-xs transition-colors pa-focus ${
                    intent === "snapshot"
                      ? "border-interactive-base bg-surface-secondary font-book text-primary"
                      : "border-trans-10 text-secondary hover:bg-trans-5"
                  }`}
                  onClick={() => setIntentOverride("snapshot")}
                  type="button"
                >
                  <LockIcon aria-hidden="true" className="size-3.5 shrink-0" />
                  <span>定格快照（锁定当前结果）</span>
                </button>
              </div>
            )}
            {targetShared ? (
              <p className="text-2xs text-tertiary">
                目标看板为团队共享，该视图将自动设为团队共享（每位成员仍按自身数据权限查看）。
              </p>
            ) : null}
          </div>
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button variant="tertiary" />}>取消</DialogClose>
          <Button disabled={!canSubmit} loading={pending} type="submit" variant="primary">
            确认添加
          </Button>
        </DialogFooter>
      </Form>
    </>
  );
}
