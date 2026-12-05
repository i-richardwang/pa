import type { DrilldownTarget } from "@pa/result-view";
import type { Diagnostic, PrincipalDto, QueryRunResponseDto, ReportDto } from "@pa/semantic";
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
import { draftFromReport, type WorkbenchDraft } from "./draft";
import { triggerBrowserDownload } from "./workbench_helpers";

export function useWorkbenchActions({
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
  setDraft: (next: WorkbenchDraft) => void;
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

  const runQueryMutation = useRunQueryMutation();
  const runReportMutation = useRunReportMutation();
  const updateReportMutation = useUpdateReportMutation();
  const archiveReportMutation = useArchiveReportMutation();
  const restoreReportMutation = useRestoreReportMutation();
  const createExportTicketMutation = useCreateExportTicketMutation();

  const reloadReportQuery = useQuery({
    ...reportQueryOptions(report?.id ?? "__none__"),
    enabled: false,
  });

  const runReportMutateRef = useRef(runReportMutation.mutateAsync);
  runReportMutateRef.current = runReportMutation.mutateAsync;
  const runQueryMutateRef = useRef(runQueryMutation.mutateAsync);
  runQueryMutateRef.current = runQueryMutation.mutateAsync;

  useEffect(() => {
    if (!autoRunOnMount || autoRanRef.current) return;
    autoRanRef.current = true;
    setRunError(null);
    if (initialReport && !initialReport.archived_at) {
      void runReportMutateRef
        .current({ id: initialReport.id })
        .then((res) => setRun(res))
        .catch((reason: unknown) => setRunError(getErrorMessage(reason, "运行报告失败")));
    } else if (!initialReport && initialDraft.query.columns.length > 0) {
      void runQueryMutateRef
        .current({ query: initialDraft.query, presentation: initialDraft.presentation })
        .then((res) => setRun(res))
        .catch((reason: unknown) => setRunError(getErrorMessage(reason, "运行查询失败")));
    }
  }, [autoRunOnMount, initialDraft, initialReport, setRun, setRunError]);

  const handleRunQuery = useCallback(async () => {
    if (diagnostics.length > 0) {
      toastManager.add({
        type: "info",
        title: diagnostics[0].message,
      });
      return;
    }
    setRunError(null);
    try {
      const result = await runQueryMutation.mutateAsync({
        query: draft.query,
        presentation: draft.presentation,
      });
      setRun(result);
    } catch (reason: unknown) {
      const msg = getErrorMessage(reason, "运行查询失败");
      setRunError(msg);
      toastManager.add({ type: "error", title: "运行失败", description: msg });
    }
  }, [diagnostics, draft.presentation, draft.query, runQueryMutation, setRun, setRunError]);

  const handleDiscard = useCallback(() => {
    setDraft(baseline);
    setConflictActive(false);
    setRunError(null);
    toastManager.add({ type: "info", title: "已放弃未保存改动" });
  }, [baseline, setConflictActive, setDraft, setRunError]);

  const handleSaveReport = useCallback(async () => {
    if (!report) {
      setSaveDialogMode("save");
      return;
    }
    if (!canEdit) return;
    if (!draft.name.trim()) {
      toastManager.add({ type: "error", title: "报告名称不能为空" });
      return;
    }
    if (diagnostics.length > 0) {
      toastManager.add({ type: "error", title: diagnostics[0].message });
      return;
    }
    setConflictActive(false);
    try {
      const updated = await updateReportMutation.mutateAsync({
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
    diagnostics,
    draft,
    principal.role,
    report,
    setBaseline,
    setConflictActive,
    setDraft,
    setReport,
    setSaveDialogMode,
    updateReportMutation,
  ]);

  const handleReloadLatest = useCallback(async () => {
    if (!report) return;
    const refetched = await reloadReportQuery.refetch();
    if (refetched.data) {
      const next = draftFromReport(refetched.data);
      setReport(refetched.data);
      setDraft(next);
      setBaseline(next);
      setConflictActive(false);
      if (!refetched.data.archived_at) {
        try {
          const freshRun = await runReportMutation.mutateAsync({ id: refetched.data.id });
          setRun(freshRun);
        } catch (reason: unknown) {
          setRunError(getErrorMessage(reason, "运行最新报告失败"));
        }
      }
      toastManager.add({
        type: "success",
        title: `已载入最新版本（v${refetched.data.revision}）`,
      });
    }
  }, [
    reloadReportQuery,
    report,
    runReportMutation,
    setBaseline,
    setConflictActive,
    setDraft,
    setReport,
    setRun,
    setRunError,
  ]);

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
      const ticket = await createExportTicketMutation.mutateAsync({ runId: run.run_id });
      triggerBrowserDownload(ticket.url);
    } catch (reason: unknown) {
      toastManager.add({
        type: "error",
        title: "导出 CSV 失败",
        description: getErrorMessage(reason, "请稍后重试"),
      });
    }
  }, [createExportTicketMutation, run, stale]);

  const handleToggleArchive = useCallback(async () => {
    if (!report || !canEdit) return;
    const isArchived = Boolean(report.archived_at);
    try {
      if (isArchived) {
        const restored = await restoreReportMutation.mutateAsync({
          id: report.id,
          if_revision: report.revision,
        });
        setReport(restored);
        const freshRun = await runReportMutation.mutateAsync({ id: restored.id });
        setRun(freshRun);
        toastWithUndo({
          title: `已恢复报告「${restored.name}」`,
          undo: async () => {
            const reArchived = await archiveReportMutation.mutateAsync({
              id: restored.id,
              if_revision: restored.revision,
            });
            setReport(reArchived);
          },
        });
      } else {
        const archived = await archiveReportMutation.mutateAsync({
          id: report.id,
          if_revision: report.revision,
        });
        setReport(archived);
        toastWithUndo({
          title: `已归档报告「${archived.name}」`,
          undo: async () => {
            const restored = await restoreReportMutation.mutateAsync({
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
  }, [
    archiveReportMutation,
    canEdit,
    report,
    restoreReportMutation,
    runReportMutation,
    setReport,
    setRun,
  ]);

  const handleRestoredReport = useCallback(
    (restored: ReportDto) => {
      const next = draftFromReport(restored);
      setReport(restored);
      setDraft(next);
      setBaseline(next);
      setConflictActive(false);
      if (!restored.archived_at) {
        void runReportMutation
          .mutateAsync({ id: restored.id })
          .then((res) => setRun(res))
          .catch((reason: unknown) => setRunError(getErrorMessage(reason, "运行已恢复版本失败")));
      }
    },
    [runReportMutation, setBaseline, setConflictActive, setDraft, setReport, setRun, setRunError],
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
    isRunning: runQueryMutation.isPending || runReportMutation.isPending,
    isSaving: updateReportMutation.isPending,
    isExporting: createExportTicketMutation.isPending,
    handleRunQuery,
    handleDiscard,
    handleSaveReport,
    handleReloadLatest,
    handleExportCsv,
    handleToggleArchive,
    handleRestoredReport,
    handleSavedReport,
    handleDrilldown,
  };
}
