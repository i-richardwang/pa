import type { ClockBinding, ClockSpec } from "../protocol/clock.ts";
import { diagnostic, KernelError, type KernelDiagnostic } from "../protocol/types.ts";
import { isReservedMetricId } from "../protocol/view_spec.ts";
import type { Publication } from "./catalog.ts";
import { parseUnit, type AnalysisUnit, type GraphNode, type UnitResolver } from "./ir.ts";
import { expandCalls, latestWatermark, linkCalls } from "./linker.ts";
import { resolveClockPin } from "./temporal.ts";
import { checkDefinition } from "./type_checker.ts";
import type { DefinitionInput, DefinedGraph } from "./check_context.ts";

function lifecycleError(message: string, suggestion: string, node_id = ""): KernelError {
  return new KernelError([diagnostic("LIFECYCLE_INVALID", node_id, message, suggestion)]);
}

type UnitSpace = AnalysisUnit["space"];

// Dependency order and file names say nothing about the current definition. Numeric runs
// in version identifiers compare as numbers; distinguish spellings such as 01 and 1 too.
const versionOrder = new Intl.Collator("en", { numeric: true });
export function compareUnitVersions(a: AnalysisUnit, b: AnalysisUnit): number {
  return (
    versionOrder.compare(a.version, b.version) ||
    (a.version === b.version ? 0 : a.version < b.version ? -1 : 1)
  );
}

/** Versioned unit store. Certified discovery never surfaces personal units. */
export class UnitRegistry implements UnitResolver {
  private readonly units = new Map<string, AnalysisUnit[]>();
  private readonly locals = new Map<string, AnalysisUnit>();

  clone(): UnitRegistry {
    const registry = new UnitRegistry();
    for (const [id, versions] of this.units) registry.units.set(id, versions);
    for (const [id, unit] of this.locals) registry.locals.set(id, unit);
    return registry;
  }
  /** A copy that also resolves run-local `units`, which stay unregistered: discovery never lists them. */
  overlay(units: AnalysisUnit | readonly AnalysisUnit[]): UnitRegistry {
    const registry = this.clone();
    const list: readonly AnalysisUnit[] = Array.isArray(units) ? units : [units as AnalysisUnit];
    for (const unit of list) registry.locals.set(unit.id, unit);
    return registry;
  }
  register(input: AnalysisUnit): AnalysisUnit {
    const unit = parseUnit(input);
    if (isReservedMetricId(unit.id))
      throw lifecycleError(`单元 ID「${unit.id}」为系统保留标识`, "请使用业务指标标识");
    if ((unit.status === "certified") !== (unit.space === "certified"))
      throw lifecycleError(
        `单元「${unit.title}」的状态「${unit.status}」与空间「${unit.space}」不匹配`,
        "认证单元只能位于 certified 空间，草稿与派生单元只能位于 personal 空间",
      );
    const floating = unit.nodes.find((n) => n.op === "call" && !n.version);
    if (unit.status === "certified" && floating)
      throw lifecycleError(
        "认证单元内的 call 必须显式锁定被调用单元的版本号",
        "请在 call 上写明 version，或通过认证自动锁定",
        floating.id,
      );
    const versions = this.units.get(unit.id) ?? [];
    if (versions.some((v) => v.version === unit.version))
      throw lifecycleError(
        `单元「${unit.id}」的版本 ${unit.version} 已存在`,
        "已登记版本不可变，请递增版本号",
      );
    if (versions.length && versions[0]!.space !== unit.space)
      throw lifecycleError(
        `单元「${unit.id}」已登记在「${versions[0]!.space}」空间`,
        "请使用新的单元 ID",
      );
    this.units.set(unit.id, [...versions, unit].sort(compareUnitVersions));
    return unit;
  }

  resolve(unitId: string, version?: string): AnalysisUnit | undefined {
    const local = this.locals.get(unitId);
    if (local) return !version || local.version === version ? local : undefined;
    const versions = this.units.get(unitId);
    if (!versions) return undefined;
    return version ? versions.find((v) => v.version === version) : versions.at(-1);
  }

  versions(unitId: string): string[] {
    return (this.units.get(unitId) ?? []).map((v) => v.version);
  }

  listCertified(): AnalysisUnit[] {
    return [...this.units.values()].map((v) => v.at(-1)!).filter((u) => u.status === "certified");
  }

  listSpace(space: UnitSpace): AnalysisUnit[] {
    return [...this.units.values()].map((v) => v.at(-1)!).filter((u) => u.space === space);
  }
}

/**
 * Opens editable steps, keeping calls that scope a forwarded grouping to their own grain.
 * With `onlyCalls`, only those steps of `unit` itself are opened, one level.
 */
export function unfold(
  unit: AnalysisUnit,
  registry: UnitResolver,
  onlyCalls?: readonly string[],
): AnalysisUnit {
  const resolved = onlyCalls?.map((target) => {
    const byId = unit.nodes.find((n) => n.op === "call" && n.id === target);
    if (byId) return byId.id;
    const byUnit = unit.nodes.filter((n) => n.op === "call" && n.unit_id === target);
    if (byUnit.length === 1) return byUnit[0]!.id;
    if (byUnit.length > 1)
      throw new KernelError([
        diagnostic(
          "PARAM_INVALID",
          target,
          `「${unit.title}」多次调用了「${target}」，请改用具体 call 步骤 ID 区分`,
          `可展开的步骤：${byUnit.map((n) => n.id).join("、")}`,
        ),
      ]);
    throw new KernelError([
      diagnostic(
        "REFERENCE_UNKNOWN",
        target,
        `「${unit.title}」没有名为「${target}」的 call 步骤或子指标`,
        `可展开的步骤：${
          unit.nodes
            .flatMap((n) => (n.op === "call" ? [`${n.id}（${n.unit_id}）`] : []))
            .join("、") || "（无）"
        }`,
      ),
    ]);
  });
  const opened = resolved && new Set(resolved);
  return parseUnit({ ...unit, nodes: expandCalls(unit, registry, opened).map((e) => e.node) });
}

/** Pins every `call` in `unit` to the exact callee version it currently resolves to. */
export function pinUnitCalls(unit: AnalysisUnit, registry: UnitResolver): AnalysisUnit {
  return {
    ...unit,
    nodes: unit.nodes.map((n) => {
      if (n.op !== "call" || n.version) return n;
      const callee = registry.resolve(n.unit_id);
      return callee ? { ...n, version: callee.version } : n;
    }),
  };
}

/** Pins every `call` to the exact certified callee version it resolves to today. */
function pinCalls(
  nodes: GraphNode[],
  registry: UnitResolver,
  diagnostics: KernelDiagnostic[],
): GraphNode[] {
  return nodes.map((n) => {
    if (n.op !== "call") return n;
    const callee = registry.resolve(n.unit_id, n.version);
    if (!callee)
      diagnostics.push(
        diagnostic("REFERENCE_UNKNOWN", n.id, `被调用单元「${n.unit_id}」不存在`, "请先登记该单元"),
      );
    else if (callee.status !== "certified")
      diagnostics.push(
        diagnostic(
          "LIFECYCLE_INVALID",
          n.id,
          `官方指标只能引用官方指标，「${callee.title}」仍是${callee.status === "draft" ? "草稿" : "派生"}`,
          "请先把被引用的指标发布为官方指标，或把其步骤直接并入本指标",
        ),
      );
    return callee ? { ...n, version: callee.version } : n;
  });
}

export type ValidationContext = Omit<DefinitionInput, "unit" | "require_aggregated">;

interface CertifyOptions {
  version: string;
  id?: string;
  title?: string;
  domain?: string;
  validation: ValidationContext;
}

type LifecycleResult =
  | { ok: true; unit: AnalysisUnit }
  | { ok: false; diagnostics: KernelDiagnostic[] };

/**
 * Seals a draft as certified without touching what it computes: every call is pinned to the
 * certified version it resolves to, and the sealed unit must be sound as written, names included.
 */
export function certify(draft: AnalysisUnit, options: CertifyOptions): LifecycleResult {
  if (draft.status === "certified" || draft.space === "certified")
    return {
      ok: false,
      diagnostics: [
        diagnostic(
          "LIFECYCLE_INVALID",
          "",
          `「${draft.title}」已经是官方指标，不能再次发布`,
          "请改选个人空间里的草稿、派生指标",
        ),
      ],
    };
  const { validation, version, id, title, domain } = options;
  const targetId = id ?? draft.id;
  if (isReservedMetricId(targetId))
    return {
      ok: false,
      diagnostics: [
        diagnostic(
          "LIFECYCLE_INVALID",
          "",
          `正式指标 ID「${targetId}」为系统保留标识`,
          "请使用业务指标标识",
        ),
      ],
    };
  const diagnostics: KernelDiagnostic[] = [];
  const nodes = pinCalls(draft.nodes, validation.registry, diagnostics);
  if (diagnostics.length) return { ok: false, diagnostics };
  const unit: AnalysisUnit = {
    ...draft,
    version,
    ...(id !== undefined && { id }),
    ...(title !== undefined && { title }),
    ...(domain !== undefined && { domain }),
    status: "certified",
    space: "certified",
    nodes,
  };
  const checked = checkDefinition({ ...validation, unit });
  if (!checked.ok) return checked;
  const issues = publicationUnitIssues(checked.checked);
  return issues.length
    ? { ok: false, diagnostics: issues }
    : { ok: true, unit: checked.checked.unit };
}

/** Check the declared/inherited unit before the raw-number display default is applied. */
export function publicationUnitIssues(checked: DefinedGraph): KernelDiagnostic[] {
  return Object.entries(checked.output.type.columns).flatMap(([key, column]) =>
    column.role === "measure" && column.quantity === "rate" && !column.value_unit
      ? [
          diagnostic(
            "LIFECYCLE_INVALID",
            checked.unit.output,
            `请在发布前为比值列「${key}」声明 value_unit`,
            "比例用 percent，无单位的数值用 number，其余填写实际单位",
          ),
        ]
      : [],
  );
}

/** Resolves a trailing clock pin against the watermark `latest` would resolve to for `unit`. */
export function resolveArtifactClock(
  pin: ClockBinding,
  unit: AnalysisUnit,
  registry: UnitResolver,
  manifest: Publication,
): ClockSpec {
  if (pin.mode === "fixed" || pin.spec.kind === "latest") return resolveClockPin(pin, undefined);
  const diagnostics: KernelDiagnostic[] = [];
  const linked = linkCalls(unit, registry, diagnostics);
  if (!linked) throw new KernelError(diagnostics);
  return resolveClockPin(pin, latestWatermark(linked, unit.output, manifest.watermarks));
}
