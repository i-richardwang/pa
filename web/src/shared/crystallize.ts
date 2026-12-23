import type { CrystalBoxPayload, KernelCell, Scalar } from "@pa/kernel/protocol";
import type { CertifiedUnitView } from "@pa/server/console-protocol";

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
        description: `${measure.title}与发布时的取值一致`,
        column: measure.key,
        row_where,
        expect: value,
      });
      if (options.length === 12) return options;
    }
  }
  return options;
}

/** Names each number by what sets it apart from the others; what they all share is left out. */
export function assertionLabels(
  payload: CrystalBoxPayload,
  cells: readonly AssertionDraft[],
): string[] {
  const [first] = cells;
  const telling = Object.keys(first?.row_where ?? {}).filter((key) =>
    cells.some((cell) => cell.row_where[key] !== first?.row_where[key]),
  );
  const oneMeasure = cells.every((cell) => cell.column === first?.column);
  return cells.map((cell) => {
    const row = telling.map((key) => String(cell.row_where[key] ?? "未分类"));
    const measure = payload.columns.find((column) => column.key === cell.column)?.title;
    return (oneMeasure && row.length > 0 ? row : [measure, ...row]).join(" · ");
  });
}

/** Expected values as typed, by the position of the number they belong to. */
export type CheckedValues = Record<number, string>;

/** The position tells apart the numbers of one measure. */
const checkId = (cell: AssertionDraft, at: number) => `${cell.id}_${at}`;

/** The ticked numbers as the assertions the published metric has to reproduce. */
export function checkedAssertions(
  payload: CrystalBoxPayload,
  cells: readonly AssertionDraft[],
  checked: CheckedValues,
) {
  return cells.flatMap((cell, at) =>
    checked[at] === undefined
      ? []
      : [
          {
            ...cell,
            id: checkId(cell, at),
            clock: payload.clock,
            params: payload.params,
            expect: Number(checked[at]),
          },
        ],
  );
}

/** What the server made of one assertion. */
type CheckOutcome = {
  id: string;
  passed: boolean;
  actual?: Scalar;
  expected: number;
  detail?: string;
};
/** The numbers that did not come out as typed, by position. */
export type FailedChecks = Record<number, { expected: number; found: string }>;

export function failedChecks(
  cells: readonly AssertionDraft[],
  outcomes: readonly CheckOutcome[] = [],
): FailedChecks {
  const failed = outcomes.filter((outcome) => !outcome.passed);
  return Object.fromEntries(
    cells.flatMap((cell, at) => {
      const outcome = failed.find(({ id }) => id === checkId(cell, at));
      if (!outcome) return [];
      const { expected, actual, detail } = outcome;
      const found =
        typeof actual === "number"
          ? `实际算出 ${actual}`
          : detail
            ? "对应的结果不止一行，无法核对"
            : "没有算出数值";
      return [[at, { expected, found }]];
    }),
  );
}

export const isNumber = (text: string) => text.trim() !== "" && Number.isFinite(Number(text));

/** The first thing that keeps a metric from being published, as what to do about it. */
export function publishBlocker({
  title,
  id,
  version,
  checked,
  lifts,
  published,
}: {
  title: string;
  id: string;
  version: string;
  checked: CheckedValues;
  lifts: ReturnType<typeof parseLiftParamDrafts>;
  published: readonly Pick<CertifiedUnitView, "id" | "version">[];
}): string | undefined {
  if (!title.trim()) return "请填写名称";
  if (!id) return "请填写标识";
  if (!isUnitId(id)) return "请修改标识";
  if (!version.trim()) return "请填写版本";
  if (published.some((unit) => unit.id === id && unit.version === version.trim()))
    return `标识「${id}」已经有版本 ${version.trim()}，请换一个版本号或标识`;
  const expected = Object.values(checked);
  if (expected.length === 0) return "请至少选一个校验用例";
  if (!expected.every(isNumber)) return "校验用例的数值只能填数字";
  return lifts.ok ? undefined : lifts.error;
}

const UNIT_ID = /^[a-z][a-z0-9_]*$/;
/** What a personal metric is called when nobody named it. */
const GENERATED_ID = /^m_[0-9a-f]{8}$/;
const TEMPORARY_VIEW_ID = /^view_[0-9a-f]{8}$/;

export function isUnitId(id: string): boolean {
  return UNIT_ID.test(id) && !TEMPORARY_VIEW_ID.test(id);
}

export function suggestUnitId(payload: CrystalBoxPayload, personalId?: string): string {
  if (GENERATED_ID.test(personalId ?? payload.unit_id))
    return `${payload.diff?.base.id ?? payload.primary_measure ?? "metric"}_custom`;
  if (personalId) return `${personalId}_official`;
  const raw = TEMPORARY_VIEW_ID.test(payload.unit_id)
    ? `${payload.view_spec.metrics.map((m) => m.unit_id).join("_")}_custom`
    : payload.unit_id;
  const base = raw
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, "_")
    .replace(/^[^a-z]+/, "u_");
  const normalized = TEMPORARY_VIEW_ID.test(base) ? "custom_metric" : base || "custom_metric";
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
  { value: "boolean", label: "是或否" },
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

export function parseLiftParamDrafts(
  drafts: readonly LiftParamDraft[],
): { ok: true; value: ParsedLiftParam[] } | { ok: false; error: string } {
  const seen = new Set<string>();
  const parsed: ParsedLiftParam[] = [];
  for (const draft of drafts) {
    const name = draft.name.trim();
    const title = draft.title.trim();
    const rawValue = draft.valueText.trim();
    if (!UNIT_ID.test(name)) {
      return { ok: false, error: "参数标识只能由小写字母、数字和下划线组成，并以字母开头" };
    }
    if (seen.has(name)) {
      return { ok: false, error: `参数标识「${name}」重复` };
    }
    seen.add(name);
    if (!title) {
      return { ok: false, error: `请填写参数「${name}」的名称` };
    }
    let value: Scalar;
    if (draft.type === "number" || draft.type === "year") {
      if (!rawValue) return { ok: false, error: `请填写参数「${title}」现在的取值` };
      const num = Number(rawValue);
      if (!Number.isFinite(num) || (draft.type === "year" && !Number.isInteger(num))) {
        return {
          ok: false,
          error: `参数「${title}」的取值不是${draft.type === "year" ? "年份" : "数字"}`,
        };
      }
      value = num;
    } else if (draft.type === "boolean") {
      if (rawValue === "true") value = true;
      else if (rawValue === "false") value = false;
      else return { ok: false, error: `参数「${title}」的取值只能是 true 或 false` };
    } else {
      if (!rawValue) return { ok: false, error: `请填写参数「${title}」现在的取值` };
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
