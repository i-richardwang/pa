import type { DrilldownTarget } from "@pa/result-view";
import {
  deriveChannelPoolFromQuery,
  reconcilePresentation,
  validateStaticPresentation,
  type CatalogDto,
  type Diagnostic,
  type PrincipalDto,
  type QueryRunResponseDto,
  type ReportDto,
  type Presentation,
} from "@pa/semantic";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import type * as React from "react";
import { useCallback, useEffect, useRef } from "react";
import { getErrorMessage, isConflictError } from "#/lib/errors";
import {
  reportQueryOptions,
  useArchiveReportMutation,
  useCreateExportTicketMutation,
  useRestoreReportMutation,
  useRunQueryMutation,
  useRunReportMutation,
  useUpdateReportMutation,
} from "#/queries";
import { SHELL_PATHS, toastManager, toastWithUndo } from "#/ui/index";
import { canonicalSerialize, draftFromReport, isDraftDirty, type WorkbenchDraft } from "./draft";
import { triggerBrowserDownload } from "./workbench_helpers";

export function useWorkbenchActions({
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
}: {
  catalog: CatalogDto;
  principal: PrincipalDto;
  draft: WorkbenchDraft;
  baseline: WorkbenchDraft;
  report: ReportDto | undefined;
  run: QueryRunResponseDto | undefined;
  initialDraft: WorkbenchDraft;
  initialReport?: ReportDto;
  autoRunOnMount: boolean;
  canEdit: boolean;
  stale: boolean;
  diagnostics: readonly Diagnostic[];
  bypassBlockerRef: React.RefObject<boolean>;
  setDraft: React.Dispatch<React.SetStateAction<WorkbenchDraft>>;
  setBaseline: (next: WorkbenchDraft) => void;
  setReport: (next: ReportDto | undefined) => void;
  setRun: (next: QueryRunResponseDto | undefined) => void;
  setRunError: (next: string | null) => void;
  setConflictActive: (next: boolean) => void;
  setSaveDialogMode: (mode: "save" | "save_as" | null) => void;
  setDrillTarget: (target: DrilldownTarget | null) => void;
}) {
  const router = useRouter();
  const autoRanRef = useRef(false);
  const runRequest = useRef(0);

  const { mutateAsync: runQuery, isPending: runningQuery } = useRunQueryMutation();
  const { mutateAsync: runReport, isPending: runningReport } = useRunReportMutation();
  const { mutateAsync: updateReport, isPending: isSaving } = useUpdateReportMutation();
  const { mutateAsync: archiveReport } = useArchiveReportMutation();
  const { mutateAsync: restoreReport } = useRestoreReportMutation();
  const { mutateAsync: createExportTicket, isPending: isExporting } =
    useCreateExportTicketMutation();

  const { refetch: reloadReport } = useQuery({
    ...reportQueryOptions(report?.id ?? "__none__"),
    enabled: false,
  });

  const executeRun = useCallback(
    async (
      request: () => Promise<QueryRunResponseDto>,
      failureMessage: string,
      options: {
        notify?: boolean;
        syncDraft?: {
          query: WorkbenchDraft["query"];
          original: Presentation;
          reconciled: Presentation;
        };
      } = {},
    ) => {
      const requestId = ++runRequest.current;
      setRunError(null);
      try {
        const result = await request();
        if (runRequest.current === requestId) {
          setRun(result);
          const sync = options.syncDraft;
          if (sync) {
            const next = result.presentation_fallback ? result.presentation : sync.reconciled;
            if (canonicalSerialize(sync.original) !== canonicalSerialize(next)) {
              setDraft((prev) =>
                prev.query === sync.query && prev.presentation === sync.original
                  ? { ...prev, presentation: next }
                  : prev,
              );
            }
          }
          if (sync && result.presentation_fallback) {
            toastManager.add({
              type: "info",
              title:
                result.presentation_fallback.requested === "table"
                  ? "已切换为明细表"
                  : "已切换为表格",
              description: result.presentation_fallback.reason,
            });
          }
        }
      } catch (reason) {
        if (runRequest.current !== requestId) return;
        const message = getErrorMessage(reason, failureMessage);
        setRunError(message);
        if (options.notify) {
          toastManager.add({ type: "error", title: "运行失败", description: message });
        }
      }
    },
    [setDraft, setRun, setRunError],
  );

  useEffect(() => {
    if (!autoRunOnMount || autoRanRef.current) return;
    autoRanRef.current = true;
    if (initialReport && !initialReport.archived_at) {
      void executeRun(() => runReport({ id: initialReport.id }), "运行报告失败");
    } else if (!initialReport && initialDraft.query.columns.length > 0) {
      void executeRun(
        () => runQuery({ query: initialDraft.query, presentation: initialDraft.presentation }),
        "运行查询失败",
      );
    }
  }, [autoRunOnMount, executeRun, initialDraft, initialReport, runQuery, runReport]);

  const handleRunQuery = useCallback(async () => {
    if (diagnostics.length > 0) {
      toastManager.add({ type: "info", title: diagnostics[0].message });
      return;
    }
    const { query, presentation } = draft;
    const reconciled =
      presentation.type === "table"
        ? presentation
        : reconcilePresentation(presentation, deriveChannelPoolFromQuery(query, catalog));
    await executeRun(() => runQuery({ query, presentation: reconciled }), "运行查询失败", {
      notify: true,
      syncDraft: { query, original: presentation, reconciled },
    });
  }, [catalog, diagnostics, draft, executeRun, runQuery]);

  const handleDiscard = useCallback(() => {
    setDraft(baseline);
    setConflictActive(false);
    setRunError(null);
    toastManager.add({ type: "info", title: "已放弃未保存改动" });
  }, [baseline, setConflictActive, setDraft, setRunError]);

  const validForSave = useCallback(() => {
    try {
      if (diagnostics.length) throw new Error(diagnostics[0].message);
      validateStaticPresentation(catalog, draft.query, draft.presentation);
      return true;
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "无法保存报告",
        description: getErrorMessage(error, "请检查查询和展示设置"),
      });
      return false;
    }
  }, [catalog, diagnostics, draft.query, draft.presentation]);
  const handleOpenSaveAs = useCallback(() => {
    if (validForSave()) setSaveDialogMode("save_as");
  }, [setSaveDialogMode, validForSave]);

  const handleSaveReport = useCallback(async () => {
    if (!validForSave()) return;
    if (!report) {
      setSaveDialogMode("save");
      return;
    }
    if (!canEdit) return;
    if (!draft.name.trim()) {
      toastManager.add({ type: "error", title: "报告名称不能为空" });
      return;
    }
    setConflictActive(false);
    try {
      const updated = await updateReport({
        id: report.id,
        if_revision: report.revision,
        name: draft.name.trim(),
        query: draft.query,
        presentation: draft.presentation,
        visibility: draft.visibility,
        ...(principal.role === "admin" ? { is_official: draft.is_official } : {}),
      });
      const nextDraft = draftFromReport(updated);
      setReport(updated);
      setDraft(nextDraft);
      setBaseline(nextDraft);
      toastManager.add({
        type: "success",
        title: `已保存「${updated.name}」（v${updated.revision}）`,
      });
    } catch (reason: unknown) {
      if (isConflictError(reason)) {
        setConflictActive(true);
        toastManager.add({
          type: "error",
          title: "保存冲突：报告已被他人更新",
          description: "你的改动已保留在当前草稿中，可重新载入或另存为新报告。",
        });
      } else {
        toastManager.add({
          type: "error",
          title: "保存失败",
          description: getErrorMessage(reason, "请稍后重试"),
        });
      }
    }
  }, [
    canEdit,
    validForSave,
    draft,
    principal.role,
    report,
    setBaseline,
    setConflictActive,
    setDraft,
    setReport,
    setSaveDialogMode,
    updateReport,
  ]);

  const handleReloadLatest = useCallback(async () => {
    if (!report) return;
    const refetched = await reloadReport();
    if (refetched.data) {
      const next = draftFromReport(refetched.data);
      setReport(refetched.data);
      setDraft(next);
      setBaseline(next);
      setConflictActive(false);
      if (!refetched.data.archived_at) {
        const { id } = refetched.data;
        await executeRun(() => runReport({ id }), "运行最新报告失败");
      }
      toastManager.add({
        type: "success",
        title: `已载入最新版本（v${refetched.data.revision}）`,
      });
    }
  }, [
    executeRun,
    reloadReport,
    report,
    runReport,
    setBaseline,
    setConflictActive,
    setDraft,
    setReport,
  ]);

  const handleReportPublished = useCallback(async () => {
    if (!report) return;
    let updated: ReportDto;
    try {
      const refreshed = await reloadReport({ throwOnError: true });
      if (refreshed.data?.visibility !== "shared") {
        throw new Error("当前报告已发生其他更新，请重新载入最新版本。");
      }
      updated = refreshed.data;
    } catch (reason) {
      setConflictActive(true);
      toastManager.add({
        type: "error",
        title: "无法同步报告的共享状态",
        description: getErrorMessage(reason, "请重新载入最新版本。"),
      });
      return;
    }
    const publishedDraft = draftFromReport(updated);
    if (isDraftDirty({ ...baseline, visibility: "shared" }, publishedDraft)) {
      setConflictActive(true);
      return;
    }
    setReport(updated);
    setBaseline(publishedDraft);
    setDraft((current) =>
      current.visibility === baseline.visibility ? { ...current, visibility: "shared" } : current,
    );
  }, [baseline, reloadReport, report, setBaseline, setConflictActive, setDraft, setReport]);

  const handleExportCsv = useCallback(async () => {
    if (!run) return;
    if (stale) {
      toastManager.add({
        type: "info",
        title: "导出的是上次运行的结果",
        description: "如需导出新条件结果，请先点击「运行查询」。",
      });
    }
    try {
      const ticket = await createExportTicket({ runId: run.run_id });
      triggerBrowserDownload(ticket.url);
    } catch (reason: unknown) {
      toastManager.add({
        type: "error",
        title: "导出 CSV 失败",
        description: getErrorMessage(reason, "请稍后重试"),
      });
    }
  }, [createExportTicket, run, stale]);

  const handleToggleArchive = useCallback(async () => {
    if (!report || !canEdit) return;
    const isArchived = Boolean(report.archived_at);
    try {
      if (isArchived) {
        const restored = await restoreReport({
          id: report.id,
          if_revision: report.revision,
        });
        setReport(restored);
        await executeRun(() => runReport({ id: restored.id }), "运行恢复后的报告失败");
        toastWithUndo({
          title: `已恢复报告「${restored.name}」`,
          undo: async () => {
            const reArchived = await archiveReport({
              id: restored.id,
              if_revision: restored.revision,
            });
            setReport(reArchived);
          },
        });
      } else {
        const archived = await archiveReport({
          id: report.id,
          if_revision: report.revision,
        });
        setReport(archived);
        toastWithUndo({
          title: `已归档报告「${archived.name}」`,
          undo: async () => {
            const restored = await restoreReport({
              id: archived.id,
              if_revision: archived.revision,
            });
            setReport(restored);
          },
        });
      }
    } catch (reason: unknown) {
      toastManager.add({
        type: "error",
        title: isArchived ? "恢复报告失败" : "归档报告失败",
        description: getErrorMessage(reason, "请刷新后重试"),
      });
    }
  }, [archiveReport, canEdit, executeRun, report, restoreReport, runReport, setReport]);

  const handleRestoredReport = useCallback(
    (restored: ReportDto) => {
      const next = draftFromReport(restored);
      setReport(restored);
      setDraft(next);
      setBaseline(next);
      setConflictActive(false);
      if (!restored.archived_at) {
        void executeRun(() => runReport({ id: restored.id }), "运行已恢复版本失败");
      }
    },
    [executeRun, runReport, setBaseline, setConflictActive, setDraft, setReport],
  );

  const handleSavedReport = useCallback(
    (created: ReportDto) => {
      bypassBlockerRef.current = true;
      const savedDraft = draftFromReport(created);
      setReport(created);
      setDraft(savedDraft);
      setBaseline(savedDraft);
      void router.navigate({
        href: `${SHELL_PATHS.reports}/${encodeURIComponent(created.id)}`,
        replace: !report,
      });
    },
    [bypassBlockerRef, report, router, setBaseline, setDraft, setReport],
  );

  const handleDrilldown = useCallback(
    (target: DrilldownTarget) => {
      if (stale) {
        toastManager.add({
          type: "info",
          title: "查询条件已变更",
          description: "请先点击「运行查询」刷新结果后再查看构成记录。",
        });
        return;
      }
      setDrillTarget(target);
    },
    [setDrillTarget, stale],
  );

  return {
    isRunning: runningQuery || runningReport,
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
  };
}
