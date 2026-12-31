import {
  cardArguments,
  cardGrouping,
  own,
  clockSummary,
  type CrystalBoxPayload,
  regroupable,
} from "@pa/kernel/protocol";
import {
  ArrowDownUp,
  ArrowLeft,
  Building2,
  Calendar,
  ChevronRight,
  Filter,
  GitCompareArrows,
  Layers,
  ListPlus,
  SlidersHorizontal,
} from "lucide-react";
import { type ComponentType, type ReactNode, useContext, useState } from "react";
import type { CardHost } from "../card_host.ts";
import { allDrillBacks, type DrillBack, type DrillHistoryEntry, sortable } from "../view_edit.ts";
import type { MenuEntry, ToolPlacement } from "./CardToolbar.tsx";
import { usePanelNavigation } from "./use_panel_navigation.ts";
import { CardPopup } from "./CardPopup.tsx";
import { compareSummary } from "./ComparisonView.tsx";
import {
  chip,
  chipButton,
  ControlPopup,
  iconTrigger,
  menuItem,
  PanelBack,
  QueryActionRef,
} from "./control_kit.tsx";
import { ClockPanel } from "./controls/ClockPanel.tsx";
import { ComparePanel } from "./controls/ComparePanel.tsx";
import type { ControlProps, PanelProps } from "./controls/control_props.ts";
import { GroupPanel, groupSummary } from "./controls/GroupPanel.tsx";
import { MetricsPanel } from "./controls/MetricsPanel.tsx";
import { OrgPanel, orgSummary } from "./controls/OrgPanel.tsx";
import { ParamCapsule } from "./controls/ParamCapsule.tsx";
import { limitable, SortPanel, sortSummary } from "./controls/SortPanel.tsx";
import { FilterChips, FilterPanel } from "./FilterControl.tsx";

/** One thing the view can be set to, with the panel that sets it. */
interface Condition {
  key: string;
  label: string;
  icon: ReactNode;
  /** What 「添加」 calls it, where that is more than its label. */
  offer?: string;
  popupLabel: string;
  wide?: boolean;
  /** What it is set to; one that is not set takes no room and is offered under 「添加」. */
  value?: string;
  readOnly?: boolean;
  /** The value reads without its label. */
  hideLabel?: boolean | "narrow";
  Panel: ComponentType<PanelProps>;
}

function conditionsOf(props: ControlProps): Condition[] {
  const { payload, host } = props;
  const { orgDirectory: directory, availableMetrics = [] } = host;
  const dimensions = host.dimensions ?? payload.controls?.dimensions ?? [];
  const { metrics } = payload.view_spec;
  const hasOrgItems =
    Boolean(directory) && directory!.organizations.length + directory!.departments.length > 0;
  const org = Boolean(directory) && (hasOrgItems || Boolean(payload.view_spec.org_scope?.length));
  const { fixed, extra } = cardGrouping(payload);
  const canGroup =
    Boolean(host.edit) &&
    regroupable(payload) &&
    (extra.length > 0 || dimensions.some((d) => d.groupable && !fixed.includes(d.key)));
  return [
    {
      key: "clock",
      label: "观察时点",
      icon: <Calendar />,
      popupLabel: "选择观察时点",
      value: clockSummary(payload.clock, payload.meta.clock_points),
      hideLabel: true,
      Panel: ClockPanel,
    },
    {
      key: "org",
      label: "组织范围",
      icon: <Building2 />,
      popupLabel: "选择组织范围",
      wide: true,
      value: orgSummary(props),
      readOnly: !org,
      hideLabel: true,
      Panel: OrgPanel,
    },
    ...(host.edit && availableMetrics.length > 0
      ? [
          {
            key: "metrics",
            label: "指标",
            icon: <ListPlus />,
            popupLabel: "增减指标",
            wide: true,
            value: metrics.length > 1 ? `${metrics.length} 项` : undefined,
            Panel: MetricsPanel,
          },
        ]
      : []),
    ...(canGroup
      ? [
          {
            key: "group",
            label: "分组",
            icon: <Layers />,
            popupLabel: "选择分组维度",
            value: groupSummary({ payload, host }) ?? "整体",
            Panel: GroupPanel,
          },
        ]
      : []),
    {
      key: "compare",
      label: "对比",
      icon: <GitCompareArrows />,
      popupLabel: "选择对比方式",
      value: compareSummary(payload),
      hideLabel: "narrow",
      Panel: ComparePanel,
    },
    ...(host.edit && dimensions.length > 0
      ? [
          {
            key: "filter",
            label: "筛选",
            icon: <Filter />,
            popupLabel: "添加筛选",
            Panel: FilterPanel,
          },
        ]
      : []),
    {
      key: "sort",
      label: "排名",
      icon: <ArrowDownUp />,
      offer: limitable(payload) ? "排名与前 N 项" : undefined,
      popupLabel: limitable(payload) ? "排名与前 N 项" : "排名",
      value: sortSummary(props),
      readOnly: !sortable(payload),
      Panel: SortPanel,
    },
  ];
}

type Argument = ReturnType<typeof cardArguments>[number];

function isImplicit(payload: CrystalBoxPayload, { has_default, def, unit_id, measure }: Argument) {
  if (!has_default) return false;
  const { metrics } = payload.view_spec;
  const ref =
    metrics.find((r) => r.as === measure && r.unit_id === unit_id) ??
    metrics.find((r) => !r.as && r.unit_id === unit_id);
  return own(ref?.params ?? {}, def.name) == null;
}

/** A single default (e.g. a cohort year) is useful in place. Several share one disclosure. */
function ArgumentControls({ payload, host: { edit, busy } }: ControlProps) {
  const [open, setOpen] = useState(false);
  const defaults: ReactNode[] = [];
  const chosen: ReactNode[] = [];
  for (const arg of cardArguments(payload)) {
    const { measure, def, value, has_default } = arg;
    const implicit = isImplicit(payload, arg);
    const change = (next: unknown) => {
      setOpen(false);
      edit?.({ measure, params: { [def.name]: next } });
    };
    (implicit ? defaults : chosen).push(
      <ParamCapsule
        key={`${measure}.${def.name}`}
        def={def}
        value={value}
        disabled={busy}
        onReset={edit && has_default && !implicit ? () => change(null) : undefined}
        onSubmit={edit && change}
      />,
    );
  }
  return (
    <>
      {chosen}
      {defaults.length < 2 ? (
        defaults
      ) : (
        <ControlPopup
          icon={<SlidersHorizontal />}
          label="默认口径"
          value={`${defaults.length} 项`}
          popupLabel="默认口径"
          open={open}
          onOpenChange={setOpen}
          disabled={busy}
        >
          <div className="flex flex-col items-start gap-1.5">{defaults}</div>
        </ControlPopup>
      )}
    </>
  );
}

type Editable = ControlProps & { edit: NonNullable<CardHost["edit"]> };

function ConditionChip({ condition, ...editable }: Editable & { condition: Condition }) {
  const [open, setOpen] = useState(false);
  const { label, hideLabel, value, popupLabel, wide, Panel } = condition;
  return (
    <ControlPopup
      icon={condition.key === "clock" ? condition.icon : undefined}
      label={label}
      hideLabel={hideLabel}
      value={value}
      compactValue={condition.key === "group" && !groupSummary(editable)}
      popupLabel={popupLabel}
      wide={wide}
      open={open}
      onOpenChange={setOpen}
      disabled={editable.host.busy}
    >
      {(navigation) => <Panel {...editable} navigation={navigation} close={() => setOpen(false)} />}
    </ControlPopup>
  );
}

const dockLabels: Record<string, string> = {
  clock: "时点",
  group: "分组",
  metrics: "指标",
  filter: "筛选",
  sort: "排名",
};

function DockCondition({
  condition,
  focusTarget,
  ...editable
}: Editable & { condition: Condition; focusTarget: boolean }) {
  const [open, setOpen] = useState(false);
  const { key, icon, Panel, popupLabel, wide } = condition;
  const actionRef = useContext(QueryActionRef);
  return (
    <CardPopup
      toolbar={dockLabels[key]}
      triggerRef={focusTarget ? actionRef : undefined}
      trigger={icon}
      title={popupLabel}
      label={popupLabel}
      className={iconTrigger}
      wide={wide}
      open={open}
      onOpenChange={setOpen}
      disabled={editable.host.busy}
    >
      <Panel {...editable} close={() => setOpen(false)} />
    </CardPopup>
  );
}

/** The complete set of available edits, including those the summary also opens directly. */
function QuerySettings({ conditions, ...editable }: Editable & { conditions: Condition[] }) {
  const {
    open,
    changeOpen,
    selected: condition,
    back,
    enter,
    rowRef,
  } = usePanelNavigation(conditions, editable.host.busy);
  const actionRef = useContext(QueryActionRef);
  return (
    <CardPopup
      triggerRef={actionRef}
      toolbar="调整"
      className={iconTrigger}
      title="调整查询"
      trigger={<SlidersHorizontal />}
      label={condition?.popupLabel ?? "调整查询"}
      wide={condition?.wide}
      open={open}
      onOpenChange={changeOpen}
      disabled={editable.host.busy}
    >
      {(navigation) =>
        condition ? (
          <condition.Panel
            {...editable}
            close={() => changeOpen(false)}
            navigation={<PanelBack label="调整查询" title={condition.label} onBack={back} />}
          />
        ) : (
          <div className="flex flex-col gap-0.5">
            {navigation ?? (
              <div className="px-2 pb-1 text-xs font-medium text-primary">调整查询</div>
            )}
            {conditions.map((item) => {
              const { key, label, offer = label, icon, value } = item;
              return (
                <button
                  key={key}
                  ref={rowRef(key)}
                  type="button"
                  aria-label={offer}
                  className={`${menuItem} min-h-8 pointer-coarse:min-h-10`}
                  onClick={() => enter(item)}
                >
                  <span className="inline-flex shrink-0 items-center gap-2 [&_svg]:size-3.5 [&_svg]:text-secondary">
                    {icon}
                    {offer}
                  </span>
                  <span
                    className="ml-auto min-w-0 truncate text-secondary tabular-nums"
                    title={value}
                  >
                    {value}
                  </span>
                  <ChevronRight className="size-3.5 shrink-0 text-tertiary" />
                </button>
              );
            })}
          </div>
        )
      }
    </CardPopup>
  );
}

/** Active query values are editable in place. The drawing picker changes only the presentation. */
export function queryControls({
  tools,
  hasTableSort,
  payload,
  host,
  drillHistory,
  onDrillBack,
  children,
}: ControlProps & {
  tools: ToolPlacement;
  drillHistory?: readonly DrillHistoryEntry[];
  onDrillBack?: (back: DrillBack) => void;
  children?: ReactNode;
}) {
  const { edit } = host;
  const compact = tools === "drawer";
  const backs = allDrillBacks(payload, host, drillHistory);
  const conditions = conditionsOf({ payload, host });
  const editable = conditions.filter((c) => !c.readOnly);
  const focusKey = editable.some((c) => c.key === "filter") ? "filter" : "clock";
  const active = conditions.filter(
    (c) => c.value && !(compact && c.key === "group" && !groupSummary({ payload, host })),
  );
  const primary = (c: Condition) => c.key === "clock" || c.key === "group" || c.key === "metrics";
  const renderCondition = (condition: Condition) =>
    edit && !condition.readOnly ? (
      <ConditionChip
        key={condition.key}
        hasTableSort={hasTableSort}
        condition={condition}
        payload={payload}
        host={host}
        edit={edit}
      />
    ) : (
      <span key={condition.key} className={chip}>
        <span className="wrap-anywhere text-primary tabular-nums">{condition.value}</span>
      </span>
    );
  const controls = edit ? { host, edit, payload, hasTableSort } : null;
  const overflow: MenuEntry[] =
    tools !== "inline" && controls
      ? editable
          .filter((c) => compact || !dockLabels[c.key])
          .map(({ key, label, value, icon, popupLabel, wide, Panel }) => ({
            summary: value,
            key,
            label,
            icon,
            popupLabel,
            wide,
            disabled: host.busy,
            panel: (close, navigation) => (
              <Panel {...controls} close={close} navigation={navigation} />
            ),
          }))
      : [];
  return {
    overflow,
    settings: compact ? null : tools !== "inline" && controls ? (
      Object.keys(dockLabels).map((key) => {
        const condition = editable.find((c) => c.key === key);
        return (
          condition && (
            <DockCondition
              key={key}
              condition={condition}
              focusTarget={key === focusKey}
              {...controls}
            />
          )
        );
      })
    ) : edit && editable.length > 0 ? (
      <QuerySettings
        hasTableSort={hasTableSort}
        conditions={editable}
        payload={payload}
        host={host}
        edit={edit}
      />
    ) : null,
    summary: (
      <section aria-label="查询控件" data-capsules="live" className="pa-query">
        <fieldset aria-label="查询摘要" className="pa-query-facts">
          {active.filter(primary).map(renderCondition)}
        </fieldset>
        <div className="pa-query-context">
          {active.filter((c) => !primary(c)).map(renderCondition)}
          <FilterChips payload={payload} host={host} />
          <ArgumentControls payload={payload} host={host} />
          {children}
          {edit &&
            backs.map((back) => (
              <button
                key={`${back.parent}:${back.level}:${back.value}`}
                type="button"
                disabled={host.busy}
                title={`${back.value} · 按${back.level}`}
                className={chipButton}
                onClick={() => (onDrillBack ? onDrillBack(back) : edit(back.patch))}
              >
                <ArrowLeft />
                返回{back.parent}
              </button>
            ))}
        </div>
      </section>
    ),
  };
}
