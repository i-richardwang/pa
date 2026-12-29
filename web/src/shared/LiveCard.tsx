import { hasDrilldown, recordBlockReason } from "@pa/kernel/protocol";
import {
  type CardHost,
  CardToolbarKit,
  type CardVisit,
  type CrystalDrillCell,
  cardVisit,
  CrystalBoxCard,
  RECORD_BLOCK_TEXT,
} from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import { type ReactElement, useEffect, useLayoutEffect, useMemo, useState } from "react";
import { errorText, normalizeAppError } from "#/lib/errors";
import { createRequestCoordinator } from "#/lib/request_coordinator";
import {
  certifiedUnitsQueryOptions,
  fetchAttribution,
  fetchBaseline,
  fetchCardDimensionValues,
  orgDirectoryQueryOptions,
  personalMetricsQueryOptions,
  useRerunCardMutation,
} from "#/queries";
import {
  Button,
  Receipt,
  Segmented,
  QueryToolbar,
  QueryToolbarButton,
  isolateWorkspace,
} from "#/ui/index";
import { definitionHost } from "#/shared/definition_host";
import { useCardExportCsv } from "./use_card_export_csv";
import { QueryDrawer, QuerySheet } from "./QueryDrawer";
import { type DrillTarget, RecordsSheet } from "./RecordsSheet";

const cardToolbar = {
  Toolbar: QueryToolbar,
  ToolbarButton: QueryToolbarButton,
  Sheet: Receipt,
  QueryDrawer,
  EditorSheet: QuerySheet,
  Segmented,
};

const NOTICE_MS = 4000;

export function LiveCard({
  displaySlot,
  zoomSlot,
  visit,
  linkedCell,
  onVisitChange,
  busy: busyExternal = false,
  onSaveView,
  onPinToBoard,
  onSaveMetric,
  onCertify,
}: {
  displaySlot?: HTMLElement | null;
  zoomSlot?: HTMLElement | null;
  visit: CardVisit;
  linkedCell?: CrystalDrillCell & { dismiss: () => void };
  /** Shows the card visit an edit produced. */
  onVisitChange: (visit: CardVisit) => void;
  /** The surface is opening another card in place of this one. */
  busy?: boolean;
  onSaveView?: CardHost["saveView"];
  onPinToBoard?: CardHost["pinToBoard"];
  onSaveMetric?: () => void;
  onCertify?: () => void;
}): ReactElement {
  const { payload, drillPath } = visit;
  const directory = useQuery(orgDirectoryQueryOptions);
  const certified = useQuery(certifiedUnitsQueryOptions);
  const personal = useQuery(personalMetricsQueryOptions);
  const {
    mutate: rerun,
    reset: resetRerun,
    isPending: rerunning,
    variables,
  } = useRerunCardMutation();
  const [edits] = useState(createRequestCoordinator);
  const [drill, setDrill] = useState<DrillTarget | null>(null);
  const { stale } = payload;
  const blocked = linkedCell && recordBlockReason(payload, linkedCell.measure, linkedCell.row);
  const linked =
    linkedCell && !blocked
      ? { payload, cell: { measure: linkedCell.measure, row: linkedCell.row } }
      : undefined;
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

  type Edit = Parameters<NonNullable<CardHost["edit"]>>;
  function edit(
    patch: Edit[0] | { pin_mode: "latest" },
    choose?: Edit[1],
    nextDrillPath?: Edit[2],
  ) {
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
  }

  const groups = rerunning ? variables?.input.group_by : undefined;
  const target =
    groups?.length === 1 ? context?.dimensions?.find((d) => d.key === groups[0])?.title : undefined;
  const host: CardHost = {
    busyLabel: target ? `正在按${target}重算，仍显示上次结果` : undefined,
    edit,
    busy: busyExternal || rerunning,
    opening: busyExternal,
    feedback:
      linkedCell && blocked && blocked !== "stale" && !actionError && !notice
        ? {
            error: `链接中的明细当前不可查看。${RECORD_BLOCK_TEXT[blocked]}`,
            dismiss: linkedCell.dismiss,
          }
        : { error: actionError, notice, dismiss: () => setActionError(null) },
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
    isolatePreview: isolateWorkspace,
    compareBaseline: (signal) => fetchBaseline(payload.run_id, signal),
    explain: (input, signal) => fetchAttribution({ run_id: payload.run_id, ...input }, signal),
    drilldown: hasDrilldown(payload) ? (cell) => setDrill({ payload, cell }) : undefined,
    saveView: onSaveView,
    pinToBoard: onPinToBoard,
    saveMetric: onSaveMetric,
    certify: onCertify,
  };

  return (
    <>
      {stale && (
        <div className="flex flex-wrap items-center gap-2 text-caption text-ink-2">
          {blocked === "stale"
            ? "数据已更新，请在最新结果中重新选择明细。"
            : "数据已更新，这里仍是当时的结果。"}
          <Button
            disabled={busyExternal}
            loading={rerunning}
            onClick={() => edit({ pin_mode: "latest" })}
            size="xs"
            variant="tertiary"
          >
            查看最新结果
          </Button>
        </div>
      )}
      <CardToolbarKit value={{ ...cardToolbar, displaySlot, zoomSlot }}>
        <CrystalBoxCard drillPath={drillPath} host={host} payload={payload} visitKey={visit} />
      </CardToolbarKit>
      <RecordsSheet
        onClose={() => {
          setDrill(null);
          if (linked) linkedCell?.dismiss();
        }}
        target={linked ?? drill}
      />
    </>
  );
}
