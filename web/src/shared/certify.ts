import {
  ClockPointSchema,
  type CrystalBoxPayload,
  type CrystalDimensionOption,
  dotted,
  formatExactValue,
  isPercent,
  isSyntheticMetricId,
  isSyntheticViewId,
  type MeasureDef,
  type ParamDef,
  type Scalar,
  unitLabel,
  unitScale,
  type ValueUnit,
} from "@pa/kernel/protocol";
import { parseParamText } from "@pa/result-view";
import type { CertifiedUnitView, MetricInspection } from "@pa/server/console-protocol";
import type { CertifyInput } from "#/queries";

export type SubmittedCheck = NonNullable<CertifyInput["checks"]>[number];
type SourceScale = "" | "万" | "亿";

/** One figure known from elsewhere, as an administrator is writing it down. */
export interface CheckDraft {
  /** Tells the figures of a form apart. */
  key: number;
  column: string;
  /** One point in time as typed, such as `2026-11`. */
  clock: string;
  /** Every parameter but the grouping, as typed. */
  params: Readonly<Record<string, string>>;
  /** The group the figure is of; everyone when empty. */
  row: readonly { column: string; value: Scalar }[];
  /** The value as its source writes it. */
  value: string;
  scale?: SourceScale;
  rounded?: boolean;
}

/** What a draft is checked against: the metric's parameters and the columns it can be grouped by. */
export interface CheckFrame {
  params: readonly ParamDef[];
  measures: readonly Pick<MeasureDef, "key" | "title" | "quantity" | "value_unit">[];
  dimensions: readonly Pick<CrystalDimensionOption, "key" | "title" | "scalar">[];
  /** Every check must identify a value for each of these keys. */
  fixed?: readonly string[];
}

const TYPED_NUMBER = /^([+-]?(?:(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.(\d+))?|\.(\d+)))\s*(%?)$/;

function numberMatch(text: string) {
  const match = TYPED_NUMBER.exec(
    text.trim().replaceAll("，", ",").replace("−", "-").replace("％", "%"),
  );
  if (!match) return undefined;
  const raw = match[1]!.replaceAll(",", "");
  const places = (match[2] ?? match[3] ?? "").length;
  return { raw, places, percent: !!match[4] };
}

type CheckColumn = Pick<MeasureDef, "quantity" | "value_unit">;

export function sourceUnit(measure: CheckColumn, scale?: SourceScale): ValueUnit | undefined {
  if (isPercent(measure)) return "percent";
  const unit = measure.value_unit;
  if (typeof unit !== "object" || scale === undefined) return unit;
  return scale ? { symbol: unit.symbol, scale } : { symbol: unit.symbol };
}

/**
 * Shift the decimal point before numeric conversion. Dividing an already-rounded double by 100
 * can change the last digit, while dropping a trailing zero changes the evidence itself.
 */
export function typedValue(
  text: string,
  unit?: ValueUnit,
  rounded = false,
): Pick<SubmittedCheck, "expect" | "decimals"> | undefined {
  const match = numberMatch(text);
  if (!match || (match.percent && unit !== "percent")) return undefined;
  const shift = unit === "percent" ? -2 : Math.log10(unitScale({ value_unit: unit }));
  const decimals = match.places - shift;
  const expect = Number(`${match.raw}e${shift}`);
  if (!Number.isFinite(expect) || decimals > 12) return undefined;
  if (decimals === 0 && !rounded && shift === 0)
    return Number.isSafeInteger(expect) ? { expect, decimals } : undefined;
  if (match.raw.replace(".", "").replace(/^[+-]?0*/, "").length > 15) return undefined;
  return { expect, decimals: decimals === 0 ? "units" : decimals };
}

export function attestedText(
  { expect, decimals }: Pick<SubmittedCheck, "expect" | "decimals">,
  column: CheckColumn,
) {
  const places = decimals === "units" ? 0 : decimals;
  return {
    text: formatExactValue(expect, column, places),
    precision: decimals === 0 ? "精确值" : precisionText(places, column),
  };
}

function precisionText(places: number, column: CheckColumn): string {
  const percent = isPercent(column);
  const shown = places - (percent ? 2 : 0);
  if (shown > 0) return `精确到 ${shown} 位小数`;
  const step = formatExactValue(10 ** -shown, {});
  if (percent) return `精确到 ${step}%`;
  if (typeof column.value_unit === "object") return `精确到 ${step} ${column.value_unit.symbol}`;
  return shown === 0 ? "精确到个位" : `精确到 ${step}`;
}

const YES_NO: Readonly<Record<string, boolean>> = { 是: true, 否: false };
const yesNo = (value: boolean) => (value ? "是" : "否");

/** A parameter's value as its field shows it, which reads back as the same value. */
export const paramText = (value: unknown): string => {
  if (Array.isArray(value)) return value.join(", ");
  if (typeof value === "boolean") return yesNo(value);
  return value === null || value === undefined ? "" : String(value);
};

const NO_GROUP = "未分类";
/** The group a value stands for in words, and the value those words stand for. */
export const groupText = (value: Scalar): string =>
  value === null ? NO_GROUP : typeof value === "boolean" ? yesNo(value) : String(value);
export const typedGroup = (text: string): Scalar => (text.trim() === NO_GROUP ? null : text);

/** A group's value as its column holds it, or what is wrong with the way it was typed. */
function groupValue(
  value: Scalar,
  { title, scalar }: Pick<CrystalDimensionOption, "title" | "scalar">,
): { ok: true; value: Scalar } | { ok: false; hint: string } {
  const missing = { ok: false, hint: `请填写「${title}」的取值` } as const;
  if (typeof value !== "string") return { ok: true, value };
  const typed = value.trim();
  if (!typed) return missing;
  if (scalar === "boolean") {
    const known = YES_NO[typed];
    return known === undefined ? missing : { ok: true, value: known };
  }
  if (scalar !== "number") return { ok: true, value: typed };
  const match = numberMatch(typed);
  return match && !match.percent && Number.isFinite(Number(match.raw))
    ? { ok: true, value: Number(match.raw) }
    : { ok: false, hint: `「${title}」的取值只能填数字` };
}

/** The check a draft amounts to, or the first thing it still lacks. */
export function readCheck(
  { column, clock, params, row, value, scale, rounded }: CheckDraft,
  frame: CheckFrame,
): { ok: true; check: SubmittedCheck } | { ok: false; hint: string } {
  const at = ClockPointSchema.safeParse(clock.trim());
  if (!at.success) return { ok: false, hint: "时点格式示例：2026-11、2026-Q4、2026" };
  const bound: Record<string, unknown> = {};
  const [grouping, ...others] = frame.params.filter(({ type }) => type === "dimensions");
  for (const { name } of others) bound[name] = [];
  // The kernel removes intrinsic keys at each call boundary and keeps required grouping arguments.
  if (grouping) bound[grouping.name] = row.map((group) => group.column);
  for (const def of frame.params) {
    if (def.type === "dimensions") continue;
    const parsed = parseParamText(def, params[def.name] ?? "");
    if (!parsed.ok) return parsed;
    bound[def.name] = parsed.value;
  }
  const row_where: Record<string, Scalar> = {};
  for (const group of row) {
    const dimension = frame.dimensions.find(({ key }) => key === group.column);
    const named = groupValue(group.value, dimension ?? { title: group.column, scalar: "string" });
    if (!named.ok) return named;
    row_where[group.column] = named.value;
  }
  for (const key of frame.fixed ?? []) {
    if (!Object.hasOwn(row_where, key)) {
      const title = frame.dimensions.find((d) => d.key === key)?.title ?? key;
      return { ok: false, hint: `请填写「${title}」的取值` };
    }
  }
  if (!value.trim()) return { ok: false, hint: "请填写已核实的值" };
  const measure = frame.measures.find(({ key }) => key === column);
  if (!measure) return { ok: false, hint: "请选择要核对的数值" };
  const unit = sourceUnit(measure, scale);
  const known = typedValue(value, unit, rounded);
  if (!known && typeof unit === "object")
    return {
      ok: false,
      hint: `请按「${unitLabel({ value_unit: unit })}」填写已核实的值，只填数字`,
    };
  if (!known)
    return {
      ok: false,
      hint: unit === "percent" ? "请填写百分比，如 3.2 或 3.2%" : "已核实的值只能填数字",
    };
  return {
    ok: true,
    check: {
      clock: at.data,
      params: bound,
      ...(row.length > 0 && { row_where }),
      column,
      ...known,
    },
  };
}

/** The groups a card shows, each as what singles it out; a card of one overall row has none. */
export function cardGroups({
  columns,
  rows,
}: Pick<CrystalBoxPayload, "columns" | "rows">): { label: string; row: CheckDraft["row"] }[] {
  const keys = columns.filter(({ role }) => role === "dimension").map(({ key }) => key);
  if (keys.length === 0) return [];
  const groups = new Map<string, CheckDraft["row"]>();
  for (const cells of rows) {
    if (keys.some((key) => cells[key]?.suppressed)) continue;
    const row = keys.map((column) => ({ column, value: cells[column]?.value ?? null }));
    groups.set(dotted(row.map(({ value }) => groupText(value))), row);
  }
  return [...groups].map(([label, row]) => ({ label, row }));
}

const CHECK_NODE = /^checks\.(\d+)$/;
/** Positions of the submitted checks a refusal names. */
export const refusedChecks = (diagnostics: readonly { node_id: string }[]): number[] =>
  diagnostics.flatMap(({ node_id }) => {
    const at = CHECK_NODE.exec(node_id)?.[1];
    return at === undefined ? [] : [Number(at)];
  });

/** How many checks one publication may carry. */
export const MAX_CHECKS = 50;

/** The first thing that keeps a metric from being published, as what to do about it. */
export function publishBlocker({
  title,
  id,
  version,
  checks,
  published,
}: {
  title: string;
  id: string;
  version: string;
  checks: readonly ReturnType<typeof readCheck>[];
  published: readonly Pick<CertifiedUnitView, "id" | "version">[];
}): string | undefined {
  if (!title.trim()) return "请填写名称";
  if (!id) return "请填写业务标识";
  if (!isUnitId(id)) return "请修改业务标识";
  if (!version.trim()) return "请填写版本";
  if (published.some((unit) => unit.id === id && unit.version === version.trim()))
    return `「${id}」已经有版本 ${version.trim()}，请换一个版本号或业务标识`;
  for (const [at, read] of checks.entries())
    if (!read.ok) return `第 ${at + 1} 项核对：${read.hint}`;
  return undefined;
}

const UNIT_ID = /^[a-z][a-z0-9_]*$/;
/** What a personal metric is called when nobody named it. */
const GENERATED_ID = /^m_[0-9a-f]{8}$/;

export const isUnitId = (id: string): boolean =>
  UNIT_ID.test(id) && !isSyntheticViewId(id) && !isSyntheticMetricId(id);

/** An official identifier for a metric: its own name, or what it is about when it has none. */
export function suggestUnitId(
  id: string,
  { derived_from, recipe }: Pick<MetricInspection, "derived_from" | "recipe">,
): string {
  if (!GENERATED_ID.test(id) && !isSyntheticMetricId(id)) return `${id}_official`;
  return `${derived_from?.id ?? recipe.primary_measure ?? "metric"}_custom`;
}
