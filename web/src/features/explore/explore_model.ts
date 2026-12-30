import {
  type CrystalBoxPayload,
  RecordCellsSchema,
  uniqueRecordCells,
  recordCellKey,
  type RecordCell,
  isAttributionId,
  resultContext,
  periodText,
  isLocalMetricRef,
  type KernelOrgDirectoryView,
  type ViewSpec,
} from "@pa/kernel/protocol";
import { compareSummary } from "@pa/result-view";
import { classifyPinIntent, type ResolvedPins } from "@pa/server/console-protocol";
import type { CardLaunch } from "#/queries";
import { pinIntentBadge } from "#/shared/saved_view";

export type ExploreSearch = {
  /** Reopen a card by the run that produced it. */
  run?: string;
  dimension?: string;
  /** A cell of that run, addressed before any display sorting or filtering. */
  records?: RecordCell[];
  /** Run an official preset view by view_id. */
  view?: string;
  /** Combine comma-separated metric IDs. */
  metrics?: string;
  /** Run a metric at its latest clock. */
  unit?: string;
  /** Replay a saved artifact under its pins. */
  artifact?: string;
  /** Active list scope when browsing Explore without an open card. */
  tab?: "saved";
};

export type ChangeExploreSearch = (
  next: ExploreSearch,
  options?: { replace?: boolean; newVisit?: boolean },
) => void;

const SEARCH_KEYS = ["run", "view", "metrics", "unit", "artifact"] as const;
const METRIC_IDENT_RE = /^[a-z][a-z0-9_]*$/;

export function validateExploreSearch(search: Record<string, unknown>): ExploreSearch {
  const pick = (value: unknown) =>
    typeof value === "string" && value.trim() && value.length <= 600 ? value.trim() : undefined;
  const run = pick(search.run);
  const query = run && !isAttributionId(run);
  const cells = query ? RecordCellsSchema.safeParse(search.records).data : undefined;
  // 路由器把原始查询参数合并回校验结果，无效值须显式置空才不会漏到页面。
  return {
    ...Object.fromEntries(SEARCH_KEYS.map((key) => [key, pick(search[key])])),
    records: cells && uniqueRecordCells(cells),
    dimension: run && isAttributionId(run) ? pick(search.dimension) : undefined,
    tab: search.tab === "saved" ? "saved" : undefined,
  };
}

export function parseMetricsParam(raw: string | undefined): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const part of raw.split(",")) {
    const id = part.trim();
    if (!id || !METRIC_IDENT_RE.test(id) || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
    if (ids.length >= 12) break;
  }
  return ids;
}

/** What an Explore address asks to be shown; one address names one target. */
export type ExploreTarget =
  | { kind: "run"; id: string; records?: RecordCell[] }
  | { kind: "view" | "unit" | "artifact"; id: string }
  | { kind: "metrics"; ids: string[] };

export function exploreTarget(search: ExploreSearch): ExploreTarget | null {
  if (search.run)
    return { kind: "run", id: search.run, ...(search.records && { records: search.records }) };
  if (search.artifact) return { kind: "artifact", id: search.artifact };
  if (search.view) return { kind: "view", id: search.view };
  const ids = parseMetricsParam(search.metrics);
  if (ids.length > 0) return { kind: "metrics", ids };
  if (search.unit) return { kind: "unit", id: search.unit };
  return null;
}

/** What an address names its target by, under the key of the target's kind. */
function addressed(target: ExploreTarget): string {
  if (target.kind === "metrics") return target.ids.join(",");
  return target.id;
}

/** A new answer on the same run must be admitted against current grants. */
export function targetKey(target: ExploreTarget) {
  if (target.kind === "run" && target.records)
    return JSON.stringify([target.id, ...target.records.map(recordCellKey)]);
  return `${target.kind}:${addressed(target)}`;
}

export function targetSearch(target: ExploreTarget): ExploreSearch {
  if (target.kind === "run" && target.records) return { run: target.id, records: target.records };
  return { [target.kind]: addressed(target) };
}

/** Each clause narrows the result. Dropping an entire clause could widen it. */
function visibleOrgScope(
  scope: ViewSpec["org_scope"],
  directory: KernelOrgDirectoryView | undefined,
) {
  if (!scope?.length || !directory) return null;
  const orgs = new Set(directory.organizations);
  const depts = new Set(
    directory.departments
      .filter((d) => !(d.represents_org && orgs.has(d.represents_org)))
      .map((d) => d.department_id),
  );

  const visible = [];
  for (const clause of scope) {
    const organizations = clause.organizations?.filter((o) => orgs.has(o));
    const department_ids = clause.department_ids?.filter((id) => depts.has(id));
    if (!organizations?.length && !department_ids?.length) return null;
    visible.push({
      kind: clause.kind,
      ...(organizations?.length && { organizations }),
      ...(department_ids?.length && { department_ids }),
    });
  }
  return visible;
}

export function cardLaunch(target: ExploreTarget): CardLaunch {
  switch (target.kind) {
    case "run":
      return { kind: "run", run_id: target.id };
    case "artifact":
      return { kind: "artifact", input: { artifact_id: target.id } };
    case "view":
      return { kind: "query", input: { from: target.id } };
    case "metrics":
      return {
        kind: "query",
        input: { metrics: target.ids.map((unit_id) => ({ unit_id })) },
      };
    case "unit":
      return { kind: "query", input: { metrics: [target.id] } };
  }
}

/** Reuse the call and its output keys, never the local identity or the source view's grants. */
export function savedMetricLaunch(
  { view_spec: view, clock }: CrystalBoxPayload,
  saved: { metric_id: string; version: string },
  directory: KernelOrgDirectoryView | undefined,
): CardLaunch {
  const { params, as, measures } = view.metrics[0]!;
  const clip = (scope: ViewSpec["org_scope"]) => {
    if (!scope?.length) return undefined;
    const visible = visibleOrgScope(scope, directory);
    if (!visible)
      throw new Error(
        "原组织范围包含当前不可见的组织或部门，无法自动打开。请返回原卡片重新选择组织范围。",
      );
    return visible;
  };
  const org_scope = clip(view.org_scope);
  const peer = view.compare_to;
  const compare_to =
    typeof peer === "object" && "org_scope" in peer && peer.org_scope
      ? { ...peer, org_scope: clip(peer.org_scope) }
      : peer;
  return {
    kind: "query",
    input: {
      metrics: [{ unit_id: saved.metric_id, version: saved.version, params, as, measures }],
      group_by: view.group_by,
      clock: view.clock ?? clock,
      ...(org_scope && { org_scope }),
      ...(compare_to && { compare_to }),
      sort: view.sort,
      limit: view.limit,
    },
  };
}

export type RecentRun = Pick<CrystalBoxPayload, "run_id" | "title"> & { detail: string };
export function rememberRun(items: readonly RecentRun[], payload: CrystalBoxPayload): RecentRun[] {
  const { run_id, title, columns, meta } = payload;
  const { clock, scope, order } = resultContext(payload);
  // A history item describes the observation it opened, never a promise of fresh data.
  const when =
    payload.clock.kind === "latest" && meta.clock_points[0]
      ? periodText(meta.clock_points[0])
      : clock;
  const group = columns
    .filter((column) => column.role === "dimension")
    .map((column) => column.title)
    .join(" × ");
  const detail = [when, group && `按${group}`, compareSummary(payload), ...scope, order]
    .filter(Boolean)
    .join(" · ");
  return [{ run_id, title, detail }, ...items.filter((item) => item.run_id !== run_id)].slice(
    0,
    20,
  );
}

/**
 * Whether a card shows one named non-official metric as it is defined, which can be published: a
 * filter or a second metric belongs to the view, and a run-local metric must be saved as a
 * personal metric first.
 */
export function certifiable({ trust_badge, view_spec }: CrystalBoxPayload): boolean {
  const [metric, ...others] = view_spec.metrics;
  return (
    trust_badge !== "certified" &&
    !!metric &&
    others.length === 0 &&
    !view_spec.filters?.length &&
    !isLocalMetricRef(metric)
  );
}

export interface ExtractableMetric {
  unit_id: string;
  title: string;
}

/**
 * The single run-local metric a card evaluates on its own, eligible to be saved as a personal
 * metric; filters or additional metrics belong to the view rather than the metric definition.
 */
export function extractableMetric(payload: CrystalBoxPayload): ExtractableMetric | undefined {
  const [metric, ...others] = payload.view_spec.metrics;
  if (!metric || others.length > 0 || payload.view_spec.filters?.length) return undefined;
  if (!isLocalMetricRef(metric)) return undefined;
  const uses = Object.values(payload.reading.uses);
  const use =
    uses.find((u) => u.unit_id === metric.unit_id && u.local === true) ??
    uses.find((u) => u.unit_id === metric.unit_id);
  return { unit_id: metric.unit_id, title: use?.title ?? payload.title };
}

/** Reader-facing save mode badge for an opened saved view (never leaks raw publication hashes). */
export function resolvedPinsBadge(
  pins: ResolvedPins,
  stage: {
    trust_badge: CrystalBoxPayload["trust_badge"];
    meta: Pick<CrystalBoxPayload["meta"], "clock_points">;
  },
): { label: string; tone: "neutral" | "success" } {
  const intent = classifyPinIntent(
    { logic_mode: pins.logic.mode, vintage_mode: pins.vintage.mode, clock_mode: pins.clock.mode },
    stage.trust_badge,
  );
  return pinIntentBadge(intent, stage.meta.clock_points);
}
