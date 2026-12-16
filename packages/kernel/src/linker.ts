import {
  instantiateCall,
  primaryInput,
  rootSource,
  topoSort,
  type AnalysisUnit,
  type CallNode,
  type GraphNode,
  type ParamDef,
  type UnitResolver,
} from "./ir.ts";
import { paramValueToDate } from "./temporal.ts";
import { diagnostic, type KernelDiagnostic } from "./types.ts";

export interface CallOrigin {
  call_id: string;
  unit_id: string;
  version: string;
  title: string;
  status: AnalysisUnit["status"];
  args: CallNode["args"];
}

/** A node of the call-inlined graph; a `call` node remains as an alias of its callee output. */
export interface LinkedNode {
  node: GraphNode;
  origin?: CallOrigin;
  alias_of?: string;
}

const MAX_CALL_DEPTH = 8;

/** Inlines every `call` in dependency order. */
export function linkCalls(
  unit: AnalysisUnit,
  registry: UnitResolver,
  diags: KernelDiagnostic[],
  stack: string[] = [unit.id],
  origin?: CallOrigin,
): LinkedNode[] | undefined {
  const { order, diagnostics } = topoSort(unit);
  diags.push(...diagnostics);
  if (diagnostics.length) return undefined;
  const out: LinkedNode[] = [];
  for (const node of order) {
    if (node.op !== "call") {
      out.push({ node, origin });
      continue;
    }
    const callee = registry.resolve(node.unit_id, node.version);
    const fail = (code: "REFERENCE_UNKNOWN" | "GRAPH_INVALID", message: string, hint: string) =>
      diags.push(diagnostic(code, node.id, message, hint));
    if (!callee) {
      const version = node.version ? ` v${node.version}` : "";
      fail(
        "REFERENCE_UNKNOWN",
        `被调用单元「${node.unit_id}${version}」不存在`,
        "请先在注册表中登记该单元",
      );
      return undefined;
    }
    if (stack.includes(callee.id) || stack.length >= MAX_CALL_DEPTH) {
      fail(
        "GRAPH_INVALID",
        `调用链「${[...stack, callee.id].join(" → ")}」成环或过深`,
        "移除循环调用",
      );
      return undefined;
    }
    const outputId = `${node.id}__${callee.output}`;
    const inst = instantiateCall(node, callee, outputId);
    diags.push(...inst.diagnostics);
    if (inst.diagnostics.length) return undefined;
    const { id: unit_id, version, title, status } = callee;
    const inner = linkCalls(
      { ...callee, nodes: inst.nodes, output: outputId, params: unit.params },
      registry,
      diags,
      [...stack, callee.id],
      { call_id: node.id, unit_id, version, title, status, args: node.args },
    );
    if (!inner) return undefined;
    out.push(...inner, { node, origin, alias_of: outputId });
  }
  return out;
}

/** The catalog source whose watermark anchors the observation clock: the output's root read. */
export function anchorSource(linked: LinkedNode[], output: string): string | undefined {
  const byId = new Map(linked.map((f) => [f.node.id, f]));
  let cursor: string | undefined = output;
  for (let hops = 0; cursor && hops < 10_000; hops++) {
    const f = byId.get(cursor);
    if (!f) return undefined;
    const source = rootSource(f.node);
    if (source) return source;
    cursor = f.alias_of ?? primaryInput(f.node);
  }
  return undefined;
}

export interface ResolvedParams {
  values: Record<string, unknown>;
  /** Time params as inclusive end / start dates for time evaluation. */
  ends: Record<string, string>;
  starts: Record<string, string>;
}

const TIME_PARAM_TYPES = new Set(["date", "month", "year"]);

export function isTimeParam(def: ParamDef): boolean {
  return TIME_PARAM_TYPES.has(def.type);
}

export function resolveParams(
  defs: ParamDef[],
  provided: Record<string, unknown>,
  diags: KernelDiagnostic[],
): ResolvedParams {
  const out: ResolvedParams = { values: {}, ends: {}, starts: {} };
  const invalid = (message: string, hint: string) =>
    diags.push(diagnostic("PARAM_INVALID", "", message, hint));
  const known = new Set(defs.map((d) => d.name));
  for (const name of Object.keys(provided))
    if (!known.has(name))
      diags.push(
        diagnostic(
          "REFERENCE_UNKNOWN",
          "",
          `传入了未声明的参数「${name}」`,
          `已声明参数：${[...known].join("、")}`,
        ),
      );
  for (const def of defs) {
    const value = provided[def.name] ?? def.default;
    if (value === undefined)
      invalid(`参数「${def.title}」缺少取值且无默认值`, `请传入「${def.name}」`);
    else if (!paramValueValid(def, value))
      invalid(`参数「${def.title}」的取值与类型 ${def.type} 不符`, "请按参数类型传值");
    else {
      out.values[def.name] = value;
      if (!isTimeParam(def)) continue;
      const type = def.type as "date" | "month" | "year";
      out.ends[def.name] = paramValueToDate(type, value, "end");
      out.starts[def.name] = paramValueToDate(type, value, "start");
    }
  }
  return out;
}

function paramValueValid(def: ParamDef, value: unknown): boolean {
  const list = (t: string) =>
    Array.isArray(value) && value.length > 0 && value.every((v) => typeof v === t);
  switch (def.type) {
    case "string":
    case "boolean":
      return typeof value === def.type;
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "year":
      return Number.isInteger(value) && (value as number) >= 1900 && (value as number) <= 2200;
    case "month":
      return typeof value === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
    case "date":
      return (
        typeof value === "string" && /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(value)
      );
    case "string_list":
      return list("string");
    case "number_list":
      return list("number");
  }
}
