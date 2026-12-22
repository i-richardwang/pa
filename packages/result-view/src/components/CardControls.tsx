import { agentHandoff, type CrystalBoxPayload } from "@pa/kernel/protocol";
import { ArrowLeft, Calendar, Info, Sparkles } from "lucide-react";
import type { CardHost } from "../card_host.ts";
import { clockValue } from "../compiler/crystal_live.ts";
import { orgDrillBack, regroupable, sortable } from "../view_edit.ts";
import { ActionButton } from "./ActionButton.tsx";
import { pill, pillButton } from "./control_kit.tsx";
import { ClockControl } from "./controls/ClockControl.tsx";
import { CompareControl } from "./controls/CompareControl.tsx";
import type { ControlProps } from "./controls/control_props.ts";
import { GroupControl } from "./controls/GroupControl.tsx";
import { MetricsControl } from "./controls/MetricsControl.tsx";
import { OrgControl } from "./controls/OrgControl.tsx";
import { ParamCapsule } from "./controls/ParamCapsule.tsx";
import { SortControl } from "./controls/SortControl.tsx";
import { FilterControl } from "./FilterControl.tsx";

const DRILL_HINT = "实名明细需在 PA Web 控制台查看";

export function showsControls(payload: CrystalBoxPayload, host: CardHost): boolean {
  return Boolean(
    host.edit ||
      host.handoff ||
      payload.param_defs.length > 0 ||
      payload.view_spec.filters?.length ||
      (payload.can_drilldown && !host.drilldown),
  );
}

/** The card's query controls: every one edits the view through `host.edit`. */
export function CardControls({ payload, host }: ControlProps) {
  const { edit } = host;
  const back = orgDrillBack(payload, host);
  const params = payload.param_defs.filter((def) => def.type !== "dimensions");
  const directory = host.orgDirectory;
  return (
    <section
      aria-label="查询控件"
      data-capsules="live"
      className="flex flex-wrap items-center gap-1.5"
    >
      {edit && directory && directory.organizations.length + directory.departments.length > 0 && (
        <OrgControl payload={payload} host={host} edit={edit} />
      )}
      {edit ? (
        <ClockControl payload={payload} host={host} edit={edit} />
      ) : (
        <span className={pill}>
          <Calendar />
          <span className="tabular-nums">{clockValue(payload)}</span>
        </span>
      )}
      {edit && <CompareControl payload={payload} host={host} edit={edit} />}
      {edit && regroupable(payload) && host.dimensions?.some((d) => d.groupable) && (
        <GroupControl payload={payload} host={host} edit={edit} />
      )}
      <FilterControl payload={payload} host={host} />
      {edit && sortable(payload) && <SortControl payload={payload} host={host} edit={edit} />}
      {edit && (host.availableMetrics?.length ?? 0) > 0 && (
        <MetricsControl payload={payload} host={host} edit={edit} />
      )}
      {params.map((def) => (
        <ParamCapsule
          key={def.name}
          def={def}
          value={payload.params[def.name] ?? def.default}
          disabled={host.busy}
          onSubmit={edit ? (value) => edit({ params: { [def.name]: value } }) : undefined}
        />
      ))}
      {back && edit && (
        <span className="inline-flex items-center gap-1">
          <span className={`${pill} bg-surface-secondary text-primary`}>
            {back.value} · 按{back.level}
          </span>
          <button
            type="button"
            disabled={host.busy}
            className={pillButton}
            onClick={() => edit(back.patch)}
          >
            <ArrowLeft />
            返回{back.parent}
          </button>
        </span>
      )}
      {payload.can_drilldown && !host.drilldown && (
        // biome-ignore lint/a11y/noNoninteractiveTabindex: 键盘用户也须读到明细的去处，这不是可操作控件
        <span role="note" tabIndex={0} data-drill-hint="true" className={`${pill} pa-focus`}>
          <Info />
          {DRILL_HINT}
        </span>
      )}
      {host.handoff && (
        <span className="ml-auto">
          <ActionButton onClick={() => host.handoff?.(agentHandoff(payload))} disabled={host.busy}>
            <Sparkles />让 AI 助手调整
          </ActionButton>
        </span>
      )}
    </section>
  );
}
