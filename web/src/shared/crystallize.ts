import type { CrystalBoxPayload, KernelCell, Scalar } from "@pa/kernel/protocol";

type AssertionDraft = {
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

type ParsedLiftParam = {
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
