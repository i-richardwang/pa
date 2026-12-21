import { pinIntentBadge } from "../units/units_model";
import {
  classifyPinIntent,
  OrgScopeSchema,
  pinsForIntent,
  type RelativeClockSpec,
  type SaveIntent,
} from "@pa/kernel/protocol";
import type {
  AgentEvent,
  AgentSessionView,
  AgentToolStatus,
  WorkspaceUnit,
  CrystalBoxPayload,
  KernelCell,
  OfficialViewSummary,
  OrgScope,
  ResolvedPins,
  Scalar,
} from "@pa/kernel/protocol";
import type { CardLaunch } from "#/queries";

export type StudioSearch = {
  run?: string;
  scope?: string;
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

const SEARCH_KEYS = [
  "run",
  "scope",
  "view",
  "metrics",
  "unit",
  "artifact",
  "fork",
  "session",
] as const;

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
  | { kind: "run"; id: string; org: OrgScope | null }
  | { kind: "view" | "unit" | "artifact" | "fork"; id: string }
  | { kind: "metrics"; ids: string[] };

export function studioTarget(
  search: StudioSearch,
): StudioTarget | { kind: "invalid"; message: string } | null {
  if (search.run) {
    if (!search.scope) return { kind: "run", id: search.run, org: null };
    try {
      const org = OrgScopeSchema.parse(JSON.parse(decodeURIComponent(search.scope)));
      return { kind: "run", id: search.run, org };
    } catch {
      return { kind: "invalid", message: "组织范围无效" };
    }
  }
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
  if (target.kind === "metrics") return { ...kept, metrics: target.ids.join(",") };
  if (target.kind !== "run") return { ...kept, [target.kind]: target.id };
  return {
    ...kept,
    run: target.id,
    ...(target.org?.kind === "scoped" && {
      scope: encodeURIComponent(JSON.stringify(target.org)),
    }),
  };
}

/** The request that opens a target's card under an organization narrowing. */
export function cardLaunch(target: StudioTarget, org: OrgScope | null): CardLaunch {
  const narrowed = org?.kind === "scoped" ? { org_override: org } : {};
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

export function groupUnitsByDomain<T extends WorkspaceUnit>(
  units: readonly T[],
): { domain: string; units: T[] }[] {
  const order: string[] = [];
  const grouped = new Map<string, T[]>();
  for (const unit of units) {
    const domain = unit.domain?.trim() || "其他";
    const list = grouped.get(domain);
    if (list) list.push(unit);
    else {
      order.push(domain);
      grouped.set(domain, [unit]);
    }
  }
  return order.map((domain) => ({ domain, units: grouped.get(domain)! }));
}

export function filterOfficialViews(
  views: readonly OfficialViewSummary[],
  keyword: string,
): OfficialViewSummary[] {
  const needle = keyword.trim().toLowerCase();
  if (!needle) return [...views];
  return views.filter((view) =>
    `${view.title} ${view.id} ${view.domain ?? ""} ${view.description ?? ""}`
      .toLowerCase()
      .includes(needle),
  );
}

export type ChatTool = { call_id: string; title: string; status: AgentToolStatus };
export type ChatCard = {
  run_id: string;
  payload: CrystalBoxPayload | null;
  stale_publication?: boolean;
  reason?: string;
};
export type ChatTurn = {
  key: string;
  role: "user" | "assistant";
  text: string;
  tools: ChatTool[];
  cards: ChatCard[];
  error?: string;
  redacted?: boolean;
};

export function userTurn(key: string, text: string): ChatTurn {
  return { key, role: "user", text, tools: [], cards: [] };
}

export function assistantTurn(key: string): ChatTurn {
  return { key, role: "assistant", text: "", tools: [], cards: [] };
}

/** Folds one streamed event into the transcript's trailing assistant turn. */
export function applyAgentEvent(turns: readonly ChatTurn[], event: AgentEvent): ChatTurn[] {
  const last = turns.at(-1);
  if (last?.role !== "assistant") return [...turns];
  let next: ChatTurn = last;
  switch (event.type) {
    case "text_delta":
      next = { ...last, text: last.text + event.delta };
      break;
    case "tool_status": {
      const tool = { call_id: event.call_id, title: event.title, status: event.status };
      const exists = last.tools.some((t) => t.call_id === event.call_id);
      next = {
        ...last,
        tools: exists
          ? last.tools.map((t) => (t.call_id === event.call_id ? tool : t))
          : [...last.tools, tool],
      };
      break;
    }
    case "card":
      next = {
        ...last,
        cards: [
          ...last.cards.filter((c) => c.run_id !== event.run_id),
          { run_id: event.run_id, payload: event.payload },
        ],
      };
      break;
    case "error":
      next = { ...last, error: event.message };
      break;
    case "session":
    case "done":
      return [...turns];
  }
  return [...turns.slice(0, -1), next];
}

export function turnsFromSession(session: AgentSessionView): ChatTurn[] {
  return session.turns.map((turn) => ({
    key: `turn-${turn.id}`,
    role: turn.role,
    text: turn.content,
    tools: [],
    cards: turn.cards.map((card) =>
      card.unavailable
        ? { run_id: card.run_id, payload: null, reason: card.reason }
        : {
            run_id: card.run_id,
            payload: card.payload,
            ...(card.stale_publication && { stale_publication: true }),
          },
    ),
    redacted: Boolean(turn.redacted),
  }));
}

// Saved-card pins --------------------------------------------------------------------------------

export type PinForm = {
  title: string;
  description: string;
  visibility: "private" | "shared";
  logic_mode: "pinned" | "follow";
  vintage_mode: "pinned" | "latest";
  clock_mode: "fixed" | "relative";
  relative: RelativeClockSpec;
};

export const PIN_LABELS = {
  logic: { pinned: "锁定当前逻辑版本", follow: "跟随官方指标升级" },
  vintage: { pinned: "锁定当前数据发布", latest: "始终读取最新发布" },
  clock: { fixed: "固定观察时点", relative: "相对时点滚动" },
} as const;

export function defaultRelativeClock(payload: CrystalBoxPayload): PinForm["relative"] {
  const points = payload.meta?.clock_points?.length ?? 0;
  if (payload.clock.kind === "range" && points >= 2) {
    const count = Math.min(Math.max(points, 2), 24);
    return { kind: "trailing", count, unit: "month" };
  }
  return { kind: "latest" };
}

function pinPreset(payload: CrystalBoxPayload, intent: Exclude<SaveIntent, "custom">) {
  const relative = defaultRelativeClock(payload);
  const { logic_mode, vintage_mode, clock_mode } = pinsForIntent(
    intent,
    payload.trust_badge,
    relative,
  );
  return { logic_mode, vintage_mode, clock_mode, relative };
}
export function applySaveIntent(
  form: PinForm,
  intent: Exclude<SaveIntent, "custom">,
  payload: CrystalBoxPayload,
): PinForm {
  return { ...form, ...pinPreset(payload, intent) };
}

export function suggestTileSize(payload: CrystalBoxPayload): { w: number; h: number } {
  const scalar = payload.rows.length === 1 && payload.columns.every((c) => c.role === "measure");
  if (scalar) return { w: 4, h: 4 };
  const dimensions = payload.columns.filter((c) => c.role === "dimension").length;
  const measures = payload.columns.filter((c) => c.role === "measure").length;
  if (dimensions >= 2 || measures >= 4 || payload.columns.length >= 6) return { w: 12, h: 8 };
  return { w: 6, h: 8 };
}

export function crystallizeAssistPrompt(payload: CrystalBoxPayload): string {
  return [
    `请帮我把当前分析《${payload.title}》沉淀为官方指标：`,
    "1. 建议规范的英文 snake_case 标识、主度量列（primary_measure）、所属业务域（domain）与清晰的中文口径说明；",
    "2. 检查步骤中是否有适合提升为可调参数（lift_params）的字面量；",
    "3. 给出 1–2 条回归断言建议，待我确认后再调用 certify_metric 认证。",
  ].join("\n");
}

export function defaultPinForm(payload: CrystalBoxPayload): PinForm {
  return {
    title: payload.title,
    description: "",
    visibility: "private",
    ...pinPreset(payload, "live"),
  };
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

export function saveArtifactInput(runId: string, form: PinForm) {
  return {
    run_id: runId,
    title: form.title.trim() || undefined,
    ...(form.description.trim() && { description: form.description.trim() }),
    visibility: form.visibility,
    logic_mode: form.logic_mode,
    vintage_mode: form.vintage_mode,
    clock_mode: form.clock_mode,
    ...(form.clock_mode === "relative" && { relative_clock: form.relative }),
  };
}

// Crystallize ------------------------------------------------------------------------------------

export type AssertionDraft = {
  id: string;
  description: string;
  column: string;
  row_where: Record<string, Scalar>;
  expect: number;
};

function cellScalar(cell: KernelCell | undefined): Scalar {
  return cell?.value ?? null;
}

/** Only concrete, unsuppressed numeric cells can serve as regression targets. */
export function assertionOptions(payload: CrystalBoxPayload) {
  const options: AssertionDraft[] = [];
  // Clock and dimension cells together locate one row of a multi-row result.
  const keys = payload.columns.filter((c) => c.role !== "measure");
  const measures = payload.columns.filter((c) => c.role === "measure");
  for (const row of payload.rows) {
    for (const measure of measures) {
      const value = cellScalar(row[measure.key]);
      if (typeof value !== "number" || row[measure.key]?.suppressed) continue;
      const row_where: AssertionDraft["row_where"] = {};
      for (const key of keys) row_where[key.key] = cellScalar(row[key.key]);
      options.push({
        id: `${measure.key}_baseline`.replace(/[^a-z0-9_]/g, "_").replace(/^[^a-z]+/, "m_"),
        description: `${measure.title}与认证时的取值一致`,
        column: measure.key,
        row_where,
        expect: value,
      });
      if (options.length === 12) return options;
    }
  }
  return options;
}

export function suggestUnitId(payload: CrystalBoxPayload): string {
  const raw = /^view_[0-9a-f]{8}$/.test(payload.unit_id)
    ? `${payload.view_spec.metrics.map((m) => m.unit_id).join("_")}_custom`
    : payload.unit_id;
  const base = raw
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, "_")
    .replace(/^[^a-z]+/, "u_");
  const normalized = /^view_[0-9a-f]{8}$/.test(base) ? "custom_metric" : base || "custom_metric";
  return payload.trust_badge === "certified" ? `${normalized}_v2` : normalized;
}

export type LiftParamScalarType = "string" | "number" | "boolean" | "date" | "month" | "year";

export const LIFT_PARAM_TYPE_OPTIONS: ReadonlyArray<{
  value: LiftParamScalarType;
  label: string;
}> = [
  { value: "string", label: "文本" },
  { value: "number", label: "数值" },
  { value: "year", label: "年份" },
  { value: "month", label: "月份" },
  { value: "date", label: "日期" },
  { value: "boolean", label: "布尔" },
];

export type LiftParamDraft = {
  key: string;
  name: string;
  type: LiftParamScalarType;
  title: string;
  valueText: string;
  nodeIdsText: string;
};

export type ParsedLiftParam = {
  name: string;
  type: LiftParamScalarType;
  title: string;
  value: Scalar;
  node_ids?: string[];
};

const LIFT_IDENT = /^[a-z][a-z0-9_]*$/;

export function parseLiftParamDrafts(
  drafts: readonly LiftParamDraft[],
): { ok: true; value: ParsedLiftParam[] } | { ok: false; error: string } {
  const seen = new Set<string>();
  const parsed: ParsedLiftParam[] = [];
  for (const draft of drafts) {
    const name = draft.name.trim();
    const title = draft.title.trim();
    const rawValue = draft.valueText.trim();
    if (!LIFT_IDENT.test(name)) {
      return { ok: false, error: "参数名必须为小写 ASCII snake_case（如 target_city）" };
    }
    if (seen.has(name)) {
      return { ok: false, error: `参数名「${name}」重复` };
    }
    seen.add(name);
    if (!title) {
      return { ok: false, error: `参数「${name}」缺少中文标题` };
    }
    let value: Scalar;
    if (draft.type === "number" || draft.type === "year") {
      if (!rawValue) return { ok: false, error: `参数「${name}」缺少字面量数值` };
      const num = Number(rawValue);
      if (!Number.isFinite(num) || (draft.type === "year" && !Number.isInteger(num))) {
        return {
          ok: false,
          error: `参数「${name}」的字面量不是合法${draft.type === "year" ? "年份整数" : "数值"}`,
        };
      }
      value = num;
    } else if (draft.type === "boolean") {
      if (rawValue === "true") value = true;
      else if (rawValue === "false") value = false;
      else return { ok: false, error: `参数「${name}」的布尔字面量请填写 true 或 false` };
    } else {
      if (!rawValue) return { ok: false, error: `参数「${name}」缺少要提升的字面量原值` };
      value = rawValue;
    }
    const nodeIds = draft.nodeIdsText
      .split(/[,，\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    parsed.push({
      name,
      type: draft.type,
      title,
      value,
      ...(nodeIds.length > 0 && { node_ids: nodeIds }),
    });
  }
  return { ok: true, value: parsed };
}

export function handoffRequest(run_id: string, org_override?: OrgScope) {
  return { run_id, ...(org_override && { org_override }) };
}

export function liftOptions(payload: CrystalBoxPayload) {
  const result = new Map<string, LiftParamDraft>();
  for (const step of payload.hybrid_unit.steps) {
    function add(value: unknown, type?: LiftParamScalarType) {
      if (typeof value !== "string" && typeof value !== "boolean" && typeof value !== "number")
        return;
      const key = JSON.stringify([step.id, value]);
      if (result.has(key)) return;
      result.set(key, {
        key,
        name: `param_${result.size + 1}`,
        type:
          type ??
          (typeof value === "number"
            ? "number"
            : typeof value === "boolean"
              ? "boolean"
              : "string"),
        title: step.label ?? step.id,
        valueText: String(value),
        nodeIdsText: step.id,
      });
    }
    function visit(v: unknown, time = false) {
      if (typeof v === "string") {
        for (const [match] of v.matchAll(
          /'(?:''|[^'])*'|(?<![\w.])-?\d+(?:\.\d+)?\b|\b(?:true|false)\b/gi,
        ))
          if (time && /^'\d{4}-\d{2}'$/.test(match)) add(match.slice(1, -1), "month");
          else if (time && /^'\d{4}-\d{2}-\d{2}'$/.test(match)) add(match.slice(1, -1), "date");
          else if (time && /^\d{4}$/.test(match)) add(Number(match), "year");
          else if (!time)
            add(
              match.startsWith("'")
                ? match.slice(1, -1).replaceAll("''", "'")
                : /true|false/i.test(match)
                  ? match.toLowerCase() === "true"
                  : Number(match),
            );
      } else if (v && typeof v === "object") {
        if ("kind" in v && "value" in v) {
          if (v.kind === "lit") add(v.value);
          else if (
            v.kind === "literal_year" ||
            v.kind === "literal_date" ||
            v.kind === "literal_month"
          )
            add(v.value, v.kind.slice(8) as LiftParamScalarType);
          return;
        }
        for (const x of Object.values(v)) visit(x, time);
      }
    }
    for (const key of [
      "where",
      "predicate",
      "cols",
      "columns",
      "measures",
      "answer_derive",
      "time",
      "at",
      "during",
      "latest_on_or_before",
    ])
      visit(step[key], ["time", "at", "during", "latest_on_or_before"].includes(key));
    if (step.op === "call" && typeof step.args === "object" && step.args) {
      for (const arg of Object.values(step.args)) {
        if (Array.isArray(arg)) continue;
        if (typeof arg === "string" && /^(?:param|clock|shift|start_of_|end_of_)/.test(arg))
          continue;
        if (typeof arg === "object") visit(arg);
        else add(arg);
      }
    }
  }
  return [...result.values()];
}
