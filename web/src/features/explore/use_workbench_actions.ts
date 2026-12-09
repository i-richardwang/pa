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
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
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
import { randomUuid } from "#/lib/uuid";
import { SHELL_PATHS, toastManager, toastWithUndo } from "#/ui/index";
import { canonicalSerialize, draftFromReport, isDraftDirty, type WorkbenchDraft } from "./draft";
import { triggerBrowserDownload } from "./workbench_helpers";

// 连续编辑合并为一次查询的等待时长。
const RUN_DEBOUNCE_MS = 300;

type RunSync = {
  query: WorkbenchDraft["query"];
  original: Presentation;
  reconciled: Presentation;
  announce: boolean;
};

type RunAttempt = {
  key: string;
  request: (signal: AbortSignal) => Promise<QueryRunResponseDto>;
  failureMessage: string;
  sync?: RunSync;
};

// 最近一次返回的查询定义；失败时保留原请求，重试沿用同一来源。
type Settled = { key: string; failure?: { message: string; attempt: RunAttempt } };

export function useWorkbenchActions({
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
}: {
  catalog: CatalogDto;
  principal: PrincipalDto;
  draft: WorkbenchDraft;
  baseline: WorkbenchDraft;
  report: ReportDto | undefined;
  initialDraft: WorkbenchDraft;
  initialReport?: ReportDto;
  initialRun?: QueryRunResponseDto;
  canEdit: boolean;
  runnable: boolean;
  diagnostics: readonly Diagnostic[];
  bypassBlockerRef: React.RefObject<boolean>;
  setDraft: React.Dispatch<React.SetStateAction<WorkbenchDraft>>;
  setBaseline: (next: WorkbenchDraft) => void;
  setReport: (next: ReportDto | undefined) => void;
  setConflictActive: (next: boolean) => void;
  setSaveDialogMode: (mode: "save" | "save_as" | null) => void;
}) {
  const router = useRouter();
  const [workbenchSessionId] = useState(randomUuid);
  const [isRunning, setIsRunning] = useState(false);
  const [lastRun, setLastRun] = useState(initialRun);
  const [settled, setSettled] = useState<Settled | null>(
    initialRun ? { key: canonicalSerialize(initialDraft.query) } : null,
  );
  const inFlight = useRef<{ key: string; controller: AbortController } | null>(null);

  const hasStarted = useRef(Boolean(initialRun));
  const latestDraft = useRef(draft);
  useLayoutEffect(() => {
    latestDraft.current = draft;
  }, [draft]);

  const { mutateAsync: runQuery } = useRunQueryMutation();
  const { mutateAsync: runReport } = useRunReportMutation();
  const { mutateAsync: updateReport, isPending: isSaving } = useUpdateReportMutation();
  const { mutateAsync: archiveReport } = useArchiveReportMutation();
  const { mutateAsync: restoreReport } = useRestoreReportMutation();
  const { mutateAsync: createExportTicket, isPending: isExporting } =
    useCreateExportTicketMutation();

  const { refetch: reloadReport } = useQuery({
    ...reportQueryOptions(report?.id ?? "__none__"),
    enabled: false,
  });

  const cancelRun = useCallback(() => {
    inFlight.current?.controller.abort();
    inFlight.current = null;
    setIsRunning(false);
  }, []);

  useEffect(
    () => () => {
      inFlight.current?.controller.abort();
      inFlight.current = null;
    },
    [],
  );

  const startRun = useCallback(
    async (attempt: RunAttempt) => {
      inFlight.current?.controller.abort();
      const current = { key: attempt.key, controller: new AbortController() };
      inFlight.current = current;
      hasStarted.current = true;
      setIsRunning(true);
      let outcome: Settled;
      try {
        const result = await attempt.request(current.controller.signal);
        if (current.controller.signal.aborted) return;
        setLastRun(result);
        outcome = { key: attempt.key };
        const { sync } = attempt;
        if (
          sync &&
          latestDraft.current.query === sync.query &&
          latestDraft.current.presentation === sync.original
        ) {
          const next = result.presentation_fallback ? result.presentation : sync.reconciled;
          if (canonicalSerialize(sync.original) !== canonicalSerialize(next)) {
            setDraft((prev) =>
              prev.query === sync.query && prev.presentation === sync.original
                ? { ...prev, presentation: next }
                : prev,
            );
          }
          if (sync.announce && result.presentation_fallback) {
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
        if (current.controller.signal.aborted) return;
        outcome = {
          key: attempt.key,
          failure: { message: getErrorMessage(reason, attempt.failureMessage), attempt },
        };
      }
      inFlight.current = null;
      setIsRunning(false);
      setSettled(outcome);
    },
    [setDraft],
  );

  const runReportById = useCallback(
    (target: ReportDto, failureMessage: string) =>
      startRun({
        key: canonicalSerialize(target.query_ir),
        request: (signal) => runReport({ id: target.id, signal }),
        failureMessage,
      }),
    [runReport, startRun],
  );

  useEffect(() => {
    if (!initialReport || initialReport.archived_at) return;
    void runReportById(initialReport, "运行报告失败");
    const owned = inFlight.current;
    return () => {
      if (owned && inFlight.current === owned) inFlight.current = null;
      owned?.controller.abort();
    };
  }, [initialReport, runReportById]);

  const runDraft = useCallback(
    ({ query, presentation, autoPresentation }: WorkbenchDraft) => {
      const reconciled =
        presentation.type === "table"
          ? presentation
          : reconcilePresentation(presentation, deriveChannelPoolFromQuery(query, catalog));
      void startRun({
        key: canonicalSerialize(query),
        request: (signal) =>
          runQuery({
            query,
            presentation: reconciled,
            workbench_session_id: workbenchSessionId,
            signal,
          }),
        failureMessage: "运行查询失败",
        sync: { query, original: presentation, reconciled, announce: !autoPresentation },
      });
    },
    [catalog, runQuery, startRun, workbenchSessionId],
  );

  const queryKey = useMemo(() => canonicalSerialize(draft.query), [draft.query]);
  const runCurrentDraft = useEffectEvent(() => runDraft(draft));

  useEffect(() => {
    if (!runnable) {
      cancelRun();
      return;
    }
    if (queryKey === inFlight.current?.key) return;
    if (queryKey === settled?.key) {
      cancelRun();
      return;
    }
    const delay = settled || hasStarted.current ? RUN_DEBOUNCE_MS : 0;
    cancelRun();
    const timer = window.setTimeout(runCurrentDraft, delay);
    return () => window.clearTimeout(timer);
  }, [cancelRun, queryKey, runnable, settled]);

  // 结果与错误只属于已返回的那次查询定义；其后的改动返回前，旧结果作为过期结果淡化展示。
  const current = runnable && settled?.key === queryKey;
  const failure = current ? settled?.failure : undefined;
  const run = runnable && !failure ? lastRun : undefined;
  const stale = runnable && !current;

  const handleRetryRun = useCallback(() => {
    if (failure) void startRun(failure.attempt);
  }, [failure, startRun]);

  const handleDiscard = useCallback(() => {
    const discarded = draft;
    setDraft(baseline);
    setConflictActive(false);
    toastWithUndo({
      title: "已放弃未保存改动",
      undo: async () => setDraft(discarded),
    });
  }, [baseline, draft, setConflictActive, setDraft]);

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
        await runReportById(refetched.data, "运行最新报告失败");
      }
      toastManager.add({
        type: "success",
        title: `已载入最新版本（v${refetched.data.revision}）`,
      });
    }
  }, [reloadReport, report, runReportById, setBaseline, setConflictActive, setDraft, setReport]);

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
  }, [createExportTicket, run]);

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
        await runReportById(restored, "运行恢复后的报告失败");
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
  }, [archiveReport, canEdit, report, restoreReport, runReportById, setReport]);

  const handleRestoredReport = useCallback(
    (restored: ReportDto) => {
      const next = draftFromReport(restored);
      setReport(restored);
      setDraft(next);
      setBaseline(next);
      setConflictActive(false);
      if (!restored.archived_at) {
        void runReportById(restored, "运行已恢复版本失败");
      }
    },
    [runReportById, setBaseline, setConflictActive, setDraft, setReport],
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

  return {
    run,
    runError: failure?.message ?? null,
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
  };
}
