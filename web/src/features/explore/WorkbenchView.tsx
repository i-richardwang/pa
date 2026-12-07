import { collectCatalogWaves } from "#/lib/catalog_waves";
import { compileView, type DrilldownTarget } from "@pa/result-view";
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
  isDraftDirty,
  setDraftPresentation,
  setDraftTime,
  sharedWavesFor,
  validateDraftFeasibility,
  withDerivedPresentation,
  type WorkbenchDraft,
} from "./draft";
import { resolvedPeriodLabel } from "#/ui/kit/time_presentation";
import { useWorkbenchActions } from "./use_workbench_actions";
import {
  buildInitialWorkbenchState,
  buildWorkbenchDetailCrumb,
  type WorkbenchViewProps,
} from "./workbench_helpers";
import { type DrillRequest, type NotesRequest, WorkbenchDialogs } from "./WorkbenchDialogs";
import { type InspectorTab, WorkbenchInspector } from "./WorkbenchInspector";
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
  const { initialDraft, sessionKey } = buildInitialWorkbenchState({
    props,
    catalog,
    initialReport,
    initialRun,
  });

  return (
    <WorkbenchEditor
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
}: {
  catalog: CatalogDto;
  principal: PrincipalDto;
  fromBoard?: string;
  initialDraft: WorkbenchDraft;
  initialReport?: ReportDto;
  initialRun?: QueryRunResponseDto;
}): React.ReactElement {
  const isMobile = useIsMobile();

  const [draft, setDraft] = useState<WorkbenchDraft>(initialDraft);
  const [baseline, setBaseline] = useState<WorkbenchDraft>(initialDraft);
  const [report, setReport] = useState<ReportDto | undefined>(initialReport);
  const [conflictActive, setConflictActive] = useState(false);

  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("explore");

  const [saveDialogMode, setSaveDialogMode] = useState<"save" | "save_as" | null>(null);
  const [boardDialogOpen, setBoardDialogOpen] = useState(false);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [notes, setNotes] = useState<NotesRequest | null>(null);
  const [drill, setDrill] = useState<DrillRequest | null>(null);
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
  const diagnostics = useMemo(
    () => validateDraftFeasibility(catalog, draft.query),
    [catalog, draft.query],
  );
  const runnable = !report?.archived_at && diagnostics.length === 0;

  const updateDraft = useCallback(
    (next: WorkbenchDraft | ((prev: WorkbenchDraft) => WorkbenchDraft)) =>
      setDraft((prev) =>
        withDerivedPresentation(typeof next === "function" ? next(prev) : next, catalog),
      ),
    [catalog],
  );

  const {
    run: displayedRun,
    runError,
    stale,
    isRunning,
    isSaving,
    isExporting,
    handleRetryRun,
    handleDiscard,
    handleSaveReport,
    handleOpenSaveAs,
    handleReloadLatest,
    handleReportPublished,
    handleExportCsv,
    handleToggleArchive,
    handleRestoredReport,
    handleSavedReport,
  } = useWorkbenchActions({
    catalog,
    principal,
    draft,
    baseline,
    report,
    initialDraft,
    initialReport,
    initialRun,
    canEdit,
    runnable,
    diagnostics,
    bypassBlockerRef,
    setDraft,
    setBaseline,
    setReport,
    setConflictActive,
    setSaveDialogMode,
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

  const incompleteReason = diagnostics[0]?.message;
  const hasDraftName = Boolean(draft.name.trim());
  const hasRun = Boolean(displayedRun);
  const isAdmin = principal.role === "admin";

  useSetTitlebarActions(
    useMemo(
      () => (
        <WorkbenchTitlebarActions
          canAuthor={canAuthor}
          canEdit={canEdit}
          dirty={dirty}
          fromBoard={fromBoard}
          incompleteReason={incompleteReason}
          hasDraftName={hasDraftName}
          hasRun={hasRun}
          inspectorOpen={inspectorOpen}
          isAdmin={isAdmin}
          isExporting={isExporting}
          isOfficial={draft.is_official}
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
        incompleteReason,
        hasDraftName,
        hasRun,
        inspectorOpen,
        isAdmin,
        isExporting,
        isSaving,
        report,
        shareUrl,
      ],
    ),
  );

  // 自动图型随查询即时推导；新结果返回前，旧结果仍按它自己的图型编译。
  const viewPresentation =
    stale && draft.autoPresentation && displayedRun
      ? displayedRun.presentation
      : draft.presentation;
  const compiledView = useMemo(
    () =>
      displayedRun
        ? compileView(displayedRun.result, viewPresentation, { title: draft.name })
        : null,
    [displayedRun, viewPresentation, draft.name],
  );

  const handleDrilldown = useCallback(
    (target: DrilldownTarget) => {
      if (displayedRun) setDrill({ target, run: displayedRun });
    },
    [displayedRun],
  );
  const handleOpenNotes = useCallback(() => {
    if (compiledView) setNotes({ view: compiledView, open: true });
  }, [compiledView]);

  useSetStageAside(
    useMemo(
      () =>
        inspectorOpen ? (
          <WorkbenchInspector
            canEdit={canEdit}
            catalog={catalog}
            compiled={compiledView}
            diagnostics={diagnostics}
            draft={draft}
            onChangeDraft={updateDraft}
            onChangeTab={setInspectorTab}
            onClose={handleCloseInspector}
            onOpenNotes={handleOpenNotes}
            onOpenVersions={handleOpenVersions}
            report={report}
            tab={inspectorTab}
          />
        ) : null,
      [
        canEdit,
        catalog,
        compiledView,
        diagnostics,
        draft,
        handleCloseInspector,
        handleOpenNotes,
        handleOpenVersions,
        inspectorOpen,
        inspectorTab,
        report,
        updateDraft,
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

  const periodLabel = useMemo(
    () => resolvedPeriodLabel(draft.query.time, catalog.as_of_month, waves),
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
        diagnostics={diagnostics}
        draft={draft}
        inspectorOpen={inspectorOpen}
        isRunning={isRunning}
        stale={stale}
        onChangeDraftName={(nextName) => setDraft((prev) => ({ ...prev, name: nextName }))}
        onChangePresentation={(presentation) =>
          setDraft((prev) => setDraftPresentation(prev, presentation))
        }
        onChangeTime={(time) => updateDraft((prev) => setDraftTime(prev, time))}
        onDrilldown={handleDrilldown}
        onOpenInspector={handleOpenInspector}
        onOpenSaveAs={handleOpenSaveAs}
        onReloadLatest={() => void handleReloadLatest()}
        onRetryRun={handleRetryRun}
        report={report}
        run={displayedRun}
        periodLabel={periodLabel}
        runError={runError}
        waves={waves}
      />

      <WorkbenchDialogs
        blockerBlocked={blocker.status === "blocked"}
        boardDialogOpen={boardDialogOpen}
        catalog={catalog}
        draft={draft}
        drill={drill}
        notes={notes}
        onBlockerProceed={() => {
          if (blocker.status === "blocked") blocker.proceed();
        }}
        onBlockerReset={() => {
          if (blocker.status === "blocked") blocker.reset();
        }}
        onBoardDialogOpenChange={setBoardDialogOpen}
        onCloseDrill={() => setDrill(null)}
        onCloseSaveDialog={() => setSaveDialogMode(null)}
        onCloseNotes={() => setNotes((prev) => prev && { ...prev, open: false })}
        onReportPublished={() => void handleReportPublished()}
        onRestoredReport={handleRestoredReport}
        onSavedReport={handleSavedReport}
        onVersionsOpenChange={setVersionsOpen}
        principal={principal}
        report={report}
        saveDialogMode={saveDialogMode}
        versionsOpen={versionsOpen}
      />
    </>
  );
}
