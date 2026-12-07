import { Link } from "@tanstack/react-router";
import { type DrilldownTarget, toDrillCell, ViewRenderer, type ViewState } from "@pa/result-view";
import type { BoardTileDto, TimeSpec } from "@pa/semantic";
import type { BoardOrgOverride } from "#/lib/board_org_override";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CompassIcon,
  DownloadIcon,
  EllipsisIcon,
  ExternalLinkIcon,
  Trash2Icon,
} from "lucide-react";
import type { ReactElement } from "react";
import { errorText, normalizeAppError } from "#/lib/errors";
import { boardTileRunQueryOptions, useCreateExportTicketMutation } from "#/queries";
import {
  Badge,
  Button,
  Menu,
  MenuItem,
  MenuLinkItem,
  MenuPopup,
  MenuTrigger,
  PopupSection,
  toastMutationFailure,
  Tooltip,
  TooltipPopup,
  TooltipTrigger,
} from "#/ui/index";
import type { BoardRecordRequest } from "./BoardRecordSheet";
import { TileShell, tileActionTriggerClass } from "./TileShell";

type ReportTileData = Extract<BoardTileDto, { type: "report" }> & { id: string };

type ReportTileProps = {
  boardId: string;
  boardRevision: number;
  boardArchived: boolean;
  tile: ReportTileData;
  persisted: boolean;
  editing: boolean;
  timeOverride: TimeSpec | null;
  orgOverride: BoardOrgOverride;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onRemove?: () => void;
  onDrilldown: (request: BoardRecordRequest) => void;
};

export function ReportTile({
  boardId,
  boardRevision,
  boardArchived,
  tile,
  persisted,
  editing,
  timeOverride,
  orgOverride,
  canMoveUp,
  canMoveDown,
  onMoveUp,
  onMoveDown,
  onRemove,
  onDrilldown,
}: ReportTileProps): ReactElement {
  const unavailableByMeta = tile.available === false;
  const exportMutation = useCreateExportTicketMutation();

  const tileQuery = useQuery(
    boardTileRunQueryOptions({
      boardId,
      boardRevision,
      persisted,
      reportId: tile.report_id,
      timeOverride,
      orgOverride,
      enabled: !unavailableByMeta && !boardArchived,
    }),
  );

  const run = tileQuery.data ?? null;
  const normalizedError = tileQuery.error ? normalizeAppError(tileQuery.error) : null;
  const unavailableByError =
    normalizedError !== null && (normalizedError.status === 403 || normalizedError.status === 404);

  const unavailable = unavailableByMeta || unavailableByError;
  const titleText = tile.name ?? run?.structure_title ?? "报告";
  const timeOverrideLabel =
    run?.time_override_status === "partial"
      ? "部分列使用固定期间"
      : run?.time_override_status === "ignored"
        ? "使用报告固定期间"
        : null;
  const reportHref = `/reports/${encodeURIComponent(tile.report_id)}`;
  async function handleExportCsv(): Promise<void> {
    if (!run || exportMutation.isPending) return;
    try {
      const ticket = await exportMutation.mutateAsync({ runId: run.run_id });
      if (typeof window !== "undefined") {
        window.location.assign(ticket.url);
      }
    } catch (reason) {
      toastMutationFailure("导出失败", reason);
    }
  }

  function handleDrilldown(target: DrilldownTarget): void {
    if (!run || editing) return;
    onDrilldown({
      runId: run.run_id,
      tileName: titleText,
      cell: toDrillCell(target),
      expectedAsOf: run.result.metadata.as_of_month,
    });
  }

  const resolvedState: ViewState = unavailable
    ? "error"
    : boardArchived
      ? "empty"
      : tileQuery.isPending && !run
        ? "loading"
        : tileQuery.error
          ? "error"
          : run && run.result.rows.length > 0
            ? "ready"
            : "empty";

  const unavailableMessage =
    tile.unavailable_reason === "archived" ? "此报告已归档" : "此报告不可用";
  const errorMessage = unavailable ? unavailableMessage : errorText(tileQuery.error);

  const titleNode = (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <span className="truncate">{titleText}</span>
      {timeOverrideLabel ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <Badge
                className="shrink-0"
                data-testid={`tile-${run?.time_override_status}-time`}
                variant="default"
              />
            }
          >
            {timeOverrideLabel}
          </TooltipTrigger>
          <TooltipPopup>
            <p>该报告中具有独立时间约定的指标仍按报告原期间计算，未套用看板全局时间。</p>
          </TooltipPopup>
        </Tooltip>
      ) : null}
    </span>
  );

  const actionsNode = editing ? (
    <>
      <Button
        aria-label="上移瓦片"
        className={tileActionTriggerClass}
        disabled={!canMoveUp}
        onClick={onMoveUp}
        size="icon-xs"
        variant="subtle"
      >
        <ArrowUpIcon aria-hidden="true" />
      </Button>
      <Button
        aria-label="下移瓦片"
        className={tileActionTriggerClass}
        disabled={!canMoveDown}
        onClick={onMoveDown}
        size="icon-xs"
        variant="subtle"
      >
        <ArrowDownIcon aria-hidden="true" />
      </Button>
      <Menu>
        <MenuTrigger
          render={
            <Button
              aria-label="瓦片操作"
              className={tileActionTriggerClass}
              size="icon-xs"
              variant="subtle"
            />
          }
        >
          <EllipsisIcon aria-hidden="true" />
        </MenuTrigger>
        <MenuPopup align="end">
          <MenuItem disabled={!canMoveUp} onClick={onMoveUp}>
            <ArrowUpIcon aria-hidden="true" />
            上移
          </MenuItem>
          <MenuItem disabled={!canMoveDown} onClick={onMoveDown}>
            <ArrowDownIcon aria-hidden="true" />
            下移
          </MenuItem>
          {!unavailable ? (
            <MenuLinkItem href={reportHref}>
              <ExternalLinkIcon aria-hidden="true" />
              打开报告
            </MenuLinkItem>
          ) : null}
          {onRemove ? (
            <PopupSection>
              <MenuItem onClick={onRemove}>
                <Trash2Icon aria-hidden="true" />
                从看板移除
              </MenuItem>
            </PopupSection>
          ) : null}
        </MenuPopup>
      </Menu>
    </>
  ) : !unavailable && !boardArchived ? (
    <>
      <Button
        aria-label="导出 CSV"
        className={tileActionTriggerClass}
        disabled={!run || exportMutation.isPending}
        loading={exportMutation.isPending}
        onClick={() => void handleExportCsv()}
        size="icon-xs"
        variant="subtle"
      >
        <DownloadIcon aria-hidden="true" />
      </Button>
      <Menu>
        <MenuTrigger
          render={
            <Button
              aria-label="瓦片操作"
              className={tileActionTriggerClass}
              size="icon-xs"
              variant="subtle"
            />
          }
        >
          <EllipsisIcon aria-hidden="true" />
        </MenuTrigger>
        <MenuPopup align="end">
          {run ? (
            <MenuLinkItem
              render={<Link to="/explore" search={{ from_run: run.run_id, from_board: boardId }} />}
            >
              <CompassIcon aria-hidden="true" />
              在探索中打开
            </MenuLinkItem>
          ) : null}
          <MenuLinkItem href={reportHref}>
            <ExternalLinkIcon aria-hidden="true" />
            打开报告
          </MenuLinkItem>
          {run ? (
            <MenuItem disabled={exportMutation.isPending} onClick={() => void handleExportCsv()}>
              <DownloadIcon aria-hidden="true" />
              导出 CSV
            </MenuItem>
          ) : null}
        </MenuPopup>
      </Menu>
    </>
  ) : undefined;

  return (
    <TileShell actions={actionsNode} affordance={editing ? "pinned" : "hover"} title={titleNode}>
      <div className="flex min-h-0 flex-1 flex-col" data-dontdrag={editing ? undefined : ""}>
        <ViewRenderer
          emptyMessage={
            boardArchived ? "看板已归档，恢复后可查看数据。" : "当前筛选条件下暂无数据。"
          }
          error={errorMessage}
          loadingLabel="正在加载报告…"
          onDrilldown={!editing && run ? handleDrilldown : undefined}
          fallbackReason={run?.presentation_fallback?.reason}
          presentation={run?.presentation}
          result={run?.result ?? null}
          scene="tile"
          state={resolvedState}
        />
      </div>
    </TileShell>
  );
}
