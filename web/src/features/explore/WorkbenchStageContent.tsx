import {
  type CompiledView,
  type DrilldownTarget,
  LoadingMark,
  ViewRenderer,
} from "@pa/result-view";
import type {
  CatalogDto,
  Diagnostic,
  Presentation,
  QueryRunResponseDto,
  ReportDto,
  TimeSpec,
  Wave,
} from "@pa/semantic";
import { RefreshCwIcon, SlidersHorizontalIcon, TableIcon } from "lucide-react";
import type * as React from "react";
import { cn } from "#/lib/cn";
import { Alert, AlertAction, AlertDescription, Button, EditableText, EmptyPanel } from "#/ui/index";
import { ChartStage, ChartStageHeading } from "./ChartStage";
import { canonicalSerialize, type WorkbenchDraft } from "./draft";
import { WorkbenchFooter } from "./WorkbenchFooter";

function StageEmpty({
  report,
  diagnostics,
  inspectorOpen,
  onOpenInspector,
}: {
  report: ReportDto | undefined;
  diagnostics: readonly Diagnostic[];
  inspectorOpen: boolean;
  onOpenInspector: () => void;
}): React.ReactElement {
  const archived = Boolean(report?.archived_at);
  const noColumns = diagnostics[0]?.code === "empty_columns";
  return (
    <EmptyPanel
      action={
        !archived && !inspectorOpen ? (
          <Button onClick={onOpenInspector} variant="secondary">
            <SlidersHorizontalIcon aria-hidden="true" />
            打开配置栏
          </Button>
        ) : undefined
      }
      className="flex-1"
      description={
        archived
          ? "恢复该报告后会重新显示结果。"
          : noColumns
            ? "在右侧配置栏添加指标，结果会随配置自动更新。"
            : diagnostics[0]?.message
      }
      icon={<TableIcon />}
      text={archived ? "此报告已归档" : noColumns ? "添加指标开始探索" : "补全配置后显示结果"}
    />
  );
}

export function WorkbenchStageContent({
  catalog,
  draft,
  report,
  run,
  compiledView,
  waves,
  periodLabel,
  canEdit,
  canAuthor,
  conflictActive,
  runError,
  isRunning,
  stale,
  diagnostics,
  inspectorOpen,
  onChangeDraftName,
  onChangePresentation,
  onChangeTime,
  onRetryRun,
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
  periodLabel: string;
  canEdit: boolean;
  canAuthor: boolean;
  conflictActive: boolean;
  runError: string | null;
  isRunning: boolean;
  stale: boolean;
  diagnostics: readonly Diagnostic[];
  inspectorOpen: boolean;
  onChangeDraftName: (name: string) => void;
  onChangePresentation: (presentation: Presentation) => void;
  onChangeTime: (time: TimeSpec) => void;
  onRetryRun: () => void;
  onReloadLatest: () => void;
  onOpenSaveAs: () => void;
  onDrilldown: (target: DrilldownTarget) => void;
  onOpenInspector: () => void;
}): React.ReactElement {
  const blocked = Boolean(report?.archived_at) || diagnostics.length > 0;

  const fallbackActions =
    compiledView?.fallbackReason && draft.presentation.type !== "table" ? (
      <Button onClick={() => onChangePresentation({ type: "table" })} size="xs" variant="secondary">
        采用表格
      </Button>
    ) : undefined;

  let body: React.ReactNode;
  if (blocked) {
    body = (
      <StageEmpty
        diagnostics={diagnostics}
        inspectorOpen={inspectorOpen}
        onOpenInspector={onOpenInspector}
        report={report}
      />
    );
  } else if (runError) {
    body = (
      <Alert className="shrink-0" variant="error">
        <AlertDescription>{runError}</AlertDescription>
        <AlertAction>
          <Button loading={isRunning} onClick={onRetryRun} size="xs" variant="secondary">
            <RefreshCwIcon aria-hidden="true" />
            重试
          </Button>
        </AlertAction>
      </Alert>
    );
  } else if (compiledView) {
    body = (
      <div
        aria-busy={stale || undefined}
        className={cn(
          "flex min-h-0 flex-1 flex-col transition-opacity duration-300",
          stale && "opacity-50",
        )}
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
          onDrilldown={stale ? undefined : onDrilldown}
          scene="page"
        />
      </div>
    );
  } else {
    body = (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center">
        <LoadingMark label="正在查询" />
      </div>
    );
  }

  return (
    <ChartStage
      footer={
        <WorkbenchFooter
          catalog={catalog}
          onChangeTime={onChangeTime}
          query={draft.query}
          waves={waves}
        />
      }
      heading={
        <ChartStageHeading
          subtitle={periodLabel}
          title={
            canEdit ? (
              <EditableText
                aria-label="报告名称"
                className="-m-[5px] block w-[calc(100%+10px)]"
                maxLength={120}
                onValueChange={onChangeDraftName}
                value={draft.name}
              />
            ) : (
              draft.name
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
            <AlertDescription>此报告已被他人更新，你的修改已保留在当前草稿中。</AlertDescription>
            <AlertAction>
              <Button onClick={onReloadLatest} size="xs" variant="secondary">
                <RefreshCwIcon aria-hidden="true" />
                重新载入最新版本
              </Button>
              {canAuthor ? (
                <Button onClick={onOpenSaveAs} size="xs" variant="tertiary">
                  另存为新报告
                </Button>
              ) : null}
            </AlertAction>
          </Alert>
        ) : null}
        {body}
      </div>
    </ChartStage>
  );
}
