import { LoadingMark } from "@pa/result-view";
import type { BoardDto, PrincipalDto } from "@pa/semantic";
import { useQuery } from "@tanstack/react-query";
import { LayoutDashboardIcon, PlusIcon } from "lucide-react";
import type * as React from "react";
import { useMemo, useState } from "react";
import { canEditAsset } from "#/features/explore/draft";
import { getErrorMessage, isConflictError } from "#/lib/errors";
import { usePublicationConsent } from "#/ui/kit/publication_consent";
import { boardsQueryOptions, useAddReportToBoardMutation, useCreateBoardMutation } from "#/queries";
import {
  Alert,
  AlertDescription,
  Button,
  Dialog,
  DialogClose,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  EmptyPanel,
  Input,
  ListControlSearch,
  toastManager,
} from "#/ui/index";

type AddToBoardDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onReportPublished?: () => void;
  reportId: string;
  reportName?: string;
  principal: PrincipalDto | null | undefined;
};

export function AddToBoardDialog(props: AddToBoardDialogProps): React.ReactElement | null {
  return props.open ? <AddToBoardSession key={props.reportId} {...props} /> : null;
}

function AddToBoardSession({
  open,
  onOpenChange,
  onReportPublished,
  reportId,
  reportName,
  principal,
}: AddToBoardDialogProps): React.ReactElement {
  const [search, setSearch] = useState("");
  const [creating, setCreating] = useState(false);
  const [newBoardName, setNewBoardName] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [activeBoardId, setActiveBoardId] = useState<string | null>(null);

  const withConsent = usePublicationConsent();
  const boardsQuery = useQuery(boardsQueryOptions({ scope: "all" }));
  const addReport = useAddReportToBoardMutation();
  const createBoard = useCreateBoardMutation();

  const editableBoards = useMemo(() => {
    const all = boardsQuery.data ?? [];
    const q = search.trim().toLowerCase();
    return all.filter((board) => {
      if (board.archived_at) return false;
      if (!canEditAsset(board, principal)) return false;
      if (q && !board.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [boardsQuery.data, principal, search]);

  const addToBoard = (board: BoardDto, created = false) =>
    withConsent(
      "add",
      async (consent) => {
        setErrorMessage(null);
        setActiveBoardId(board.id);
        try {
          const result = await addReport.mutateAsync({
            id: board.id,
            report_id: reportId,
            if_revision: board.revision,
            publish_private_reports: consent,
          });
          toastManager.add({
            type: "success",
            title: created
              ? `已新建看板「${board.name}」并添加报告`
              : result.added
                ? `已添加到看板「${board.name}」`
                : `报告已在看板「${board.name}」中`,
          });
          if (result.added && consent?.some((report) => report.id === reportId))
            onReportPublished?.();
          onOpenChange(false);
        } finally {
          setActiveBoardId(null);
        }
      },
      async (reason) => {
        if (isConflictError(reason)) {
          await boardsQuery.refetch();
          setErrorMessage(`看板「${board.name}」已被更新，已刷新列表，请再次点击添加。`);
        } else {
          setErrorMessage(getErrorMessage(reason, "添加到看板失败"));
        }
      },
    );

  const createAndAdd = async () => {
    const trimmed = newBoardName.trim();
    if (!trimmed) return;
    setErrorMessage(null);
    try {
      const board = await createBoard.mutateAsync({ name: trimmed, visibility: "private" });
      await addToBoard(board, true);
    } catch (reason: unknown) {
      setErrorMessage(getErrorMessage(reason, "新建看板并添加失败"));
    }
  };

  const busy = addReport.isPending || createBoard.isPending;

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>{reportName ? `添加到看板 · ${reportName}` : "添加到看板"}</DialogTitle>
        </DialogHeader>
        <DialogPanel className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <ListControlSearch
              aria-label="搜索看板"
              onValueChange={setSearch}
              placeholder="搜索可编辑的看板"
              value={search}
            />
            <Button
              disabled={busy}
              onClick={() => setCreating((prev) => !prev)}
              size="compact"
              variant="subtle"
            >
              <PlusIcon aria-hidden="true" className="size-3.5" />
              新建看板
            </Button>
          </div>

          {creating ? (
            <div className="flex items-center gap-2 rounded-lg border border-pa-line bg-pa-wash p-2.5">
              <Input
                aria-label="新看板名称"
                maxLength={100}
                onChange={(event) => setNewBoardName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void createAndAdd();
                  }
                }}
                placeholder="输入新看板名称"
                size="sm"
                value={newBoardName}
              />
              <Button
                disabled={!newBoardName.trim() || busy}
                loading={createBoard.isPending}
                onClick={() => void createAndAdd()}
                size="default"
                variant="filled"
              >
                创建并添加
              </Button>
            </div>
          ) : null}

          {errorMessage || boardsQuery.error ? (
            <Alert variant="error">
              <AlertDescription>
                {errorMessage ?? getErrorMessage(boardsQuery.error, "加载看板列表失败")}
              </AlertDescription>
            </Alert>
          ) : null}

          {boardsQuery.isPending ? (
            <div className="py-8">
              <LoadingMark label="正在加载看板" size="small" />
            </div>
          ) : editableBoards.length === 0 ? (
            <EmptyPanel
              description="点击上方「新建看板」可立即创建并加入此报告。"
              icon={<LayoutDashboardIcon />}
              text={search.trim() ? "没有匹配的看板" : "暂无可编辑的看板"}
            />
          ) : (
            <div className="flex max-h-64 flex-col gap-1 overflow-y-auto">
              {editableBoards.map((board) => {
                const alreadyIn = board.tiles.some(
                  (tile) => tile.type === "report" && tile.report_id === reportId,
                );
                return (
                  <button
                    className="pa-focus flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border border-pa-line px-3 py-2.5 text-left transition-colors hover:bg-pa-surface disabled:cursor-not-allowed disabled:opacity-60"
                    disabled={busy || alreadyIn}
                    key={board.id}
                    onClick={() => void addToBoard(board)}
                    type="button"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <LayoutDashboardIcon
                        aria-hidden="true"
                        className="size-4 shrink-0 text-pa-muted"
                      />
                      <span className="truncate font-medium text-pa-fg text-sm">{board.name}</span>
                    </span>
                    <span className="shrink-0 text-pa-muted text-xs">
                      {activeBoardId === board.id ? "正在添加…" : alreadyIn ? "已在看板中" : "添加"}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button variant="subtle" />}>关闭</DialogClose>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
