import type {
  BaselineComparison,
  ClockSpec,
  CrystalAgentHandoff,
  CrystalBoxPayload,
  OrgScope,
  ViewFilter,
} from "@pa/kernel/protocol";
import {
  CrystalBoxCard,
  clockValue,
  lastClockPoint,
  shiftMonth,
  trailingMonths,
} from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import { CalendarIcon, ChevronDownIcon } from "lucide-react";
import { type ReactElement, type ReactNode, useMemo, useState } from "react";
import { downloadText } from "#/lib/download";
import { errorText } from "#/lib/errors";
import {
  useCompareBaselineMutation,
  useExportCsvMutation,
  useRerunCardMutation,
  workspaceQueryOptions,
} from "#/queries";
import {
  Button,
  Dialog,
  DialogPopup,
  DialogTitle,
  MonthPickerDialog,
  MonthRangePickerDialog,
  Popover,
  PopoverPopup,
  PopoverTrigger,
} from "#/ui/index";
import {
  cardSourceIds,
  activeGroupBy,
  dimensionsForCard,
  nextDrillDimension,
  upsertViewFilter,
} from "./dimension_catalog";
import { type DrillTarget, RecordsSheet } from "./RecordsSheet";

const NOTICE_MS = 4000;
const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])/;

function anchorMonthOf(payload: CrystalBoxPayload): string {
  const last = lastClockPoint(payload);
  const match = last ? MONTH_RE.exec(last) : null;
  if (match) return `${match[1]}-${match[2]}`;
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

function ClockPickerControl({
  payload,
  disabled,
  onSelect,
}: {
  payload: CrystalBoxPayload;
  disabled: boolean;
  onSelect: (clock: ClockSpec) => void;
}): ReactElement {
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [monthOpen, setMonthOpen] = useState(false);
  const [rangeOpen, setRangeOpen] = useState(false);
  const anchor = anchorMonthOf(payload);
  const rangeInitial =
    payload.clock.kind === "range" &&
    MONTH_RE.test(payload.clock.from) &&
    MONTH_RE.test(payload.clock.to)
      ? { from: payload.clock.from.slice(0, 7), to: payload.clock.to.slice(0, 7) }
      : { from: shiftMonth(anchor, -5), to: anchor };

  function pick(clock: ClockSpec): void {
    setPopoverOpen(false);
    onSelect(clock);
  }

  return (
    <>
      <Popover onOpenChange={setPopoverOpen} open={popoverOpen}>
        <PopoverTrigger
          render={
            <button
              className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-trans-10 px-2 py-0.5 text-2xs text-secondary hover:bg-trans-5 disabled:cursor-default disabled:opacity-50 pa-focus"
              disabled={disabled}
              type="button"
            />
          }
        >
          <CalendarIcon aria-hidden="true" className="size-3" />
          <span>观察时点</span>
          <span className="text-primary tabular-nums">{clockValue(payload)}</span>
          <ChevronDownIcon aria-hidden="true" className="size-3" />
        </PopoverTrigger>
        <PopoverPopup align="start" className="w-56 p-2">
          <div className="flex flex-col gap-0.5">
            <Button
              className="justify-start"
              onClick={() => pick({ kind: "latest" })}
              size="xs"
              variant="tertiary"
            >
              最新一期（{anchor}）
            </Button>
            <Button
              className="justify-start"
              onClick={() => pick(trailingMonths(anchor, 3))}
              size="xs"
              variant="tertiary"
            >
              近 3 个月趋势
            </Button>
            <Button
              className="justify-start"
              onClick={() => pick(trailingMonths(anchor, 6))}
              size="xs"
              variant="tertiary"
            >
              近 6 个月趋势
            </Button>
            <Button
              className="justify-start"
              onClick={() => pick(trailingMonths(anchor, 12))}
              size="xs"
              variant="tertiary"
            >
              近 12 个月趋势
            </Button>
            <Button
              className="justify-start"
              onClick={() =>
                pick({
                  kind: "range",
                  from: `${anchor.slice(0, 4)}-01`,
                  to: anchor,
                  grain: "month",
                })
              }
              size="xs"
              variant="tertiary"
            >
              今年以来（{anchor.slice(0, 4)}-01 至 {anchor}）
            </Button>
            <div className="my-1 border-trans-10 border-t" />
            <Button
              className="justify-start"
              onClick={() => {
                setPopoverOpen(false);
                setMonthOpen(true);
              }}
              size="xs"
              variant="tertiary"
            >
              选择指定月份…
            </Button>
            <Button
              className="justify-start"
              onClick={() => {
                setPopoverOpen(false);
                setRangeOpen(true);
              }}
              size="xs"
              variant="tertiary"
            >
              选择月份区间…
            </Button>
          </div>
        </PopoverPopup>
      </Popover>
      <MonthPickerDialog
        current={anchor}
        label="观察月份"
        onOpenChange={setMonthOpen}
        onValueChange={(month) => onSelect({ kind: "point", at: month })}
        open={monthOpen}
        value={anchor}
      />
      <MonthRangePickerDialog
        current={anchor}
        fromLabel="起始月份"
        label="观察月份区间"
        onOpenChange={setRangeOpen}
        onValueChange={({ from, to }) => onSelect({ kind: "range", from, to, grain: "month" })}
        open={rangeOpen}
        toLabel="结束月份"
        value={rangeInitial}
      />
    </>
  );
}

/**
 * One CrystalBox card with its console actions: visual clock picker, Chinese dimension switcher,
 * filter removal, org hierarchy drill-down, certified baseline, CSV export and per-cell records.
 * Every action re-checks the caller's live grant.
 */
export function LiveCard({
  payload,
  onPayloadChange,
  onAskAgent,
  orgOverride,
  onDrillGroup,
  variant = "default",
  showControls,
  busyExternal = false,
  footer,
  ribbon,
  compareTo,
}: {
  payload: CrystalBoxPayload;
  onPayloadChange: (
    payload: CrystalBoxPayload,
    compare?: import("#/queries").RerunCardInput["compare_to"],
  ) => void;
  onAskAgent?: (handoff: CrystalAgentHandoff) => void;
  orgOverride?: OrgScope;
  onDrillGroup?: (info: {
    columnKey: string;
    value: string;
    nextKey: string;
    nextTitle: string;
  }) => void;
  variant?: "default" | "tile";
  showControls?: boolean;
  busyExternal?: boolean;
  footer?: ReactNode;
  ribbon?: ReactNode;
  compareTo?: import("#/queries").RerunCardInput["compare_to"];
}): ReactElement {
  const workspace = useQuery(workspaceQueryOptions);
  const rerun = useRerunCardMutation();
  const compare = useCompareBaselineMutation();
  const exportCsv = useExportCsvMutation();
  const [fullscreen, setFullscreen] = useState(false);
  const [drill, setDrill] = useState<DrillTarget | null>(null);
  const [baseline, setBaseline] = useState<{ runId: string; data: BaselineComparison } | null>(
    null,
  );
  const [baselineOpen, setBaselineOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const dimensionOptions = useMemo(
    () => dimensionsForCard(payload, workspace.data?.sources ?? []),
    [payload, workspace.data?.sources],
  );
  const currentGroupBy = useMemo(() => activeGroupBy(payload), [payload]);
  const canSliceView = Boolean(payload.view_spec || payload.trust_badge === "certified");
  const drillTarget = useMemo(
    () =>
      canSliceView
        ? nextDrillDimension(
            currentGroupBy,
            dimensionOptions,
            workspace.data?.sources.filter((s) =>
              cardSourceIds(payload, workspace.data?.sources ?? []).includes(s.id),
            ),
          )
        : undefined,
    [canSliceView, currentGroupBy, dimensionOptions, payload, workspace.data?.sources],
  );

  function flash(message: string): void {
    setNotice(message);
    setTimeout(() => setNotice((current) => (current === message ? null : current)), NOTICE_MS);
  }

  function runEdit(
    edit:
      | { clock: unknown }
      | { params: Record<string, unknown> }
      | { group_by: string[]; filters?: ViewFilter[] }
      | { filters: ViewFilter[] },
  ): void {
    setActionError(null);
    rerun.mutate(
      {
        run_id: payload.run_id,
        compare_to: compareTo,
        ...edit,
        ...(orgOverride !== undefined && { org_override: orgOverride }),
      },
      {
        onSuccess: (next) => {
          setBaselineOpen(false);
          onPayloadChange(next, compareTo);
        },
        onError: (error) => setActionError(errorText(error) ?? "重算失败，请稍后重试"),
      },
    );
  }

  function handleEditGroupBy(groupBy: string[]): void {
    const dimParam = payload.param_defs.find((p) => p.type === "dimensions");
    if (!payload.view_spec && dimParam) {
      runEdit({ params: { ...payload.params, [dimParam.name]: groupBy } });
      return;
    }
    runEdit({ group_by: groupBy });
  }

  function handleRemoveFilter(index: number): void {
    const existing = payload.view_spec?.filters ?? [];
    const next = existing.filter((_, i) => i !== index);
    runEdit({ filters: next });
  }

  function handleDrillGroup(columnKey: string, value: string): void {
    if (!drillTarget || drillTarget.columnKey !== columnKey) return;
    if (onDrillGroup) {
      onDrillGroup({
        columnKey,
        value,
        nextKey: drillTarget.nextKey,
        nextTitle: drillTarget.nextTitle,
      });
      return;
    }
    const nextGroupBy = currentGroupBy.map((k) => (k === columnKey ? drillTarget.nextKey : k));
    const nextFilters = upsertViewFilter(payload.view_spec?.filters ?? [], columnKey, [value]);
    runEdit({ group_by: nextGroupBy, filters: nextFilters });
  }

  function toggleBaseline(): void {
    if (baselineOpen) {
      setBaselineOpen(false);
      return;
    }
    setBaselineOpen(true);
    if (baseline?.runId === payload.run_id) return;
    compare.mutate(payload.run_id, {
      onSuccess: (data) => setBaseline({ runId: payload.run_id, data }),
    });
  }

  function handleExport(): void {
    setActionError(null);
    exportCsv.mutate(payload.run_id, {
      onSuccess: (csv) => {
        downloadText(csv.filename, csv.content, csv.mime_type);
        flash(`已导出 ${csv.filename}`);
      },
      onError: (error) => setActionError(errorText(error) ?? "导出 CSV 失败"),
    });
  }

  const currentBaseline = baseline?.runId === payload.run_id ? baseline.data : null;
  const busy = busyExternal || rerun.isPending || exportCsv.isPending;

  const card = (
    <CrystalBoxCard
      actionError={actionError}
      actionNotice={notice}
      baseline={baselineOpen ? currentBaseline : null}
      baselineError={baselineOpen ? errorText(compare.error) : null}
      baselineLoading={baselineOpen && compare.isPending}
      busy={busy}
      activeFilters={ribbon ? [] : undefined}
      clockControl={
        <>
          {" "}
          {ribbon}
          <ClockPickerControl
            disabled={busy}
            onSelect={(clock) => runEdit({ clock })}
            payload={payload}
          />
        </>
      }
      dimensionOptions={dimensionOptions}
      drillableDimension={
        drillTarget
          ? { columnKey: drillTarget.columnKey, nextTitle: drillTarget.nextTitle }
          : undefined
      }
      fullscreen={fullscreen}
      onAskAgent={onAskAgent}
      onCompareBaseline={payload.trust_badge === "certified" ? undefined : toggleBaseline}
      onDismissActionError={() => setActionError(null)}
      onDrilldown={payload.can_drilldown ? (cell) => setDrill({ payload, cell }) : undefined}
      onDrillGroup={drillTarget ? handleDrillGroup : undefined}
      onEditClock={(clock) => runEdit({ clock })}
      onEditGroupBy={
        canSliceView || payload.param_defs.some((p) => p.type === "dimensions")
          ? handleEditGroupBy
          : undefined
      }
      onEditParam={(name, value) => runEdit({ params: { ...payload.params, [name]: value } })}
      onExportCsv={handleExport}
      onRemoveFilter={canSliceView ? handleRemoveFilter : undefined}
      onToggleFullscreen={variant === "tile" ? undefined : () => setFullscreen((value) => !value)}
      payload={payload}
      showControls={showControls}
      variant={variant}
      tileCaliberInHeader={variant === "tile"}
    />
  );
  const records = <RecordsSheet onClose={() => setDrill(null)} target={drill} />;
  return (
    <div className="flex flex-col gap-2">
      {fullscreen ? (
        <Dialog open onOpenChange={setFullscreen}>
          <DialogPopup showCloseButton={false} variant="fullscreen">
            <DialogTitle className="sr-only">{payload.title} · 全屏预览</DialogTitle>
            <div className="mx-auto max-w-screen-2xl">
              {card}
              {records}
            </div>
          </DialogPopup>
        </Dialog>
      ) : (
        <>
          {card}
          {records}
        </>
      )}
      {footer}
    </div>
  );
}
