import type { DuckDBInstance } from "@duckdb/node-api";
import {
  type ClockSpec,
  diagnostic,
  executeUnit,
  type ExecutionResult,
  formatExactValue,
  KernelError,
  type OrgScope,
  resolveUnitClock,
  type Scalar,
  typeCheckAnalysis,
  verifyFigures,
} from "@pa/kernel";
import type { z } from "zod";
import type { CertificationEvidence, FigureSpec } from "../protocol/workspace.ts";
import type { AdmittedMetric } from "./discovery.ts";
import type { certifyInput } from "./inputs.ts";
import { frozenClock } from "./views.ts";
import { resolveFixedClock } from "./query.ts";
import type { EvidenceGovernance } from "./records.ts";
import type { RequestContext } from "./request_context.ts";
import { WHOLE_GRANT } from "./viewer_adapter.ts";

type SubmittedCheck = z.output<typeof certifyInput>["checks"][number];
type Attested = Extract<CertificationEvidence, { basis: "attested" }>;
type Snapshot = Extract<CertificationEvidence, { basis: "snapshot" }>;

/** An official unit about to be certified, and where its figures are computed. */
interface Candidate extends AdmittedMetric {
  ctx: RequestContext;
  /** The part of the organization its certifier reads, which every figure stands for. */
  org_scope: OrgScope;
  instance: DuckDBInstance;
  signal: AbortSignal;
  onDataRead?: (sources: readonly string[]) => void;
}

const frameOf = ({ ctx, unit, instance, signal, onDataRead }: Candidate) => ({
  signal,
  instance,
  unit,
  catalog: ctx.pkg.catalog,
  policy: ctx.policy,
  registry: ctx.registry,
  viewer: ctx.analysisFor(WHOLE_GRANT),
  manifest: ctx.pkg.manifest,
  require_aggregated: true,
  ...(onDataRead && { onDataRead }),
});

/**
 * What `candidate` is certified on: every figure submitted, each held to the data, and one of its
 * own latest result, computed here and never taken from the request. A latest result that is empty
 * or protected shows no such figure, and then the submitted ones stand alone; without any there is
 * nothing to certify on.
 */
export async function gatherEvidence(
  candidate: Candidate,
  submitted: readonly SubmittedCheck[],
): Promise<{ evidence: CertificationEvidence[]; governance: EvidenceGovernance[] }> {
  const checked = submitted.map((check, i) => attest(candidate, check, `checks.${i}`));
  const attested = checked.map((item) => item.evidence);
  const governance = checked.map((item) => item.governance);
  await verify(candidate, attested);
  const snapshot = await snapshotOf(candidate, attested[0]?.figure.params);
  if (snapshot)
    return {
      evidence: [...attested, snapshot.evidence],
      governance: [...governance, snapshot.governance],
    };
  if (!attested.length)
    throw new KernelError([
      diagnostic(
        "LIFECYCLE_INVALID",
        "checks",
        "最新结果为空或受最小样本量保护，没有可留底的数值",
        "请在 checks 中提供至少一项已核对的数值",
      ),
    ]);
  return { evidence: attested, governance };
}

/**
 * Digits a double keeps however its additions were ordered. A snapshot is computed again whenever
 * the certification is planned, and only a figure that moved makes it another certification.
 */
const STABLE_DIGITS = 12;
export const settledEvidence = (evidence: CertificationEvidence): CertificationEvidence =>
  evidence.basis === "snapshot"
    ? { ...evidence, value: Number(evidence.value.toPrecision(STABLE_DIGITS)) }
    : evidence;

/** A submitted check as it goes on record: at fixed points, with every parameter it ran under. */
function attest(
  candidate: Candidate,
  check: SubmittedCheck,
  at: string,
): { evidence: Attested; governance: EvidenceGovernance } {
  const { row_where, column, expect, decimals } = check;
  try {
    const clock = fixedClock(candidate, resolveFixedClock(check.clock));
    const bound = typeCheckAnalysis({
      ...frameOf(candidate),
      clock,
      group_by: check.group_by,
      params: check.params,
    });
    if (!bound.ok) throw new KernelError(bound.diagnostics);
    const { params, accessed_sources, suppression } = bound.checked;
    const { org_scope } = candidate;
    const figure = {
      clock,
      group_by: bound.checked.group_by,
      params,
      ...(row_where && { row_where }),
      column,
      org_scope,
    };
    return {
      evidence: { basis: "attested", figure, expect, decimals },
      governance: { accessed_sources, suppression },
    };
  } catch (error) {
    if (!(error instanceof KernelError)) throw error;
    throw new KernelError(error.diagnostics.map((d) => ({ ...d, node_id: at })));
  }
}

/** A check never moves with the data: `latest` stands for the points it means today. */
function fixedClock({ ctx, unit }: Candidate, clock: ClockSpec): ClockSpec {
  const points = resolveUnitClock(unit, ctx.registry, ctx.pkg.manifest, clock);
  return frozenClock(
    clock,
    points.map((p) => p.label),
  );
}

async function verify(candidate: Candidate, attested: readonly Attested[]) {
  const verified = await verifyFigures(
    frameOf(candidate),
    attested.map(({ figure: { org_scope: _, ...figure }, expect, decimals }) => ({
      ...figure,
      expect,
      decimals,
    })),
  );
  if (!verified.ok) throw new KernelError(verified.diagnostics);
  const failed = verified.outcomes.flatMap(({ passed, expected, actual, detail, measure }, i) => {
    if (passed) return [];
    const item = `第 ${i + 1} 项核对`;
    const { decimals } = attested[i]!;
    const unit = measure?.value_unit;
    const show = (value: number, places?: number) =>
      formatExactValue(value, measure ?? {}, places).replaceAll(",", "") +
      (typeof unit === "object" ? ` ${unit.symbol}` : "");
    const found = typeof actual === "number" ? `实际为 ${show(actual)}` : foundInstead(actual);
    return [
      diagnostic(
        "LIFECYCLE_INVALID",
        `checks.${i}`,
        detail
          ? `${item}无法进行：${detail}`
          : `${item}没有对上：期望 ${show(expected, decimals === "units" ? 0 : decimals)}，${found}`,
        "核对计算方法或期望值后再试",
      ),
    ];
  });
  if (failed.length) throw new KernelError(failed);
}

function foundInstead(actual: Scalar | undefined): string {
  if (actual === undefined) return "实际没有对应的行";
  return actual === null ? "实际为空或受最小样本量保护" : `实际为 ${String(actual)}`;
}

/**
 * The overall figure of the latest result, or its first one where it cannot go ungrouped. A
 * parameter without a default takes the value the first submitted check gave it.
 */
async function snapshotOf(
  candidate: Candidate,
  given: Record<string, unknown> | undefined,
): Promise<{ evidence: Snapshot; governance: EvidenceGovernance } | undefined> {
  const { unit, graph, org_scope } = candidate;
  const params: Record<string, unknown> = {};
  for (const p of unit.params) {
    if (p.default === undefined && given) params[p.name] = given[p.name];
    else if (p.default === undefined)
      throw new KernelError([
        diagnostic(
          "LIFECYCLE_INVALID",
          "checks",
          `参数「${p.title ?? p.name}」没有默认值，无法计算留底数值`,
          "请在 checks 中提供至少一项写明该参数取值的已核对数值",
        ),
      ]);
  }
  const run = await executeUnit({
    ...frameOf(candidate),
    clock: { kind: "latest" },
    group_by: graph.group_by,
    params,
  });
  if (!run.ok) throw new KernelError(run.diagnostics);
  const { checked, meta } = run.result;
  const found = firstFigure(run.result, unit.primary_measure);
  if (!found) return undefined;
  const clock = frozenClock({ kind: "latest" }, meta.clock_points);
  const { value, ...cell } = found;
  return {
    evidence: {
      basis: "snapshot",
      figure: { clock, group_by: checked.group_by, params: checked.params, ...cell, org_scope },
      value,
    },
    governance: {
      accessed_sources: checked.accessed_sources,
      suppression: checked.suppression,
    },
  };
}

/** The first figure anyone may read, the primary measure's before any other. */
function firstFigure(
  { columns, rows }: ExecutionResult,
  primary: string | undefined,
): (Pick<FigureSpec, "row_where" | "column"> & { value: number }) | undefined {
  const measures = columns
    .filter((c) => c.role === "measure")
    .toSorted((a, b) => Number(b.key === primary) - Number(a.key === primary));
  const dimensions = columns.filter((c) => c.role === "dimension");
  for (const { key } of measures)
    for (const row of rows) {
      const cell = row[key];
      if (cell?.suppressed || typeof cell?.value !== "number" || !Number.isFinite(cell.value))
        continue;
      if (dimensions.some((d) => row[d.key]?.suppressed)) continue;
      return {
        ...(dimensions.length > 0 && {
          row_where: Object.fromEntries(dimensions.map((d) => [d.key, row[d.key]?.value ?? null])),
        }),
        column: key,
        value: cell.value,
      };
    }
  return undefined;
}
