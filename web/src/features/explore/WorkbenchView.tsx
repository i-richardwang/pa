import { collectCatalogWaves } from "#/lib/catalog_waves";
import { compileView, type DrilldownTarget, type ViewActions } from "@pa/result-view";
import type { CatalogDto, PrincipalDto, QueryRunResponseDto, ReportDto } from "@pa/semantic";
import { useQuery } from "@tanstack/react-query";
import { useBlocker } from "@tanstack/react-router";
import type * as React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getErrorMessage } from "#/lib/errors";
import { useIsMobile } from "#/lib/use-mobile";
import {
  catalogQueryOptions,
  queryRunQueryOptions,
  reportQueryOptions,
  sessionQueryOptions,
} from "#/queries";
import {
  SHELL_PATHS,
  useSetDetailCrumb,
  useSetStageAside,
  useSetTitlebarActions,
  ViewPageError,
  ViewPageLoading,
} from "#/ui/index";
import {
  canAuthorAssets,
  canEditAsset,
  clearDraftOrgFilter,
  isDraftDirty,
  isResultStale,
  setDraftPresentation,
  setDraftTime,
  sharedWavesFor,
  validateDraftFeasibility,
  type WorkbenchDraft,
} from "./draft";
import { summarizeResolvedTime } from "#/ui/kit/time_presentation";
import { useWorkbenchActions } from "./use_workbench_actions";
import {
  buildInitialWorkbenchState,
  buildWorkbenchDetailCrumb,
  type WorkbenchViewProps,
} from "./workbench_helpers";
import { WorkbenchDialogs } from "./WorkbenchDialogs";
import { WorkbenchInspector } from "./WorkbenchInspector";
import { WorkbenchStageContent } from "./WorkbenchStageContent";
import { WorkbenchTitlebarActions } from "./WorkbenchTitlebarActions";

export function WorkbenchView(props: WorkbenchViewProps): React.ReactElement {
  const sessionQuery = useQuery(sessionQueryOptions);
  const catalogQuery = useQuery(catalogQueryOptions);

  const reportId = props.mode === "report" ? props.reportId : undefined;
  const fromRun = props.mode === "explore" ? props.fromRun : undefined;

  const reportQuery = useQuery({
    ...reportQueryOptions(reportId ?? "__none__"),
    enabled: Boolean(reportId),
  });

  const fromRunQuery = useQuery({
    ...queryRunQueryOptions(fromRun ?? "__none__"),
    enabled: Boolean(fromRun),
  });

  if (sessionQuery.error) {
    return <ViewPageError message={getErrorMessage(sessionQuery.error, "无法读取会话状态")} />;
  }
  if (catalogQuery.error) {
    return <ViewPageError message={getErrorMessage(catalogQuery.error, "无法加载数据目录")} />;
  }
  if (reportId && reportQuery.error && !reportQuery.data) {
    return <ViewPageError message={getErrorMessage(reportQuery.error, "无法加载此报告")} />;
  }
  if (fromRun && fromRunQuery.error) {
    return (
      <ViewPageError message={getErrorMessage(fromRunQuery.error, "该查询记录已过期或不可访问")} />
    );
  }

  const principal = sessionQuery.data?.principal;
  const catalog = catalogQuery.data;

  if (
    !principal ||
    !catalog ||
    (reportId && reportQuery.isPending) ||
    (fromRun && fromRunQuery.isPending)
  ) {
    return <ViewPageLoading />;
  }

  if (reportId && !reportQuery.data) {
    return <ViewPageError message="未找到目标报告" />;
  }

  const initialReport = reportId ? reportQuery.data : undefined;
  const initialRun = fromRun ? fromRunQuery.data : undefined;
  const { initialDraft, sessionKey, autoRunOnMount } = buildInitialWorkbenchState({
    props,
    catalog,
    initialReport,
    initialRun,
  });

  return (
    <WorkbenchEditor
      autoRunOnMount={autoRunOnMount}
      catalog={catalog}
      fromBoard={props.mode === "explore" ? props.fromBoard : undefined}
      initialDraft={initialDraft}
      initialReport={initialReport}
      initialRun={initialRun}
      key={sessionKey}
      principal={principal}
    />
  );
}

function WorkbenchEditor({
  catalog,
  principal,
  fromBoard,
  initialDraft,
  initialReport,
  initialRun,
  autoRunOnMount,
}: {
  catalog: CatalogDto;
  principal: PrincipalDto;
  fromBoard?: string;
  initialDraft: WorkbenchDraft;
  initialReport?: ReportDto;
  initialRun?: QueryRunResponseDto;
  autoRunOnMount: boolean;
}): React.ReactElement {
  const isMobile = useIsMobile();

  const [draft, setDraft] = useState<WorkbenchDraft>(initialDraft);
  const [baseline, setBaseline] = useState<WorkbenchDraft>(initialDraft);
  const [report, setReport] = useState<ReportDto | undefined>(initialReport);
  const [run, setRun] = useState<QueryRunResponseDto | undefined>(initialRun);
  const [runError, setRunError] = useState<string | null>(null);
  const [conflictActive, setConflictActive] = useState(false);

  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [inspectorTab, setInspectorTab] = useState<"data" | "style">("data");

  const [saveDialogMode, setSaveDialogMode] = useState<"save" | "save_as" | null>(null);
  const [boardDialogOpen, setBoardDialogOpen] = useState(false);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [notesDialogOpen, setNotesDialogOpen] = useState(false);
  const [drillTarget, setDrillTarget] = useState<DrilldownTarget | null>(null);
  const [shareOrigin, setShareOrigin] = useState("");

  const bypassBlockerRef = useRef(false);

  useEffect(() => {
    setInspectorOpen(!isMobile);
  }, [isMobile]);

  useEffect(() => {
    if (typeof window !== "undefined") {
      setShareOrigin(window.location.origin);
    }
  }, []);

  const canAuthor = canAuthorAssets(principal);
  const canEdit = canEditAsset(report, principal);
  const dirty = useMemo(() => isDraftDirty(draft, baseline), [draft, baseline]);
  const stale = useMemo(() => isResultStale(draft.query, run?.query), [draft.query, run?.query]);
  const diagnostics = useMemo(
    () => validateDraftFeasibility(catalog, draft.query),
    [catalog, draft.query],
  );

  const {
    isRunning,
    isSaving,
    isExporting,
    handleRunQuery,
    handleDiscard,
    handleSaveReport,
    handleOpenSaveAs,
    handleReloadLatest,
    handleReportPublished,
    handleExportCsv,
    handleToggleArchive,
    handleRestoredReport,
    handleSavedReport,
    handleDrilldown,
  } = useWorkbenchActions({
    catalog,
    principal,
    draft,
    baseline,
    report,
    run,
    initialDraft,
    initialReport,
    autoRunOnMount,
    canEdit,
    stale,
    diagnostics,
    bypassBlockerRef,
    setDraft,
    setBaseline,
    setReport,
    setRun,
    setRunError,
    setConflictActive,
    setSaveDialogMode,
    setDrillTarget,
  });

  const blocker = useBlocker({
    shouldBlockFn: () => dirty && !bypassBlockerRef.current,
    enableBeforeUnload: () => dirty && !bypassBlockerRef.current,
    withResolver: true,
  });

  const handleToggleVisibility = useCallback(() => {
    setDraft((prev) => ({
      ...prev,
      visibility: prev.visibility === "shared" ? "private" : "shared",
    }));
  }, []);

  const handleToggleOfficial = useCallback(() => {
    setDraft((prev) => ({ ...prev, is_official: !prev.is_official }));
  }, []);

  const handleOpenBoard = useCallback(() => setBoardDialogOpen(true), []);
  const handleOpenVersions = useCallback(() => setVersionsOpen(true), []);
  const handleOpenInspector = useCallback(() => setInspectorOpen(true), []);
  const handleCloseInspector = useCallback(() => setInspectorOpen(false), []);

  const shareUrl = report
    ? shareOrigin
      ? `${shareOrigin}${SHELL_PATHS.reports}/${encodeURIComponent(report.id)}`
      : `${SHELL_PATHS.reports}/${encodeURIComponent(report.id)}`
    : "";

  const hasReport = Boolean(report);
  const reportName = report?.name;

  useSetDetailCrumb(
    useMemo(
      () =>
        buildWorkbenchDetailCrumb({
          hasReport,
          reportName,
          draftName: draft.name,
        }),
      [draft.name, hasReport, reportName],
    ),
  );

  const hasDiagnostics = diagnostics.length > 0;
  const hasDraftName = Boolean(draft.name.trim());
  const hasRun = Boolean(run);
  const isAdmin = principal.role === "admin";

  useSetTitlebarActions(
    useMemo(
      () => (
        <WorkbenchTitlebarActions
          canAuthor={canAuthor}
          canEdit={canEdit}
          dirty={dirty}
          fromBoard={fromBoard}
          hasDiagnostics={hasDiagnostics}
          hasDraftName={hasDraftName}
          hasRun={hasRun}
          inspectorOpen={inspectorOpen}
          isAdmin={isAdmin}
          isExporting={isExporting}
          isOfficial={draft.is_official}
          isRunning={isRunning}
          isSaving={isSaving}
          onDiscard={handleDiscard}
          onExportCsv={() => void handleExportCsv()}
          onOpenBoard={handleOpenBoard}
          onOpenInspector={handleOpenInspector}
          onOpenSaveAs={handleOpenSaveAs}
          onOpenVersions={handleOpenVersions}
          onSave={() => void handleSaveReport()}
          onToggleArchive={() => void handleToggleArchive()}
          onToggleOfficial={handleToggleOfficial}
          onToggleVisibility={handleToggleVisibility}
          report={report}
          shareUrl={shareUrl}
          visibility={draft.visibility}
        />
      ),
      [
        canAuthor,
        canEdit,
        dirty,
        draft.is_official,
        draft.visibility,
        fromBoard,
        handleDiscard,
        handleExportCsv,
        handleOpenBoard,
        handleOpenInspector,
        handleOpenSaveAs,
        handleOpenVersions,
        handleSaveReport,
        handleToggleArchive,
        handleToggleOfficial,
        handleToggleVisibility,
        hasDiagnostics,
        hasDraftName,
        hasRun,
        inspectorOpen,
        isAdmin,
        isExporting,
        isRunning,
        isSaving,
        report,
        shareUrl,
      ],
    ),
  );

  const firstDiagnostic = diagnostics[0]?.message;

  const compiledView = useMemo(
    () => (run ? compileView(run.result, draft.presentation, { title: draft.name }) : null),
    [run, draft.presentation, draft.name],
  );

  useSetStageAside(
    useMemo(
      () =>
        inspectorOpen ? (
          <WorkbenchInspector
            catalog={catalog}
            draft={draft}
            firstDiagnostic={firstDiagnostic}
            hasDiagnostics={hasDiagnostics}
            inspectorTab={inspectorTab}
            isRunning={isRunning}
            onChangeDraft={setDraft}
            onChangeTab={setInspectorTab}
            onClose={handleCloseInspector}
            onRunQuery={() => void handleRunQuery()}
            compiled={compiledView}
            diagnostics={diagnostics}
          />
        ) : null,
      [
        catalog,
        draft,
        firstDiagnostic,
        handleCloseInspector,
        handleRunQuery,
        hasDiagnostics,
        inspectorOpen,
        inspectorTab,
        isRunning,
        compiledView,
        diagnostics,
      ],
    ),
    handleCloseInspector,
    "settings",
    "配置栏",
  );

  const waves = useMemo(() => {
    const specific = sharedWavesFor(catalog, draft.query);
    if (specific?.length) return specific;
    if (draft.query.time.kind === "observation") return collectCatalogWaves(catalog);
    return undefined;
  }, [catalog, draft.query]);

  const viewActions = useMemo<ViewActions>(
    () => (compiledView ? { inspectDetails: () => setNotesDialogOpen(true) } : {}),
    [compiledView],
  );

  const timeSummaryText = useMemo(
    () => summarizeResolvedTime(draft.query.time, catalog.as_of_month, waves),
    [catalog.as_of_month, draft.query.time, waves],
  );

  return (
    <>
      <WorkbenchStageContent
        canAuthor={canAuthor}
        canEdit={canEdit}
        catalog={catalog}
        compiledView={compiledView}
        conflictActive={conflictActive}
        dirty={dirty}
        draft={draft}
        firstDiagnostic={firstDiagnostic}
        hasDiagnostics={hasDiagnostics}
        inspectorOpen={inspectorOpen}
        isRunning={isRunning}
        onChangeDraftName={(nextName) => setDraft((prev) => ({ ...prev, name: nextName }))}
        onChangePresentation={(presentation) =>
          setDraft((prev) => setDraftPresentation(prev, presentation))
        }
        onChangeTime={(time) => setDraft((prev) => setDraftTime(prev, time))}
        onClearOrgFilter={() => setDraft(clearDraftOrgFilter)}
        onDrilldown={handleDrilldown}
        onOpenInspector={handleOpenInspector}
        onOpenSaveAs={handleOpenSaveAs}
        onReloadLatest={() => void handleReloadLatest()}
        onRunQuery={() => void handleRunQuery()}
        report={report}
        run={run}
        runError={runError}
        stale={stale}
        timeSummaryText={timeSummaryText}
        viewActions={viewActions}
        waves={waves}
      />

      <WorkbenchDialogs
        blockerBlocked={blocker.status === "blocked"}
        boardDialogOpen={boardDialogOpen}
        catalog={catalog}
        compiledView={compiledView}
        draft={draft}
        drillTarget={drillTarget}
        notesDialogOpen={notesDialogOpen}
        onBlockerProceed={() => {
          if (blocker.status === "blocked") blocker.proceed();
        }}
        onBlockerReset={() => {
          if (blocker.status === "blocked") blocker.reset();
        }}
        onBoardDialogOpenChange={setBoardDialogOpen}
        onCloseDrill={() => setDrillTarget(null)}
        onCloseSaveDialog={() => setSaveDialogMode(null)}
        onNotesDialogOpenChange={setNotesDialogOpen}
        onReportPublished={() => void handleReportPublished()}
        onRestoredReport={handleRestoredReport}
        onSavedReport={handleSavedReport}
        onVersionsOpenChange={setVersionsOpen}
        principal={principal}
        report={report}
        run={run}
        saveDialogMode={saveDialogMode}
        versionsOpen={versionsOpen}
      />
    </>
  );
}
