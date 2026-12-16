import {
  defineCatalog,
  exprColumns,
  implicitScanColumns,
  leafColumns,
  measureLeaves,
  nodeInputs,
  orgColumns,
  rlsFor,
  rootSource,
  unfold,
  type AnalysisUnit,
  type Catalog,
  type CheckedGraph,
  type GraphNode,
  type UnitResolver,
  type ViewerContext,
} from "@pa/kernel";
import type { OrgScope } from "@pa/semantic";
import type { Principal } from "../engine/access_control.ts";

type Selection = Extract<OrgScope, { kind: "scoped" }>;
type Grant = { all: true } | { all: false; orgs: string[]; paths: string[] };

const CANONICAL_PATH = /^\/(?:[^/]+\/)+$/;

function grantOf(scope: Selection, deptPathIndex?: ReadonlyMap<string, string[]>): Grant {
  const paths = (scope.department_ids ?? []).flatMap((id) => {
    if (CANONICAL_PATH.test(id)) return [id];
    if (!id || id.includes("/")) return [];
    return (deptPathIndex?.get(id) ?? []).filter((p) => CANONICAL_PATH.test(p));
  });
  // 内核把 "*" 视为全量授权，范围授权中的同名组织不得透传。
  const orgs = (scope.organizations ?? []).filter((o) => o && o !== "*");
  return { all: false, orgs: [...new Set(orgs)], paths: [...new Set(paths)] };
}

// 组织名与部门路径的交叉项无法在不读数据的情况下判定包含关系，按失败关闭丢弃。
function intersect(a: Grant, b: Grant): Grant {
  if (a.all) return b;
  if (b.all) return a;
  const within = (path: string, prefixes: string[]) => prefixes.some((p) => path.startsWith(p));
  return {
    all: false,
    orgs: a.orgs.filter((o) => b.orgs.includes(o)),
    paths: [
      ...new Set([
        ...a.paths.filter((p) => within(p, b.paths)),
        ...b.paths.filter((p) => within(p, a.paths)),
      ]),
    ],
  };
}

/** Every sensitivity domain declared on a source or column of the catalog. */
export function catalogSensitivities(catalog: Catalog): string[] {
  const tags = new Set<string>();
  for (const source of Object.values(catalog.sources)) {
    for (const tag of source.sensitivity ?? []) tags.add(tag);
    for (const column of Object.values(source.columns))
      for (const tag of column.sensitivity ?? []) tags.add(tag);
  }
  return [...tags].sort();
}

/**
 * Maps an authenticated principal onto the kernel viewer. The query-level `orgFilter` only narrows
 * `orgScope`; `deptPathIndex` maps a department id to its canonical `/id1/id2/` subtree prefixes.
 */
export function principalToViewer(
  principal: Principal,
  catalog: Catalog,
  deptPathIndex?: ReadonlyMap<string, string[]>,
): ViewerContext {
  const toGrant = (scope: OrgScope | undefined): Grant =>
    !scope || scope.kind === "all" ? { all: true } : grantOf(scope, deptPathIndex);
  const grant = intersect(toGrant(principal.orgScope), toGrant(principal.orgFilter));
  return {
    viewer_id: principal.userId,
    authorized_orgs: grant.all ? ["*"] : grant.orgs,
    authorized_dept_paths: grant.all ? [] : grant.paths,
    capabilities: {
      pii_drilldown:
        principal.role === "admin" || principal.sensitiveScopes.includes("restricted_detail"),
      sensitivities:
        principal.role === "admin" ? catalogSensitivities(catalog) : [...principal.sensitiveScopes],
    },
  };
}

/** Catalog as a viewer may see it: sources and columns of unauthorized sensitivity are removed. */
export function catalogForViewer(catalog: Catalog, viewer: ViewerContext): Catalog {
  const granted = new Set(viewer.capabilities.sensitivities);
  const allowed = (tags: string[] | undefined) => (tags ?? []).every((t) => granted.has(t));
  const sources = Object.values(catalog.sources)
    .filter((s) => {
      if (!allowed(s.sensitivity)) return false;
      const implicit = implicitScanColumns(s, { mode: "all_history" }, rlsFor(viewer, s));
      return implicit.every((c) => allowed(s.columns[c]?.sensitivity));
    })
    .map((s) => {
      const columns = Object.entries(s.columns).filter(([, c]) => allowed(c.sensitivity));
      return [s.id, { ...s, columns: Object.fromEntries(columns) }] as const;
    });
  return { sources: Object.fromEntries(sources) };
}

/**
 * Overlays current governance tightenings (sensitivity, PII, k-anonymity, anonymous slice
 * restrictions and source/column removal) onto a historical catalog so replaying an older
 * publication obeys today's policies and never resurrects revoked access.
 */
export function applyCurrentGovernance(historical: Catalog, current: Catalog): Catalog {
  const sources = Object.entries(historical.sources).flatMap(([id, s]) => {
    const cur = current.sources[id];
    if (!cur) return [];
    if (s.time_column !== cur.time_column) return [];
    if (Boolean(s.org_scope) !== Boolean(cur.org_scope)) return [];
    if (
      s.org_scope &&
      cur.org_scope &&
      (s.org_scope.org_column !== cur.org_scope.org_column ||
        s.org_scope.dept_path_column !== cur.org_scope.dept_path_column)
    )
      return [];
    const k = Math.max(s.k_anonymity ?? 0, cur.k_anonymity ?? 0);
    const columns = Object.entries(s.columns).flatMap(([colName, c]) => {
      const curCol = cur.columns[colName];
      if (!curCol) return [];
      const sens = [...new Set([...(c.sensitivity ?? []), ...(curCol.sensitivity ?? [])])];
      return [
        [
          colName,
          {
            ...c,
            ...(curCol.pii && { pii: true }),
            ...(sens.length && { sensitivity: sens }),
          },
        ] as const,
      ];
    });
    const colSet = new Set(columns.map(([name]) => name));
    const sens = [...new Set([...(s.sensitivity ?? []), ...(cur.sensitivity ?? [])])];
    const privacy = cur.privacy_tier === "strict_anonymous" ? "strict_anonymous" : s.privacy_tier;
    const orgScope = s.org_scope
      ? {
          org_column: s.org_scope.org_column,
          ...(s.org_scope.dept_id_column &&
            s.org_scope.dept_id_column === cur.org_scope?.dept_id_column && {
              dept_id_column: s.org_scope.dept_id_column,
            }),
          ...(s.org_scope.dept_path_column && { dept_path_column: s.org_scope.dept_path_column }),
          context_label: s.org_scope.context_label,
        }
      : undefined;
    const histPublic = new Set([
      ...orgColumns(s.org_scope),
      s.time_column,
      ...(s.safe_slice_dimensions ?? []),
    ]);
    const curPublic = new Set([
      ...orgColumns(cur.org_scope),
      cur.time_column,
      ...(cur.safe_slice_dimensions ?? []),
    ]);
    const orgScopeCols = new Set(orgColumns(orgScope));
    const curSlices = new Set(cur.safe_slice_dimensions ?? []);
    const safeSlices =
      privacy === "strict_anonymous"
        ? (s.safe_slice_dimensions ?? []).filter((d) => curSlices.has(d) && colSet.has(d))
        : [...histPublic].filter(
            (d) => curPublic.has(d) && colSet.has(d) && !orgScopeCols.has(d) && d !== s.time_column,
          );
    const { safe_slice_dimensions: _oldSlices, org_scope: _oldOrgScope, ...baseSource } = s;
    const governed = {
      ...baseSource,
      privacy_tier: privacy,
      ...(orgScope && { org_scope: orgScope }),
      ...(sens.length && { sensitivity: sens }),
      ...(k > 0 && { k_anonymity: k }),
      ...(safeSlices.length && { safe_slice_dimensions: safeSlices }),
      columns: Object.fromEntries(columns),
    };
    // Fail closed if pruning removed columns invalidated any key, default predicate or RLS column.
    try {
      defineCatalog({ sources: { [id]: governed } });
    } catch {
      return [];
    }
    return [[id, governed] as const];
  });
  return { sources: Object.fromEntries(sources) };
}

function nodeColumnRefs(n: GraphNode): string[] {
  switch (n.op) {
    case "filter":
      return exprColumns(n.predicate);
    case "select":
      return n.columns.map((c) => c.column);
    case "derive":
      return Object.values(n.columns).flatMap((d) => exprColumns(d.expr));
    case "dedupe":
      return [...n.partition_by, ...n.order_by.map((o) => o.column)];
    case "join":
      return [
        ...n.on.flatMap((p) => [p.left, p.right]),
        ...(n.horizon_guard ? [n.horizon_guard.anchor_col] : []),
        ...(n.org_attribution?.org_column ? [n.org_attribution.org_column] : []),
      ];
    case "attach_survival":
      return [
        n.entity_col,
        ...(n.extra_on ?? []).flatMap((p) => [p.left, p.right]),
        ...(n.horizon_guard ? [n.horizon_guard.anchor_col] : []),
      ];
    case "window":
      return [
        ...n.partition_by,
        ...n.order_by.map((o) => o.column),
        ...Object.values(n.functions).flatMap((f) => (f.column ? [f.column] : [])),
      ];
    case "aggregate":
    case "survey_summarize":
      return [
        ...n.group_by,
        ...(n.op === "survey_summarize" && n.where ? exprColumns(n.where) : []),
        ...(n.op === "survey_summarize" && n.answer_derive
          ? Object.values(n.answer_derive).flatMap((d) => exprColumns(d.expr))
          : []),
        ...Object.values(n.measures).flatMap((m) =>
          measureLeaves(m).flatMap((l) => [
            ...leafColumns(l),
            ...(l.where ? exprColumns(l.where) : []),
          ]),
        ),
      ];
    case "sort_limit":
      return n.order_by.map((o) => o.column);
    default:
      return [];
  }
}

/** True when every source and sensitive column a certified unit reads is visible to the viewer. */
export function unitVisibleToViewer(
  unit: AnalysisUnit,
  registry: UnitResolver,
  fullCatalog: Catalog,
  visibleCatalog: Catalog,
  viewer?: ViewerContext,
): boolean {
  let full: AnalysisUnit;
  try {
    full = unfold(unit, registry);
  } catch {
    return false;
  }
  const readSources = full.nodes.flatMap(
    (n) => (n.op === "attach_survival" ? n.source : rootSource(n)) ?? [],
  );
  if (readSources.some((id) => !Object.hasOwn(visibleCatalog.sources, id))) return false;
  const hiddenOf = (sourceId: string) => {
    const raw = fullCatalog.sources[sourceId];
    const vis = visibleCatalog.sources[sourceId];
    const set = new Set<string>();
    if (!raw || !vis) return set;
    for (const colName of Object.keys(raw.columns))
      if (!Object.hasOwn(vis.columns, colName)) set.add(colName);
    return set;
  };
  const nodeHidden = new Map<string, Set<string>>();
  for (const n of full.nodes) {
    const srcId = n.op === "attach_survival" ? n.source : rootSource(n);
    if (srcId && (n.op === "scan" || n.op === "survey_summarize" || n.op === "attach_survival")) {
      const raw = fullCatalog.sources[srcId];
      const srcHidden = hiddenOf(srcId);
      if (raw && viewer) {
        const implicit = implicitScanColumns(raw, n.time, rlsFor(viewer, raw));
        if (implicit.some((c) => srcHidden.has(c))) return false;
      }
      if (n.op === "scan") {
        nodeHidden.set(n.id, srcHidden);
      } else if (n.op === "survey_summarize") {
        if (nodeColumnRefs(n).some((c) => srcHidden.has(c))) return false;
        nodeHidden.set(n.id, new Set());
      } else {
        const left = nodeHidden.get(n.input) ?? new Set<string>();
        if (
          left.has(n.entity_col) ||
          (n.horizon_guard && left.has(n.horizon_guard.anchor_col)) ||
          (n.extra_on ?? []).some((p) => left.has(p.left) || srcHidden.has(p.right))
        )
          return false;
        const next = new Set(left);
        for (const c of srcHidden) next.add(`${n.right_prefix ?? ""}${c}`);
        nodeHidden.set(n.id, next);
      }
      continue;
    }
    if (n.op === "join") {
      const left = nodeHidden.get(n.left) ?? new Set<string>();
      const right = nodeHidden.get(n.right) ?? new Set<string>();
      if (
        n.on.some((p) => left.has(p.left) || right.has(p.right)) ||
        (n.horizon_guard && left.has(n.horizon_guard.anchor_col)) ||
        (n.org_attribution?.org_column &&
          (left.has(n.org_attribution.org_column) || right.has(n.org_attribution.org_column)))
      )
        return false;
      const next = new Set(left);
      if (n.join_type !== "semi" && n.join_type !== "anti")
        for (const c of right) next.add(`${n.right_prefix ?? ""}${c}`);
      nodeHidden.set(n.id, next);
      continue;
    }
    if (n.op === "union") {
      const merged = new Set(n.inputs.flatMap((id) => [...(nodeHidden.get(id) ?? [])]));
      if (n.mode === "distinct" && merged.size > 0) return false;
      nodeHidden.set(n.id, merged);
      continue;
    }
    const inp = nodeHidden.get(nodeInputs(n)[0] ?? "") ?? new Set<string>();
    if (nodeColumnRefs(n).some((c) => inp.has(c))) return false;
    if (n.op === "select" || n.op === "aggregate") nodeHidden.set(n.id, new Set());
    else if (n.op === "transform_plugin") {
      if (inp.size > 0) return false;
      nodeHidden.set(n.id, new Set());
    } else nodeHidden.set(n.id, new Set(inp));
  }
  return true;
}

/** True when `governed` raised `k_anonymity` above the threshold effective when a run executed. */
export function kRaisedSinceExecution(
  unit: AnalysisUnit,
  registry: UnitResolver,
  executedK: Readonly<Record<string, number>>,
  governed: Catalog,
): boolean {
  let full: AnalysisUnit;
  try {
    full = unfold(unit, registry);
  } catch {
    return true;
  }
  const readSources = full.nodes.flatMap(
    (n) => (n.op === "attach_survival" ? n.source : rootSource(n)) ?? [],
  );
  return readSources.some((id) => (governed.sources[id]?.k_anonymity ?? 0) > (executedK[id] ?? 0));
}

/** Exact catalog `(source -> columns)` dependencies consumed when executing a checked graph. */
export function executedSourceColumns(checked: CheckedGraph): Record<string, string[]> {
  const read = new Map<string, Set<string>>();
  const mark = (sourceId: string, col: string) => {
    const set = read.get(sourceId) ?? new Set<string>();
    set.add(col);
    read.set(sourceId, set);
  };
  const markOrigins = (origins: Iterable<string> | undefined) => {
    if (!origins) return;
    for (const key of origins) {
      const sep = key.indexOf(":");
      if (sep > 0) mark(key.slice(0, sep), key.slice(sep + 1));
    }
  };
  const nodeOrigins = new Map<string, Map<string, Set<string>>>();
  const unionSets = (...sets: (Set<string> | undefined)[]) =>
    new Set(sets.flatMap((s) => (s ? [...s] : [])));
  for (const c of checked.nodes) {
    if (c.alias_of) {
      nodeOrigins.set(c.node.id, nodeOrigins.get(c.alias_of) ?? new Map());
      continue;
    }
    const n = c.node;
    const inputs = nodeInputs(n).map((id) => nodeOrigins.get(id) ?? new Map<string, Set<string>>());
    const out = new Map<string, Set<string>>();
    if (c.scan) {
      const s = c.scan.source;
      if (!read.has(s.id)) read.set(s.id, new Set());
      const time =
        n.op === "scan" || n.op === "survey_summarize" || n.op === "attach_survival"
          ? n.time
          : ({ mode: "all_history" } as const);
      for (const col of implicitScanColumns(s, time, c.scan.rls)) mark(s.id, col);
      if (n.op === "scan") {
        for (const col of Object.keys(c.type.columns)) out.set(col, new Set([`${s.id}:${col}`]));
      } else if (n.op === "survey_summarize") {
        for (const col of nodeColumnRefs(n)) if (s.columns[col]) mark(s.id, col);
        for (const col of Object.keys(c.type.columns))
          out.set(col, s.columns[col] ? new Set([`${s.id}:${col}`]) : new Set());
      } else if (n.op === "attach_survival") {
        const left = inputs[0]!;
        for (const [k, v] of left) out.set(k, new Set(v));
        for (const { from, to } of c.join?.right_columns ?? [])
          out.set(to, new Set([`${s.id}:${from}`]));
        markOrigins(left.get(n.entity_col));
        for (const p of n.extra_on ?? []) {
          markOrigins(left.get(p.left));
          mark(s.id, p.right);
        }
        if (n.horizon_guard) {
          const anchor = left.get(n.horizon_guard.anchor_col);
          markOrigins(anchor);
          if (c.join?.horizon?.flag) out.set(c.join.horizon.flag, unionSets(anchor));
        }
      }
    } else if (n.op === "join") {
      const [left, right] = [inputs[0]!, inputs[1]!];
      for (const [k, v] of left) out.set(k, new Set(v));
      for (const { from, to } of c.join?.right_columns ?? [])
        out.set(to, new Set(right.get(from) ?? []));
      for (const p of n.on) {
        markOrigins(left.get(p.left));
        markOrigins(right.get(p.right));
      }
      if (n.horizon_guard) {
        const anchor = left.get(n.horizon_guard.anchor_col);
        markOrigins(anchor);
        if (c.join?.horizon?.flag) out.set(c.join.horizon.flag, unionSets(anchor));
      }
    } else if (n.op === "select") {
      const inp = inputs[0]!;
      for (const item of n.columns) {
        const origins = inp.get(item.column);
        markOrigins(origins);
        out.set(item.as ?? item.column, new Set(origins ?? []));
      }
    } else if (n.op === "derive") {
      const inp = inputs[0]!;
      for (const [k, v] of inp) out.set(k, new Set(v));
      for (const [name, def] of Object.entries(n.columns)) {
        const refs = exprColumns(def.expr);
        const origins = unionSets(...refs.map((r) => inp.get(r)));
        markOrigins(origins);
        out.set(name, origins);
      }
    } else if (n.op === "window") {
      const inp = inputs[0]!;
      for (const [k, v] of inp) out.set(k, new Set(v));
      const axisOrigins = unionSets(
        ...[...n.partition_by, ...n.order_by.map((o) => o.column)].map((r) => inp.get(r)),
      );
      markOrigins(axisOrigins);
      for (const [name, w] of Object.entries(n.functions)) {
        const origins = unionSets(axisOrigins, w.column ? inp.get(w.column) : undefined);
        markOrigins(origins);
        out.set(name, origins);
      }
    } else if (n.op === "aggregate") {
      const inp = inputs[0]!;
      for (const g of n.group_by) {
        const origins = inp.get(g);
        markOrigins(origins);
        out.set(g, new Set(origins ?? []));
      }
      for (const [name, m] of Object.entries(n.measures)) {
        const refs = measureLeaves(m).flatMap((l) => [
          ...leafColumns(l),
          ...(l.where ? exprColumns(l.where) : []),
        ]);
        const origins = unionSets(...refs.map((r) => inp.get(r)));
        markOrigins(origins);
        out.set(name, origins);
      }
    } else if (n.op === "union") {
      for (const col of Object.keys(c.type.columns)) {
        const origins = unionSets(...inputs.map((m) => m.get(col)));
        if (n.mode === "distinct") markOrigins(origins);
        out.set(col, origins);
      }
    } else if (n.op === "transform_plugin") {
      const all = unionSets(...inputs[0]!.values());
      markOrigins(all);
      for (const col of Object.keys(c.type.columns)) out.set(col, new Set(all));
    } else {
      const inp = inputs[0]!;
      for (const [k, v] of inp) out.set(k, new Set(v));
      for (const ref of nodeColumnRefs(n)) markOrigins(inp.get(ref));
    }
    nodeOrigins.set(n.id, out);
  }
  const outOrigins = nodeOrigins.get(checked.output.node.id);
  if (outOrigins) for (const origins of outOrigins.values()) markOrigins(origins);
  return Object.fromEntries(
    [...read.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([id, cols]) => [id, [...cols].sort()]),
  );
}

/** Per-aggregate HAVING `min_support.k` enforced on a checked graph (0 when no HAVING filter). */
export function enforcedMinSupport(checked: CheckedGraph): Record<string, number> {
  return Object.fromEntries(
    checked.nodes
      .filter((c) => !c.alias_of && c.node.op === "aggregate")
      .map((c) => [c.node.id, c.suppression?.min_support?.k ?? 0]),
  );
}

/** True when any source or column consumed during a historical run is now unauthorized or missing. */
export function executionDepsUnauthorized(
  sourceColumns: Readonly<Record<string, readonly string[]>>,
  catalog: Catalog,
  viewer: ViewerContext,
): boolean {
  const granted = new Set(viewer.capabilities.sensitivities);
  const allowed = (tags: string[] | undefined) => (tags ?? []).every((t) => granted.has(t));
  for (const [sourceId, cols] of Object.entries(sourceColumns)) {
    const src = catalog.sources[sourceId];
    if (!src || !allowed(src.sensitivity)) return true;
    for (const col of cols) {
      const spec = src.columns[col];
      if (!spec) return true;
      if (spec.pii && !viewer.capabilities.pii_drilldown) return true;
      if (!allowed(spec.sensitivity)) return true;
    }
  }
  return false;
}

const covers = (paths: string[], path: string) => paths.some((p) => path.startsWith(p));

/** `current` can see everything `recorded` could: org scope, sensitivities and real-name drilldown. */
export function viewerSubsumes(current: ViewerContext, recorded: ViewerContext): boolean {
  const caps = current.capabilities;
  if (!recorded.capabilities.sensitivities.every((t) => caps.sensitivities.includes(t)))
    return false;
  if (recorded.capabilities.pii_drilldown && !caps.pii_drilldown) return false;
  if (current.authorized_orgs.includes("*")) return true;
  if (recorded.authorized_orgs.includes("*")) return false;
  const paths = current.authorized_dept_paths ?? [];
  return (
    recorded.authorized_orgs.every((o) => current.authorized_orgs.includes(o)) &&
    (recorded.authorized_dept_paths ?? []).every((p) => covers(paths, p))
  );
}
