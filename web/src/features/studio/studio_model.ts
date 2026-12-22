import {
  type CrystalBoxPayload,
  isSyntheticMetricId,
  type KernelOrgDirectoryView,
  type ViewSpec,
} from "@pa/kernel/protocol";
import { classifyPinIntent, type ResolvedPins } from "@pa/server/console-protocol";
import type { CardLaunch } from "#/queries";
import type { CardFollowup } from "#/shared/agent/brief_host";
import type { LedgerEvidence } from "#/shared/agent/live_turn";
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
  /** Run a certified unit and hand it to the agent as the base of a derivation. */
  fork?: string;
  /** Reopen an agent conversation. */
  session?: string;
};

const SEARCH_KEYS = ["run", "view", "metrics", "unit", "artifact", "fork", "session"] as const;

export function validateStudioSearch(search: Record<string, unknown>): StudioSearch {
  const pick = (value: unknown) =>
    typeof value === "string" && value.trim() && value.length <= 600 ? value.trim() : undefined;
  const result: StudioSearch = {};
  for (const key of SEARCH_KEYS) {
    const value = pick(search[key]);
    if (value) result[key] = value;
  }
  return result;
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
  | { kind: "run" | "view" | "unit" | "artifact" | "fork"; id: string }
  | { kind: "metrics"; ids: string[] };

export function studioTarget(search: StudioSearch): StudioTarget | null {
  if (search.run) return { kind: "run", id: search.run };
  if (search.artifact) return { kind: "artifact", id: search.artifact };
  if (search.view) return { kind: "view", id: search.view };
  const ids = parseMetricsParam(search.metrics);
  if (ids.length > 0) return { kind: "metrics", ids };
  if (search.unit) return { kind: "unit", id: search.unit };
  if (search.fork) return { kind: "fork", id: search.fork };
  return null;
}

/** Identity of a target: Studio never launches the address it is already showing. */
export function targetKey(target: StudioTarget): string {
  return `${target.kind}:${target.kind === "metrics" ? target.ids.join(",") : target.id}`;
}

/** The address of a target; the open conversation stays in it. */
export function targetSearch(target: StudioTarget, session: string | undefined): StudioSearch {
  const kept = session ? { session } : {};
  return target.kind === "metrics"
    ? { ...kept, metrics: target.ids.join(",") }
    : { ...kept, [target.kind]: target.id };
}

/**
 * The card's organization narrowing, when every entry it names is in the caller's own directory.
 * A shared card scoped outside the caller's directory can replay, but must not poison a new query
 * launched from it.
 */
export function inheritableOrgScope(
  scope: ViewSpec["org_scope"] | undefined,
  directory: KernelOrgDirectoryView | undefined,
): ViewSpec["org_scope"] | null {
  if (!scope?.length || !directory) return null;
  const orgs = new Set(directory.organizations);
  const depts = new Set(directory.departments.map((d) => d.department_id));
  const known = scope.every(
    (clause) =>
      (clause.organizations ?? []).every((o) => orgs.has(o)) &&
      (clause.department_ids ?? []).every((id) => depts.has(id)),
  );
  return known ? scope : null;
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
    default:
      return { kind: "query", input: { metrics: [target.id], ...narrowed } };
  }
}

export interface LedgerItem {
  run_id: string;
  /** The card an attribution explains, which is what opening it shows. */
  base_run_id?: string;
  title: string;
  trust_badge: CrystalBoxPayload["trust_badge"];
  at: number;
  /** The id the conversation cites the run by; absent for a run only the user has made. */
  evidence_id?: string;
  /** Latest observation point of a run opened here. */
  point?: string;
}

/**
 * Every run of the workspace, newest first and each once: the cards opened or tuned by hand and
 * the evidence of the conversation.
 */
export function studioLedger(
  opened: readonly { card: CrystalBoxPayload; at: number }[],
  evidence: readonly LedgerEvidence[],
): LedgerItem[] {
  const items = new Map<string, LedgerItem>();
  for (const { run_id, base_run_id, title, trust_badge, evidence_id, at } of evidence)
    if (!items.has(run_id))
      items.set(run_id, {
        run_id,
        ...(base_run_id && { base_run_id }),
        title,
        trust_badge,
        evidence_id,
        at: Date.parse(at),
      });
  for (const { card, at } of opened) {
    const { run_id, title, trust_badge, meta } = card;
    const point = meta.clock_points.at(-1);
    items.set(run_id, { at, ...items.get(run_id), run_id, title, trust_badge, point });
  }
  return [...items.values()].sort((a, b) => b.at - a.at);
}

/** The edit of its card that a next step stands for. */
export function followupEdit(followup: CardFollowup) {
  const { run_id } = followup;
  switch (followup.kind) {
    case "group_by":
      return { run_id, group_by: followup.group_by };
    case "compare_to":
      return { run_id, compare_to: followup.compare_to };
    case "baseline":
      return { run_id, compare_to: "baseline" };
  }
}

/** Whether a card may be offered for certification: an unnamed recipe is saved, and so named, first. */
export const certifiable = ({ trust_badge, view_spec }: CrystalBoxPayload): boolean =>
  trust_badge !== "certified" && !view_spec.metrics.some((m) => isSyntheticMetricId(m.unit_id));

export function crystallizeAssistPrompt(payload: CrystalBoxPayload): string {
  return [
    `请帮我把当前分析《${payload.title}》沉淀为官方指标：`,
    "1. 建议规范的英文 snake_case 标识、主度量列（primary_measure）、所属业务域（domain）与清晰的中文口径说明；",
    "2. 检查步骤中是否有适合提升为可调参数（lift_params）的字面量；",
    "3. 给出 1–2 条回归断言建议，待我确认后再调用 certify_metric 认证。",
  ].join("\n");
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
