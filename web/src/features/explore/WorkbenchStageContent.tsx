import { orgSelectionLabels } from "#/lib/org_labels";
import {
  type CompiledView,
  type DrilldownTarget,
  LoadingMark,
  PageFooterBand,
  ScopeBadge,
  type ViewActions,
  ViewPageFooter,
  ViewRenderer,
} from "@pa/result-view";
import type {
  CatalogDto,
  Presentation,
  QueryRunResponseDto,
  ReportDto,
  TimeSpec,
  Wave,
} from "@pa/semantic";
import { PlayIcon, RefreshCwIcon, SlidersHorizontalIcon, TableIcon, XIcon } from "lucide-react";
import type * as React from "react";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  EditableText,
  EmptyPanel,
  Tooltip,
  TooltipPopup,
  TooltipTrigger,
} from "#/ui/index";
import { ChartStage, ChartStageHeading } from "./ChartStage";
import { canonicalSerialize, VISIBILITY_LABELS, type WorkbenchDraft } from "./draft";
import { TimeBar } from "./TimeBar";

export function WorkbenchStageContent({
  catalog,
  draft,
  report,
  run,
  compiledView,
  waves,
  timeSummaryText,
  canEdit,
  canAuthor,
  dirty,
  stale,
  conflictActive,
  runError,
  isRunning,
  hasDiagnostics,
  firstDiagnostic,
  inspectorOpen,
  viewActions,
  onChangeDraftName,
  onChangePresentation,
  onChangeTime,
  onClearOrgFilter,
  onRunQuery,
  onReloadLatest,
  onOpenSaveAs,
  onDrilldown,
  onOpenInspector,
}: {
  catalog: CatalogDto;
  draft: WorkbenchDraft;
  report: ReportDto | undefined;
  run: QueryRunResponseDto | undefined;
  compiledView: CompiledView | null;
  waves: readonly Wave[] | undefined;
  timeSummaryText: string;
  canEdit: boolean;
  canAuthor: boolean;
  dirty: boolean;
  stale: boolean;
  conflictActive: boolean;
  runError: string | null;
  isRunning: boolean;
  hasDiagnostics: boolean;
  firstDiagnostic: string | undefined;
  inspectorOpen: boolean;
  viewActions: ViewActions;
  onChangeDraftName: (name: string) => void;
  onChangePresentation: (presentation: Presentation) => void;
  onChangeTime: (time: TimeSpec) => void;
  onClearOrgFilter: () => void;
  onRunQuery: () => void;
  onReloadLatest: () => void;
  onOpenSaveAs: () => void;
  onDrilldown: (target: DrilldownTarget) => void;
  onOpenInspector: () => void;
}): React.ReactElement {
  const orgFilter = draft.query.org_filter;
  const orgScope = orgSelectionLabels(orgFilter, catalog.org_directory, () => "未列出的部门").join(
    "、",
  );

  const timeBarNode = (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <TimeBar
        anchor={catalog.as_of_month}
        catalog={catalog}
        onChange={onChangeTime}
        query={draft.query}
        value={draft.query.time}
        waves={waves}
      />
      {!inspectorOpen ? (
        <Tooltip disableHoverablePopup>
          <TooltipTrigger render={<span className="inline-flex" />}>
            <Button
              disabled={isRunning || hasDiagnostics}
              loading={isRunning}
              onClick={onRunQuery}
              size="default"
              variant="filled"
            >
              <PlayIcon aria-hidden="true" />
              运行查询
            </Button>
          </TooltipTrigger>
          {firstDiagnostic ? <TooltipPopup>{firstDiagnostic}</TooltipPopup> : null}
        </Tooltip>
      ) : null}
    </div>
  );

  const footer =
    run && compiledView ? (
      <ViewPageFooter
        actions={viewActions}
        compiled={compiledView}
        leading={
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {timeBarNode}
            <ScopeBadge compiled={compiledView} />
          </div>
        }
      />
    ) : (
      <PageFooterBand leading={timeBarNode} />
    );

  const fallbackActions =
    compiledView?.fallbackReason && draft.presentation.type !== "table" ? (
      <Button
        onClick={() => onChangePresentation({ type: "table" })}
        size="compact"
        variant="default"
      >
        采用表格
      </Button>
    ) : undefined;

  return (
    <ChartStage
      footer={footer}
      heading={
        <ChartStageHeading
          sub={
            <>
              <span className="truncate">{timeSummaryText}</span>
              {report ? <Badge>v{report.revision}</Badge> : <Badge>探索草稿</Badge>}
              <Badge>{VISIBILITY_LABELS[draft.visibility]}</Badge>
              {orgFilter && orgScope ? (
                <Badge
                  className="max-w-full min-w-0"
                  render={<button type="button" />}
                  aria-label={`清除组织筛选：${orgScope}`}
                  title={`清除组织筛选：${orgScope}`}
                  onClick={onClearOrgFilter}
                >
                  <span className="truncate">组织范围：{orgScope}</span>
                  <XIcon aria-hidden="true" />
                </Badge>
              ) : null}
              {draft.is_official ? <Badge variant="success">官方推荐</Badge> : null}
              {report?.archived_at ? <Badge variant="warning">已归档</Badge> : null}
              {dirty ? <Badge variant="warning">有未保存改动</Badge> : null}
              {stale ? <Badge variant="warning">条件已变更</Badge> : null}
            </>
          }
          title={
            canEdit ? (
              <EditableText
                aria-label="报告名称"
                className="-ml-1 w-[calc(100%+0.5rem)] font-semibold"
                maxLength={120}
                onValueChange={onChangeDraftName}
                value={draft.name}
              />
            ) : (
              <span>{draft.name}</span>
            )
          }
        />
      }
    >
      <div
        className="relative flex min-h-0 flex-1 flex-col overflow-hidden"
        data-slot="workbench-stage"
      >
        {conflictActive ? (
          <Alert className="mb-3 shrink-0" variant="error">
            <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
              <span>此报告已被他人更新，你的修改已保留在当前草稿中。</span>
              <div className="flex items-center gap-2">
                <Button onClick={onReloadLatest} size="compact" variant="default">
                  <RefreshCwIcon aria-hidden="true" className="size-3.5" />
                  重新载入最新版本
                </Button>
                {canAuthor ? (
                  <Button onClick={onOpenSaveAs} size="compact" variant="subtle">
                    另存为新报告
                  </Button>
                ) : null}
              </div>
            </AlertDescription>
          </Alert>
        ) : null}

        {stale ? (
          <Alert className="mb-3 shrink-0" variant="warning">
            <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
              <span>查询条件已修改，当前展示的是上次运行结果；运行更新后才可下钻构成记录。</span>
              <Button
                disabled={isRunning || hasDiagnostics}
                loading={isRunning}
                onClick={onRunQuery}
                size="compact"
                variant="filled"
              >
                <PlayIcon aria-hidden="true" className="size-3.5" />
                立即运行
              </Button>
            </AlertDescription>
          </Alert>
        ) : null}

        {runError ? (
          <Alert className="mb-3 shrink-0" variant="error">
            <AlertDescription>{runError}</AlertDescription>
          </Alert>
        ) : null}

        {isRunning && !run ? (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center">
            <LoadingMark label="正在运行查询" />
          </div>
        ) : compiledView ? (
          <div
            className={
              isRunning
                ? "flex min-h-0 flex-1 flex-col opacity-60 transition-opacity"
                : "flex min-h-0 flex-1 flex-col"
            }
          >
            <ViewRenderer
              compiled={compiledView}
              fallbackActions={fallbackActions}
              fallbackReason={
                run?.presentation_fallback &&
                canonicalSerialize(draft.presentation) === canonicalSerialize(run.presentation)
                  ? run.presentation_fallback.reason
                  : undefined
              }
              onDrilldown={onDrilldown}
              scene="page"
            />
          </div>
        ) : (
          <EmptyPanel
            action={
              !inspectorOpen ? (
                <Button onClick={onOpenInspector} variant="default">
                  <SlidersHorizontalIcon aria-hidden="true" />
                  打开配置栏
                </Button>
              ) : undefined
            }
            className="flex-1"
            description={
              report?.archived_at
                ? "恢复该报告后可重新运行查询。"
                : "在右侧配置栏中添加指标、分组或筛选条件，再点击「运行查询」查看结果。"
            }
            icon={<TableIcon />}
            text={report?.archived_at ? "此报告已归档" : "选择指标后运行查询"}
          />
        )}
      </div>
    </ChartStage>
  );
}
