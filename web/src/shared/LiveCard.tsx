import { hasDrilldown, type CrystalAgentHandoff } from "@pa/kernel/protocol";
import {
  type ResultFrame,
  type CardHost,
  CardSearchInput,
  type CardVisit,
  cardVisit,
  CrystalBoxCard,
} from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import { type ReactElement, useEffect, useLayoutEffect, useMemo, useState } from "react";
import { copyText } from "#/lib/clipboard";
import { errorText, normalizeAppError } from "#/lib/errors";
import { createRequestCoordinator } from "#/lib/request_coordinator";
import {
  certifiedUnitsQueryOptions,
  fetchAttribution,
  fetchBaseline,
  fetchCardDimensionValues,
  fetchMetricRecipe,
  orgDirectoryQueryOptions,
  personalMetricsQueryOptions,
  useRerunCardMutation,
} from "#/queries";
import { Magpie } from "#/ui/index";
import { useCardExportCsv } from "./use_card_export_csv";
import { type DrillTarget, RecordsSheet } from "./RecordsSheet";

const NOTICE_MS = 4000;

export function definitionHost(run_id: string): Pick<CardHost, "copyText" | "metricRecipe"> {
  return {
    copyText,
    metricRecipe: (measure, signal) => fetchMetricRecipe({ run_id, measure }, signal),
  };
}

/**
 * The console's host for one card: it lends the card the caller's catalog, organization directory
 * and server actions, and alone among the hosts opens the real-name records behind a cell. Every
 * action re-checks the caller's live grant.
 */
export function LiveCard({
  visit,
  onVisitChange,
  busy: busyExternal = false,
  onAskAgent,
  onSaveView,
  onPinToBoard,
  onSaveMetric,
  onCertify,
  variant = "analysis",
  controls,
  tools,
  pickerSlot,
  expanded,
  onExpandedChange,
}: {
  visit: CardVisit;
  /** Shows the card visit an edit produced. */
  onVisitChange: (visit: CardVisit) => void;
  /** The surface is opening another card in place of this one. */
  busy?: boolean;
  onAskAgent?: (handoff: CrystalAgentHandoff) => void;
  onSaveView?: CardHost["saveView"];
  onPinToBoard?: CardHost["pinToBoard"];
  onSaveMetric?: () => void;
  onCertify?: () => void;
  variant?: ResultFrame;
  controls?: boolean;
  tools?: HTMLElement | null;
  /** A board can keep the active measure next to the period in its own header. */
  pickerSlot?: HTMLElement | null;
  expanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
}): ReactElement {
  const { payload, drillPath } = visit;
  // A tile reads its catalog only once its controls are asked for.
  const editable = controls ?? (variant === "analysis" || !!expanded);
  const directory = useQuery({ ...orgDirectoryQueryOptions, enabled: editable });
  const certified = useQuery({ ...certifiedUnitsQueryOptions, enabled: editable });
  const personal = useQuery({ ...personalMetricsQueryOptions, enabled: editable });
  const { mutate: rerun, reset: resetRerun, isPending: rerunning } = useRerunCardMutation();
  const [edits] = useState(createRequestCoordinator);
  const [drill, setDrill] = useState<DrillTarget | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const { exportCsv } = useCardExportCsv({ onExported: setNotice, onFailed: setActionError });

  // An edit in flight, its messages and the open real-name records all belong to this visit:
  // switching to another visit — even one sharing the same content-addressed `run_id` — ends them.
  // biome-ignore lint/correctness/useExhaustiveDependencies: visit 对象引用变化本身就是收尾的时机
  useLayoutEffect(
    () => () => {
      edits.invalidate();
      resetRerun();
      setActionError(null);
      setNotice(null);
      setDrill(null);
    },
    [visit, edits, resetRerun],
  );
  useLayoutEffect(() => {
    if (!busyExternal) return;
    edits.invalidate();
    resetRerun();
  }, [busyExternal, edits, resetRerun]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  const context = payload.controls;
  const availableMetrics = useMemo(
    () => [...(certified.data ?? []), ...(personal.data ?? [])],
    [certified.data, personal.data],
  );

  const host: CardHost = {
    edit: (patch, choose, nextDrillPath) => {
      const handle = edits.begin();
      if (!handle) return;
      setActionError(null);
      rerun(
        { input: { run_id: payload.run_id, ...patch }, signal: handle.signal },
        {
          onSuccess: (next) => {
            if (!edits.isCurrent(handle)) return;
            onVisitChange(cardVisit(next, nextDrillPath ? nextDrillPath(next) : []));
          },
          onError: (error) => {
            if (!edits.isCurrent(handle)) return;
            const failure = normalizeAppError(error);
            const ranking = failure.diagnostics?.[0]?.ranking;
            if (ranking && choose) return choose(ranking);
            setActionError(errorText(failure) ?? "重算失败，请稍后重试");
          },
        },
      );
    },
    busy: busyExternal || rerunning,
    feedback: { error: actionError, notice, dismiss: () => setActionError(null) },
    dimensions: context?.dimensions,
    orgHierarchy: context?.org_hierarchy,
    hierarchies: context?.hierarchies,
    membershipOnly: context?.membership_only,
    listDimensionValues: (column, signal) =>
      fetchCardDimensionValues({ run_id: payload.run_id, column }, signal),
    orgDirectory: directory.data,
    availableMetrics,
    exportCsv: () => {
      setActionError(null);
      exportCsv(payload.run_id);
    },
    ...definitionHost(payload.run_id),
    compareBaseline: (signal) => fetchBaseline(payload.run_id, signal),
    explain: (input, signal) => fetchAttribution({ run_id: payload.run_id, ...input }, signal),
    handoff: onAskAgent,
    drilldown: hasDrilldown(payload) ? (cell) => setDrill({ payload, cell }) : undefined,
    saveView: onSaveView,
    pinToBoard: onPinToBoard,
    saveMetric: onSaveMetric,
    certify: onCertify,
  };

  return (
    <>
      <CardSearchInput value={Magpie.SearchInput}>
        <CrystalBoxCard
          controls={controls}
          drillPath={drillPath}
          expanded={expanded}
          host={host}
          onExpandedChange={onExpandedChange}
          payload={payload}
          tools={tools}
          pickerSlot={pickerSlot}
          variant={variant}
          visitKey={visit}
        />
      </CardSearchInput>
      <RecordsSheet onClose={() => setDrill(null)} target={drill} />
    </>
  );
}
