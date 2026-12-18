import type {
  AgentEvent,
  AgentSessionView,
  AgentToolStatus,
  CertifiedUnitView,
  CrystalBoxPayload,
  KernelCell,
  OfficialViewSummary,
  OrgScope,
  ResolvedPins,
  Scalar,
} from "@pa/kernel/protocol";

export type StudioSearch = {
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

const SEARCH_KEYS = ["view", "metrics", "unit", "artifact", "fork", "session"] as const;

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

export function groupUnitsByDomain(
  units: readonly CertifiedUnitView[],
): { domain: string; units: CertifiedUnitView[] }[] {
  const order: string[] = [];
  const grouped = new Map<string, CertifiedUnitView[]>();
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

export function orgOverrideLabel(scope: OrgScope | null): string {
  if (scope?.kind !== "scoped") return "全部可见组织";
  const orgs = scope.organizations ?? [];
  const depts = scope.department_ids ?? [];
  const total = orgs.length + depts.length;
  if (total === 0) return "全部可见组织";
  if (orgs.length === 1 && depts.length === 0) return orgs[0]!;
  return `已选 ${total} 个组织范围`;
}

export type ChatTool = { call_id: string; title: string; status: AgentToolStatus };
export type ChatCard = { run_id: string; payload: CrystalBoxPayload | null; reason?: string };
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
        : { run_id: card.run_id, payload: card.payload },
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
  relative: { kind: "latest" } | { kind: "trailing"; count: number; unit: "month" | "year" };
};

export type SaveIntent = "dynamic" | "snapshot" | "custom";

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

export function applySaveIntent(
  form: PinForm,
  intent: "dynamic" | "snapshot",
  payload: CrystalBoxPayload,
): PinForm {
  if (intent === "dynamic") {
    return {
      ...form,
      logic_mode: payload.trust_badge === "certified" ? "follow" : "pinned",
      vintage_mode: "latest",
      clock_mode: "relative",
      relative: defaultRelativeClock(payload),
    };
  }
  return {
    ...form,
    logic_mode: "pinned",
    vintage_mode: "pinned",
    clock_mode: "fixed",
  };
}

export function inferSaveIntent(
  form: Pick<PinForm, "logic_mode" | "vintage_mode" | "clock_mode">,
  trustBadge: CrystalBoxPayload["trust_badge"] = "certified",
): SaveIntent {
  if (
    form.logic_mode === "pinned" &&
    form.vintage_mode === "pinned" &&
    form.clock_mode === "fixed"
  ) {
    return "snapshot";
  }
  const dynamicLogic =
    trustBadge === "certified" ? form.logic_mode === "follow" : form.logic_mode === "pinned";
  if (dynamicLogic && form.vintage_mode === "latest" && form.clock_mode === "relative") {
    return "dynamic";
  }
  return "custom";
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
    "1. 建议规范的英文 snake_case 标识、所属业务域（domain）与清晰的中文口径说明；",
    "2. 检查步骤中是否有适合提升为可调参数（lift_params）的字面量；",
    "3. 给出 1–2 条回归断言建议，待我确认后再执行认证。",
  ].join("\n");
}

export function defaultPinForm(payload: CrystalBoxPayload): PinForm {
  return {
    title: payload.title,
    description: "",
    visibility: "private",
    logic_mode: payload.trust_badge === "certified" ? "follow" : "pinned",
    vintage_mode: "latest",
    clock_mode: "relative",
    relative: defaultRelativeClock(payload),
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
  if (
    pins.logic.mode === "pinned" &&
    pins.vintage.mode === "pinned" &&
    pins.clock.mode === "fixed"
  ) {
    const point = stage.meta.clock_points.at(-1);
    return { label: point ? `定格快照 · ${point}` : "定格快照", tone: "success" };
  }
  const dynamicLogic =
    stage.trust_badge === "certified" ? pins.logic.mode === "latest" : pins.logic.mode === "pinned";
  if (dynamicLogic && pins.vintage.mode === "latest" && pins.clock.mode === "relative") {
    return { label: "动态追踪", tone: "neutral" };
  }
  return { label: "自定义规则", tone: "neutral" };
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

/**
 * A regression assertion pinned to the first non-suppressed numeric measure the card shows, so an
 * admin starts from a value the live data reproduces today.
 */
export function suggestAssertion(payload: CrystalBoxPayload): AssertionDraft | null {
  // Clock and dimension cells together locate one row of a multi-row result.
  const keys = payload.columns.filter((c) => c.role !== "measure");
  const measures = payload.columns.filter((c) => c.role === "measure");
  for (const row of payload.rows) {
    for (const measure of measures) {
      const value = cellScalar(row[measure.key]);
      if (typeof value !== "number" || row[measure.key]?.suppressed) continue;
      const row_where: AssertionDraft["row_where"] = {};
      for (const key of keys) row_where[key.key] = cellScalar(row[key.key]);
      return {
        id: `${measure.key}_baseline`.replace(/[^a-z0-9_]/g, "_").replace(/^[^a-z]+/, "m_"),
        description: `${measure.title}与认证时的取值一致`,
        column: measure.key,
        row_where,
        expect: value,
      };
    }
  }
  return null;
}

export function suggestUnitId(payload: CrystalBoxPayload): string {
  const base = payload.unit_id.replace(/[^a-z0-9_]/g, "_").replace(/^[^a-z]+/, "u_");
  const normalized = base || "custom_metric";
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
