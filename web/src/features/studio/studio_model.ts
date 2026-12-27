import {
  type CrystalBoxPayload,
  isLocalMetricRef,
  type KernelOrgDirectoryView,
  type ViewSpec,
} from "@pa/kernel/protocol";
import { classifyPinIntent, type ResolvedPins } from "@pa/server/console-protocol";
import type { CardLaunch } from "#/queries";
import type { ConversationCard } from "#/shared/agent/live_turn";
import { pinIntentBadge } from "#/shared/saved_view";

export type StudioSearch = {
  /** Reopen a card by the run that produced it. */
  run?: string;
  /** Run an official preset view by view_id. */
  view?: string;
  /** Compose comma-separated certified metric unit IDs into a certified multi-metric view. */
  metrics?: string;
  /** Run a certified unit at its latest clock. */
  unit?: string;
  /** Replay a saved artifact under its pins. */
  artifact?: string;
  /** Run a metric, `id` or `id@version`, and hand it to the agent as the base of a derivation. */
  fork?: string;
  /** Reopen an agent conversation. */
  session?: string;
};

export type ChangeStudioSearch = (
  update: (current: StudioSearch) => StudioSearch,
  history?: "push",
) => void;

const SEARCH_KEYS = ["run", "view", "metrics", "unit", "artifact", "fork", "session"] as const;

export function validateStudioSearch(search: Record<string, unknown>): StudioSearch {
  const pick = (value: unknown) =>
    typeof value === "string" && value.trim() && value.length <= 600 ? value.trim() : undefined;
  // 路由器把原始查询参数合并回校验结果，无效值须显式置空才不会漏到页面。
  return Object.fromEntries(SEARCH_KEYS.map((key) => [key, pick(search[key])]));
}

const METRIC_IDENT_RE = /^[a-z][a-z0-9_]*$/;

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

/** What a Studio address asks to be shown; one address names one target. */
export type StudioTarget =
  | { kind: "run" | "view" | "unit" | "artifact"; id: string }
  /** `version`: the one to derive from; the current one without it. */
  | { kind: "fork"; id: string; version?: string }
  | { kind: "metrics"; ids: string[] };

export function studioTarget(search: StudioSearch): StudioTarget | null {
  if (search.run) return { kind: "run", id: search.run };
  if (search.artifact) return { kind: "artifact", id: search.artifact };
  if (search.view) return { kind: "view", id: search.view };
  const ids = parseMetricsParam(search.metrics);
  if (ids.length > 0) return { kind: "metrics", ids };
  if (search.unit) return { kind: "unit", id: search.unit };
  if (search.fork) {
    const [, id = "", version] = /^([^@]*)(?:@(.+))?$/.exec(search.fork) ?? [];
    return { kind: "fork", id, ...(version && { version }) };
  }
  return null;
}

/** What an address names its target by, under the key of the target's kind. */
function addressed(target: StudioTarget): string {
  if (target.kind === "metrics") return target.ids.join(",");
  if (target.kind !== "fork" || !target.version) return target.id;
  return `${target.id}@${target.version}`;
}

/** Identity of a target: Studio never launches the address it is already showing. */
export const targetKey = (target: StudioTarget): string => `${target.kind}:${addressed(target)}`;

/** The address of a target; the open conversation stays in it. */
export function targetSearch(target: StudioTarget, session: string | undefined): StudioSearch {
  return { ...(session && { session }), [target.kind]: addressed(target) };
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
  let clipped = false;
  const visible = [];
  for (const clause of scope) {
    const organizations = clause.organizations?.filter((o) => orgs.has(o));
    const department_ids = clause.department_ids?.filter((id) => depts.has(id));
    if (!organizations?.length && !department_ids?.length) return null;
    if (
      organizations?.length !== clause.organizations?.length ||
      department_ids?.length !== clause.department_ids?.length
    )
      clipped = true;
    visible.push({
      kind: clause.kind,
      ...(organizations?.length && { organizations }),
      ...(department_ids?.length && { department_ids }),
    });
  }
  return { scope: clipped ? visible : scope, clipped };
}

/** Switching catalog entries inherits only a fully visible selection. */
export function inheritableOrgScope(
  scope: ViewSpec["org_scope"],
  directory: KernelOrgDirectoryView | undefined,
): ViewSpec["org_scope"] | null {
  const visible = visibleOrgScope(scope, directory);
  return visible && !visible.clipped ? visible.scope : null;
}

/** The request that opens a target's card under the organization scope of the card it is opened from. */
export function cardLaunch(target: StudioTarget, org: ViewSpec["org_scope"] | null): CardLaunch {
  const narrowed = org ? { org_scope: org } : {};
  switch (target.kind) {
    case "run":
      return { kind: "run", run_id: target.id };
    case "artifact":
      return { kind: "artifact", input: { artifact_id: target.id, ...narrowed } };
    case "view":
      return { kind: "query", input: { from: target.id, ...narrowed } };
    case "metrics":
      return {
        kind: "query",
        input: { metrics: target.ids.map((unit_id) => ({ unit_id })), ...narrowed },
      };
    case "unit":
      return { kind: "query", input: { metrics: [target.id], ...narrowed } };
    case "fork": {
      const { id: unit_id, version } = target;
      return {
        kind: "query",
        input: { metrics: [{ unit_id, ...(version && { version }) }], ...narrowed },
      };
    }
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
    return visible.scope;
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

export interface LedgerItem {
  run_id: string;
  /** The card an attribution explains, which is what opening it shows. */
  base_run_id?: string;
  title: string;
  trust_badge: CrystalBoxPayload["trust_badge"];
  at: number;
  /** Whether the conversation shows it, rather than only its reader having opened it. */
  shown: boolean;
  /** Latest observation point of a run opened here. */
  point?: string;
}

/**
 * Every run of the workspace, newest first and each once: the cards opened or tuned by hand and
 * those the conversation shows.
 */
export function studioLedger(
  opened: readonly { card: CrystalBoxPayload; at: number }[],
  conversation: readonly ConversationCard[],
): LedgerItem[] {
  const items = new Map<string, LedgerItem>();
  for (const { row_count: _, at, ...card } of conversation)
    items.set(card.run_id, { ...card, shown: true, at: Date.parse(at) });
  for (const { card, at } of opened) {
    const { run_id, title, trust_badge, meta } = card;
    const point = meta.clock_points.at(-1);
    items.set(run_id, {
      at,
      shown: false,
      ...items.get(run_id),
      run_id,
      title,
      trust_badge,
      point,
    });
  }
  return [...items.values()].sort((a, b) => b.at - a.at);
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
