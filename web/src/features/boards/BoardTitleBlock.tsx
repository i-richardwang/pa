import type { BoardDto } from "@pa/semantic";
import { RefreshCwIcon } from "lucide-react";
import type { ReactElement } from "react";
import { cn } from "#/lib/cn";
import { Alert, AlertAction, AlertDescription, AlertTitle, Button, EditableText } from "#/ui/index";
import type { BoardDraftState } from "./board_draft";
import { BOARD_COLUMN } from "./board_layout";

export function BoardTitleBlock({
  board,
  draft,
  editing,
  isArchived,
  saveError,
  conflictDetected,
  onNameChange,
  onReloadLatest,
}: {
  board: BoardDto;
  draft: BoardDraftState | null;
  editing: boolean;
  isArchived: boolean;
  saveError: string | null;
  conflictDetected: boolean;
  onNameChange: (name: string) => void;
  onReloadLatest: () => void;
}): ReactElement {
  return (
    <header
      className={cn(BOARD_COLUMN, "mt-4 mb-2 px-6 md:mt-0 md:pt-12")}
      data-slot="board-title-block"
    >
      <div className="font-medium text-3xl text-primary leading-tight md:text-4xl">
        {editing && draft ? (
          <EditableText
            aria-label="看板名称"
            maxLength={100}
            onValueChange={onNameChange}
            placeholder="输入看板名称"
            value={draft.name}
            variant="bare"
          />
        ) : (
          <h1 className="break-words pb-1">{board.name}</h1>
        )}
      </div>

      {isArchived || saveError ? (
        <div className="mt-4 flex flex-col gap-3">
          {isArchived ? (
            <Alert variant="warning">
              <AlertTitle>此看板已归档</AlertTitle>
              <AlertDescription>恢复后可重新查看数据或继续编辑。</AlertDescription>
            </Alert>
          ) : null}

          {saveError ? (
            <Alert variant="error">
              <AlertTitle>
                {conflictDetected ? "看板版本冲突（已被其他人更新）" : "保存失败"}
              </AlertTitle>
              <AlertDescription>{saveError}</AlertDescription>
              {conflictDetected ? (
                <AlertAction>
                  <Button onClick={onReloadLatest} size="xs" variant="secondary">
                    <RefreshCwIcon aria-hidden="true" />
                    重新载入最新版本
                  </Button>
                </AlertAction>
              ) : null}
            </Alert>
          ) : null}
        </div>
      ) : null}
    </header>
  );
}
