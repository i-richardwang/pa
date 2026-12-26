import { z } from "zod";
import { ClockSpecSchema, type ClockSpec } from "../protocol/clock.ts";
import {
  canonical,
  GroupBySchema,
  COLUMN_REF_RE,
  ScalarSchema,
} from "../protocol/schema_primitives.ts";
import type { KernelDiagnostic, OutputColumn, Scalar } from "../protocol/types.ts";
import { checkCell, executeUnit, type AssertionOutcome, type ExecuteInput } from "./executor.ts";
import type { AnalysisViewer } from "./types.ts";

/** 0 commits to an exact integer. "units" rounds to ones; -3 rounds to thousands. */
export const FigurePrecisionSchema = z.union([
  z.number().int().min(-8).max(12),
  z.literal("units"),
]);

/**
 * A figure someone already knows, as they read it off a report: 3.2% is `expect: 0.032` to
 * `decimals: 3`. It is held against a run once and is no part of any unit.
 */
export interface FigureCheckSpec {
  clock: ClockSpec;
  group_by?: string[];
  params: Record<string, unknown>;
  /** Column values that single out the row; without it the result has only one. */
  row_where?: Record<string, Scalar>;
  column: string;
  expect: number;
  decimals: z.infer<typeof FigurePrecisionSchema>;
}
export const FigureCheckSpecSchema: z.ZodType<FigureCheckSpec> = z.strictObject({
  clock: ClockSpecSchema,
  group_by: GroupBySchema.optional(),
  params: z.record(z.string(), z.unknown()),
  row_where: z.record(z.string(), ScalarSchema).optional(),
  column: z.string().regex(COLUMN_REF_RE),
  expect: z.number(),
  decimals: FigurePrecisionSchema,
});

export type FigureOutcome = Omit<AssertionOutcome, "id"> & { measure?: OutputColumn };

/** Decimal digits a double can distinguish when verifying rounded figures. */
const DIGITS = 15;

interface Decimal {
  sign: -1 | 0 | 1;
  digits: string;
  /** Value equals `sign * BigInt(digits) * 10^exp`, with trailing zeros stripped from `digits`. */
  exp: number;
}

/** Exact shortest decimal representation of a finite JS number, with zero pre-rounding. */
function parseDecimal(value: number): Decimal {
  if (value === 0) return { sign: 0, digits: "0", exp: 0 };
  const sign: -1 | 1 = value < 0 ? -1 : 1;
  const [mantissa, expPart] = String(Math.abs(value)).split("e");
  const dot = mantissa!.indexOf(".");
  const raw = dot === -1 ? mantissa! : mantissa!.slice(0, dot) + mantissa!.slice(dot + 1);
  const frac = dot === -1 ? 0 : mantissa!.length - dot - 1;
  const noLeading = raw.replace(/^0+/, "");
  const digits = noLeading.replace(/0+$/, "");
  if (!digits) return { sign: 0, digits: "0", exp: 0 };
  return { sign, digits, exp: Number(expPart ?? 0) - frac + (noLeading.length - digits.length) };
}

/** `value` rounded to `decimals` places in one pass, halves away from zero, in units of `10^-decimals`. */
function roundToUnits(value: number, decimals: number): bigint {
  const { sign, digits, exp } = parseDecimal(value);
  if (sign === 0) return 0n;
  const shift = exp + decimals;
  if (shift >= 0) return BigInt(sign) * BigInt(digits) * 10n ** BigInt(shift);
  const drop = -shift;
  if (drop > digits.length) return 0n;
  const whole = drop === digits.length ? 0n : BigInt(digits.slice(0, digits.length - drop));
  const cut = digits[digits.length - drop]!;
  return BigInt(sign) * (cut >= "5" ? whole + 1n : whole);
}

/** Why no result could bear `figure` out, or could only seem to; nothing where one can. */
function unverifiable(
  { column, expect, decimals }: FigureCheckSpec,
  found: OutputColumn | undefined,
): string | undefined {
  if (!found) return `结果中没有列「${column}」`;
  if (found.role !== "measure") return `只能核对指标度量列，不能核对维度列「${found.title}」`;
  if (!Number.isFinite(expect)) return `期望值 ${expect} 不是有效数字`;
  const places = decimals === "units" ? 0 : decimals;
  const { sign, digits, exp } = parseDecimal(expect);
  if (sign !== 0 && -exp > places)
    return places < 0
      ? `期望值 ${expect} 应为 ${10 ** -places} 的整数倍`
      : `期望值 ${expect} 的小数位数超过了注明的 ${places} 位`;
  if (decimals === 0 && !Number.isSafeInteger(expect)) return "期望值超出了安全整数范围";
  if (sign !== 0 && decimals !== 0 && digits.length + Math.max(0, exp + places) > DIGITS)
    return `期望值连同小数超过 ${DIGITS} 位有效数字`;
  return undefined;
}

function bearsOut({ expect, decimals }: FigureCheckSpec, actual: number): boolean {
  if (decimals === 0) return Math.abs(actual - expect) <= 1e-9;
  const places = decimals === "units" ? 0 : decimals;
  return roundToUnits(actual, places) === roundToUnits(expect, places);
}

/** Holds `figures` against runs of the unit, one outcome each in their order. */
export async function verifyFigures(
  input: Omit<ExecuteInput, "clock" | "params" | "group_by" | "viewer"> & {
    viewer: AnalysisViewer;
  },
  figures: readonly FigureCheckSpec[],
): Promise<
  { ok: true; outcomes: FigureOutcome[] } | { ok: false; diagnostics: KernelDiagnostic[] }
> {
  const runs = new Map<string, ReturnType<typeof executeUnit>>();
  const outcomes: FigureOutcome[] = [];
  for (const figure of figures) {
    const { clock, group_by, params } = figure;
    const key = canonical([clock, group_by, params]);
    const run = await (runs.get(key) ?? executeUnit({ ...input, clock, group_by, params }));
    if (!run.ok) return run;
    runs.set(key, Promise.resolve(run));
    const { columns, rows } = run.result;
    const measure = columns.find(({ key }) => key === figure.column);
    const detail = unverifiable(figure, measure);
    outcomes.push(
      detail
        ? { passed: false, actual: undefined, expected: figure.expect, detail }
        : { measure, ...checkCell(rows, figure, (actual) => bearsOut(figure, actual)) },
    );
  }
  return { ok: true, outcomes };
}
