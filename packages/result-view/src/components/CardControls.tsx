import { agentHandoff, cardCalls, type CrystalBoxPayload, regroupable } from "@pa/kernel/protocol";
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
  Plus,
  Sparkles,
} from "lucide-react";
import { type ComponentType, type ReactNode, useState } from "react";
import type { CardHost } from "../card_host.ts";
import { clockSummary } from "../compiler/crystal_live.ts";
import { orgDrillBack, sortable } from "../view_edit.ts";
import { chip, chipButton, ControlPopup, menuItem } from "./control_kit.tsx";
import { ClockPanel } from "./controls/ClockPanel.tsx";
import { ComparePanel, compareSummary } from "./controls/ComparePanel.tsx";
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
  /** The value reads without its label. */
  hideLabel?: boolean | "narrow";
  Panel: ComponentType<PanelProps>;
}

/** The conditions the host lets this view be given, in the order they are read. */
function conditionsOf({ payload, host }: ControlProps): Condition[] {
  const { orgDirectory: directory, dimensions = [], availableMetrics = [] } = host;
  const { metrics } = payload.view_spec;
  const org = directory && directory.organizations.length + directory.departments.length > 0;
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
    ...(org
      ? [
          {
            key: "org",
            label: "组织范围",
            icon: <Building2 />,
            popupLabel: "选择组织范围",
            wide: true,
            value: orgSummary({ payload, host }),
            hideLabel: true,
            Panel: OrgPanel,
          },
        ]
      : []),
    ...(regroupable(payload) && dimensions.some((d) => d.groupable)
      ? [
          {
            key: "group",
            label: "分组",
            icon: <Layers />,
            popupLabel: "选择分组维度",
            value: groupSummary({ payload, host }),
            hideLabel: "narrow" as const,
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
    ...(dimensions.length > 0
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
    ...(sortable(payload)
      ? [
          {
            key: "sort",
            label: "排序",
            icon: <ArrowDownUp />,
            offer: limitable(payload) ? "排序与前 N 项" : undefined,
            popupLabel: limitable(payload) ? "排序与前 N 项" : "排序",
            value: sortSummary({ payload, host }),
            Panel: SortPanel,
          },
        ]
      : []),
    ...(availableMetrics.length > 0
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
  ];
}

/** What a card that cannot be changed still says about the figures: the groups show by themselves. */
const stated = (props: ControlProps) =>
  [
    {
      key: "clock",
      icon: <Calendar />,
      value: clockSummary(props.payload.clock, props.payload.meta.clock_points),
    },
    { key: "org", icon: <Building2 />, value: orgSummary(props) },
    { key: "compare", icon: <GitCompareArrows />, value: compareSummary(props.payload) },
    { key: "sort", icon: <ArrowDownUp />, value: sortSummary(props) },
  ].filter(({ value }) => value);

/** What the card's metrics were called with; their grouping is a condition of the view. */
function argumentsOf(payload: CrystalBoxPayload) {
  const calls = cardCalls(payload);
  return calls.flatMap(({ key: measure, title, bound_args }) =>
    Object.entries(bound_args).flatMap(([name, { value, ...arg }]) =>
      arg.type === "dimensions"
        ? []
        : [
            {
              measure,
              value,
              def: {
                name,
                type: arg.type,
                title: calls.length > 1 ? `${title} · ${arg.title}` : arg.title,
              },
            },
          ],
    ),
  );
}

export function showsControls(payload: CrystalBoxPayload, host: CardHost): boolean {
  return Boolean(
    host.edit ||
      host.handoff ||
      stated({ payload, host }).length > 0 ||
      argumentsOf(payload).length > 0 ||
      payload.view_spec.filters?.length ||
      (payload.can_drilldown && !host.drilldown),
  );
}

type Editable = ControlProps & { edit: NonNullable<CardHost["edit"]> };

function ConditionChip({ condition, ...editable }: Editable & { condition: Condition }) {
  const [open, setOpen] = useState(false);
  const { icon, label, hideLabel, value, popupLabel, wide, Panel } = condition;
  return (
    <ControlPopup
      icon={icon}
      label={label}
      hideLabel={hideLabel}
      value={value}
      popupLabel={popupLabel}
      wide={wide}
      open={open}
      onOpenChange={setOpen}
      disabled={editable.host.busy}
    >
      <Panel {...editable} close={() => setOpen(false)} />
    </ControlPopup>
  );
}

/** What the view is not set to yet: picked from a list, then set in the same popup. */
function AddCondition({ conditions, ...editable }: Editable & { conditions: Condition[] }) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const condition = conditions.find((c) => c.key === picked);
  return (
    <ControlPopup
      icon={<Plus />}
      label="添加"
      plain
      popupLabel={condition?.popupLabel ?? "添加条件"}
      wide={condition?.wide}
      open={open}
      onOpenChange={(next) => {
        setPicked(null);
        setOpen(next);
      }}
      disabled={editable.host.busy}
    >
      {condition ? (
        <condition.Panel {...editable} close={() => setOpen(false)} />
      ) : (
        <div className="flex flex-col gap-0.5">
          {conditions.map(({ key, label, offer = label, icon }) => (
            <button key={key} type="button" className={menuItem} onClick={() => setPicked(key)}>
              <span className="inline-flex items-center gap-2 [&_svg]:size-3.5 [&_svg]:text-secondary">
                {icon}
                {offer}
              </span>
              <ChevronRight className="size-3.5 text-tertiary" />
            </button>
          ))}
        </div>
      )}
    </ControlPopup>
  );
}

/** A button without a frame, lined up by its icon where a narrow card starts a row with it. */
const unframed = "max-w-full @max-lg:-ml-1.5";

/**
 * The card's query controls: every one edits the view through `host.edit`. What only changes how
 * the result is read stands at the end of the same row, where it stays while the result changes.
 */
export function CardControls({ payload, host, children }: ControlProps & { children?: ReactNode }) {
  const { edit } = host;
  const back = orgDrillBack(payload, host);
  const conditions = edit ? conditionsOf({ payload, host }) : [];
  const unset = conditions.filter((c) => !c.value);
  return (
    <section
      aria-label="查询控件"
      data-capsules="live"
      className={`@container flex flex-wrap items-center gap-1.5 ${edit ? "" : "-ml-1.5"}`}
    >
      {!edit &&
        stated({ payload, host }).map(({ key, icon, value }) => (
          <span key={key} className={chip}>
            {icon}
            <span className="truncate text-primary tabular-nums">{value}</span>
          </span>
        ))}
      {edit &&
        conditions
          .filter((c) => c.value)
          .map((condition) => (
            <ConditionChip
              key={condition.key}
              condition={condition}
              payload={payload}
              host={host}
              edit={edit}
            />
          ))}
      <FilterChips payload={payload} host={host} />
      {argumentsOf(payload).map(({ measure, def, value }) => (
        <ParamCapsule
          key={`${measure}.${def.name}`}
          def={def}
          value={value}
          disabled={host.busy}
          onSubmit={edit ? (value) => edit({ measure, params: { [def.name]: value } }) : undefined}
        />
      ))}
      {edit && unset.length > 0 && (
        <div className={unframed}>
          <AddCondition conditions={unset} payload={payload} host={host} edit={edit} />
        </div>
      )}
      {back && edit && (
        <button
          type="button"
          disabled={host.busy}
          title={`${back.value} · 按${back.level}`}
          className={`${chipButton} ${unframed}`}
          onClick={() => edit(back.patch)}
        >
          <ArrowLeft />
          返回{back.parent}
        </button>
      )}
      {/* Borderless buttons line up with the card by their icons; framed chips by their frames. */}
      <div className="-mr-1.5 ml-auto flex max-w-[calc(100%+var(--spacing)*1.5)] flex-wrap items-center justify-end empty:hidden">
        {host.handoff && (
          <button
            type="button"
            disabled={host.busy}
            onClick={() => host.handoff?.(agentHandoff(payload))}
            className={chipButton}
          >
            <Sparkles />让 AI 调整
          </button>
        )}
        {children}
      </div>
    </section>
  );
}
