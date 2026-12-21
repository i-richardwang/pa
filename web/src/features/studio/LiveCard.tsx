import {
  type CrystalAgentHandoff,
  type CrystalBoxPayload,
  cardContext,
  type OrgScope,
} from "@pa/kernel/protocol";
import { type CardHost, CrystalBoxCard, type ViewEditPatch } from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import { type ReactElement, useEffect, useMemo, useState } from "react";
import { copyText } from "#/lib/clipboard";
import { downloadText } from "#/lib/download";
import { errorText } from "#/lib/errors";
import {
  certifiedUnitsQueryOptions,
  fetchBaseline,
  fetchCardDimensionValues,
  orgDirectoryQueryOptions,
  personalMetricsQueryOptions,
  useExportCsvMutation,
  useRerunCardMutation,
  workspaceQueryOptions,
} from "#/queries";
import { type DrillTarget, RecordsSheet } from "./RecordsSheet";

const NOTICE_MS = 4000;

/**
 * The console's host for one card: it lends the card the caller's catalog, organization directory
 * and server actions, and alone among the hosts opens the real-name records behind a cell. Every
 * action re-checks the caller's live grant.
 */
export function LiveCard({
  payload,
  onPayloadChange,
  org = null,
  busy: busyExternal = false,
  onAskAgent,
  onSaveView,
  onPinToBoard,
  onCrystallize,
  variant = "default",
  controls,
  expanded,
  onExpandedChange,
}: {
  payload: CrystalBoxPayload;
  /** The card an edit produced, with the patch that asked for it. */
  onPayloadChange: (payload: CrystalBoxPayload, patch: ViewEditPatch) => void;
  /** The organization narrowing the card ran under. */
  org?: OrgScope | null;
  busy?: boolean;
  onAskAgent?: (handoff: CrystalAgentHandoff) => void;
  onSaveView?: () => void;
  onPinToBoard?: () => void;
  onCrystallize?: () => void;
  variant?: "default" | "tile";
  controls?: boolean;
  expanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
}): ReactElement {
  // A tile reads its catalog only once its controls are asked for.
  const editable = controls ?? (variant !== "tile" || !!expanded);
  const workspace = useQuery({ ...workspaceQueryOptions, enabled: editable });
  const directory = useQuery({ ...orgDirectoryQueryOptions, enabled: editable });
  const certified = useQuery({ ...certifiedUnitsQueryOptions, enabled: editable });
  const personal = useQuery({ ...personalMetricsQueryOptions, enabled: editable });
  const rerun = useRerunCardMutation();
  const exportCsv = useExportCsvMutation();
  const [drill, setDrill] = useState<DrillTarget | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  const context = useMemo(
    () => cardContext(payload, workspace.data?.sources ?? []),
    [payload, workspace.data?.sources],
  );
  const availableMetrics = useMemo(
    () =>
      [...(certified.data ?? []), ...(personal.data ?? [])].map(({ id, title }) => ({ id, title })),
    [certified.data, personal.data],
  );

  const host: CardHost = {
    edit: (patch) => {
      setActionError(null);
      rerun.mutate(
        { run_id: payload.run_id, ...patch },
        {
          onSuccess: (next) => onPayloadChange(next, patch),
          onError: (error) => setActionError(errorText(error) ?? "重算失败，请稍后重试"),
        },
      );
    },
    busy: busyExternal || rerun.isPending,
    feedback: { error: actionError, notice, dismiss: () => setActionError(null) },
    dimensions: context.dimensions,
    orgHierarchy: context.org_hierarchy,
    membershipOnly: context.membership_only,
    listDimensionValues: (column, signal) =>
      fetchCardDimensionValues({ run_id: payload.run_id, column }, signal),
    orgDirectory: directory.data,
    orgScope: org?.kind === "scoped" ? org : undefined,
    availableMetrics,
    exportCsv: () => {
      if (exportCsv.isPending) return;
      setActionError(null);
      exportCsv.mutate(payload.run_id, {
        onSuccess: (csv) => {
          downloadText(csv.filename, csv.content, csv.mime_type);
          setNotice(`已导出 ${csv.filename}`);
        },
        onError: (error) => setActionError(errorText(error) ?? "导出 CSV 失败"),
      });
    },
    copyText,
    compareBaseline: (signal) => fetchBaseline(payload.run_id, signal),
    handoff: onAskAgent,
    drilldown: payload.can_drilldown ? (cell) => setDrill({ payload, cell }) : undefined,
    saveView: onSaveView,
    pinToBoard: onPinToBoard,
    crystallize: onCrystallize,
  };

  return (
    <>
      <CrystalBoxCard
        controls={controls}
        expanded={expanded}
        host={host}
        onExpandedChange={onExpandedChange}
        payload={payload}
        variant={variant}
      />
      <RecordsSheet onClose={() => setDrill(null)} target={drill} />
    </>
  );
}
