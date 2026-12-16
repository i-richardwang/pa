# PA Kernel v3.5 — Closed-World Axiom Kernel (Hoare-Minimal TCB)

> **Baseline**: `feat/pa-kernel` HEAD `84f66fb3` (note: current working tree holds v3.4 + draft patches that should be cleanly superseded by this spec — no `git reset` needed, overwrite the affected files cleanly).
> **Standard (Tony Hoare)**: *So simple that there are obviously no deficiencies* — not *so complex that there are no obvious deficiencies*.
> **Hard Acceptance Goals**:
> 1. **Zero fail-open defaults**: absence of proof ALWAYS means forbidden (`UNSUMMABLE_STOCK`, `org_tainted`, `403 FORBIDDEN`).
> 2. **Single admissibility source of truth**: discovery, execution, historical replay, cached cards, and drilldown ALL consume `typeCheck` — zero shadow policy evaluators and zero duplicate auth logic.
> 3. **Net code reduction & crisp TCB readability**: decompose the 1,720-line `type_checker.ts` monolith into axiom-aligned ~250–380 line modules, shrink `grain.ts` (< 200 lines), `policy.ts` (< 230 lines), `expr_check.ts` (< 300 lines), and delete all `ProofClosure` / `origins` / `policyAllowsViewer` / `policySubsumes` / `projectPolicy` shadow machinery.
> 4. **Zero regressions & zero SQL migration changes**: never modify `0007_kernel_v3.sql` or `0008_kernel_v33.sql`; keep `Catalog`, `HybridUnit`, `AnalysisUnit`, `CrystalBoxPayloadSchema`, `Narrator`, `Diff`, and `bun run check` 100% green.

---

## Axiom 1 · Fail-Closed Monotonic Stock Lattice (`packages/kernel/src/grain.ts`, target ≤ 200 lines)

### Problem Eliminated
Eliminates 7 consecutive rounds of stock-additivity bypasses (self-joins conflating period & unit equivalence, cross-scan period-only joins deduping right stocks with left unit keys, `coalesce(month) + MAX -> SUM`, `UNION + MAX -> SUM`, unpartitioned `lag(fte)`) by replacing cross-table equivalence heuristics with a 4-state fail-closed lattice.

### Types (`packages/kernel/src/types.ts`)
```ts
export interface GrainRole {
  /** Originating grain namespace (`<node_id>:<source_id>`, refreshed on inner joins unless period-equated). */
  id: string;
  kind: "unit" | "period";
}

export type StockProof =
  | { kind: "single" }
  | { kind: "per_period"; period: string; unit?: string }
  | { kind: "unsummable" };

export const SINGLE_STOCK: StockProof = { kind: "single" };
export const UNSUMMABLE_STOCK: StockProof = { kind: "unsummable" };
```
Every `ColumnType` carries mandatory `nullable: boolean`, optional `grain_role?: GrainRole`, and optional `stock?: StockProof`. Remove `origins` from `ColumnType` (no longer needed under Axiom 3).

### Laws (Total, Fail-Closed)
1. **Source (`source_read.ts`)**:
   - `nullable = false` for structural grain keys (`time_column`, `entity_key`, `anonymous_key`, `orgColumns(org_scope)`), `true` for all others.
   - `scan = `${nodeId}:${source.id}``; `time_column` gets `{ kind: "period", id: scan }`; unit keys (`entity_key` for `ROLES_WITH_ENTITY`, `orgColumns(org_scope)` for `org_aggregate`) get `{ kind: "unit", id: scan }`.
   - For `col.quantity === "stock"`:
     - Only `source.role === "entity_state" || source.role === "org_aggregate"` carry a unit-grain stock proof.
     - `!hasUnitGrain` → `UNSUMMABLE_STOCK`.
     - `spans` → `{ kind: "per_period", period: scan, unit: scan }`.
     - `!spans` → `SINGLE_STOCK`.
2. **Collapse (`dedupedStock`)**:
   - Only a `per_period` stock with a defined `unit` promotes to `SINGLE_STOCK`, and ONLY when `partition` is non-empty, contains NO non-null period of `stock.period`, and EVERY column in `partition` is a non-null `grain_role = { kind: "unit", id: stock.unit }`.
   - `SINGLE_STOCK` and `UNSUMMABLE_STOCK` are invariant.
3. **Join (`joinGrain`) — NO cross-table `unitEquiv` synthesis & Lossless Key Domains Only**:
   - `exactPair(p)`: a join key pair is trusted as injective ONLY when `L.columns[p.left].scalar === R.columns[p.right].scalar && scalar !== "number"` (SQL numeric joins may coerce `FLOAT`/`INTEGER` or `DOUBLE`/`BIGINT` lossily, and `date`/`timestamp` mixes coerce domains).
   - `rightUnique = covered(R.unique_keys, "right")` and `leftUnique = covered(L.unique_keys, "left")` require every key column to match via `exactPair`.
   - **Left side**: if `!rightUnique`, every left `stock` becomes `UNSUMMABLE_STOCK`; if `rightUnique`, left columns keep their exact `grain_role` and `stock`.
   - **Period equivalence (`periodEquiv`)**: for each `{ left, right }` in `on`, if `L.columns[left]` and `R.columns[right]` are BOTH `!nullable && grain_role?.kind === "period" && l.scalar === r.scalar`, record `periodEquiv.set(r.grain_role.id, l.grain_role.id)` and `equatedPeriod.set(right, l.grain_role.id)`.
   - **Right side columns (`{ from, to }`)**:
     - If `!inner` (`LEFT JOIN`): `col.nullable = true`; `delete col.grain_role`; clear `identity.subject`.
     - If `inner`: clear `identity.subject` unless `matchedSubject`; for `grain_role`:
       - `period` → `{ kind: "period", id: equatedPeriod.get(from) ?? `${role.id}@r:${joinId}` }`
       - `unit` → **ALWAYS** `{ kind: "unit", id: `${role.id}@r:${joinId}` }` (NEVER cross-equate right unit to left unit!).
   - **Right side stocks (`col.quantity === "stock"`)**:
     - If `!leftUnique` → `UNSUMMABLE_STOCK`.
     - Else if `raw.kind !== "per_period"` → `raw` (`SINGLE_STOCK` or `UNSUMMABLE_STOCK`).
     - Else (`raw.kind === "per_period"`):
       - On `inner`: `newPeriod = periodEquiv.get(raw.period) ?? `${raw.period}@r:${joinId}``, `newUnit = raw.unit ? `${raw.unit}@r:${joinId}` : undefined`. Keep iff `hasNonNullPeriod(Object.keys(columns), newPeriod, columns)`, else `UNSUMMABLE_STOCK`.
       - On `!inner` (`LEFT JOIN`): `newPeriod = periodEquiv.get(raw.period)` (ONLY if equated to a non-null left period), `newUnit = undefined` (cannot dedupe outer-joined right stock!). Keep `{ kind: "per_period", period: newPeriod }` iff `newPeriod && hasNonNullPeriod(Object.keys(columns), newPeriod, columns)`, else `UNSUMMABLE_STOCK`.
4. **Monotone Degradation on `union`, `window`, `derive`, `select`, `aggregate`**:
   - **`select`**: `survivingStock` — `per_period` survives iff its non-null `period` column survives; else `UNSUMMABLE_STOCK`.
   - **`union`**: ANY `stock` column across `union` → `UNSUMMABLE_STOCK`.
   - **`derive`**: plain column copy `y = x` preserves `grain_role` and `stock`. Non-copy expressions NEVER inherit `grain_role`; arithmetic / `coalesce` / `CASE` on stocks combine via `mergeStocks` (fail-closed to `UNSUMMABLE_STOCK` if any stock operand is missing/unsummable or operands disagree on `(period, unit)`).
   - **`window`**: **Delete `replicatedStock` completely!**
     - If `w.fn === "sum" || w.fn === "avg"` over a `stock`: reject `ADDITIVITY_VIOLATION` if `stock.kind === "unsummable"` OR (`stock.kind === "per_period"` && `!hasNonNullPeriod(node.partition_by, stock.period, input.columns)`).
     - **Every** window function output over a `stock` (`lag`, `lead`, `first_value`, `last_value`, `sum`, `avg`, `min`, `max`) returns `{ quantity: "stock", stock: UNSUMMABLE_STOCK }`.
   - **`aggregate`**:
     - `SUM(stock)` gate: allowed iff `stock.kind === "single"` OR (`stock.kind === "per_period"` && `hasNonNullPeriod(groupBy, stock.period, input.columns)`). `UNSUMMABLE_STOCK` is ALWAYS rejected!
     - `measureStock(source, groupBy, rel)`:
       - Summarizing an existing `stock` (`source?.quantity === "stock"`):
         - `SINGLE_STOCK` → `SINGLE_STOCK`
         - `per_period`: `hasNonNullPeriod(groupBy, own.period)` → `own`; `own.unit && isNonNullUnitPartition(groupBy, own.unit)` → `SINGLE_STOCK`; else `UNSUMMABLE_STOCK`!
         - `UNSUMMABLE_STOCK` → `UNSUMMABLE_STOCK`.
       - Explicitly tagging a non-stock measure as `quantity: "stock"` (e.g. `count_distinct(employee_id)` tagged `stock`):
         - Always returns `UNSUMMABLE_STOCK` (fail-closed: a distinct-count or non-stock expression carries no disjoint-partition proof for downstream `SUM`, while `AVG`/`MIN`/`MAX` remain allowed).

---

## Axiom 2 · Relation-Level PC-Taint Non-Interference + Single Drilldown Projection

### Problem Eliminated
Eliminates implicit-flow bypasses of dept-cropped `org_name` (`UNION DISTINCT`, `UNION ALL + entity aggregate`, `attach_survival` `extra_on` / `horizon_guard`, `window` over `org_name`) AND drilldown returning `unreadable` columns (`drilldown.ts` independent `authorized()`).

### Non-Interference Law
1. **State**:
   - Column-level `ScopeTag = "cropped_org" | "unreadable"` (unchanged).
   - Relation-level PC-taint on `EntityRelation`: **`org_tainted?: boolean`** (replaces `cropped_by_org`).
2. **Base (`source_read.ts`)**:
   - When `rls.kind === "scoped" && rls.dept_paths.length > 0 && source.org_scope?.dept_path_column`, `columns[org_column].scope_tag = "cropped_org"`.
   - If `source.default_predicate` references that `croppedOrg` column, set `org_tainted = true` at the scan node itself!
3. **Single Observation Hook (`expr_check.ts`)**:
   - `ExprUse` carries `cropped_org: boolean` (initialized `false`).
   - Inside `lookup(ctx, fail, rel, name, ...)`:
     - If `col.scope_tag === "unreadable"` → immediately fail `ORG_ATTRIBUTION_AMBIGUOUS`.
     - If `col.scope_tag === "cropped_org"` → set `use.cropped_org = true` (when `use` is passed, or check directly).
4. **Universal Monotone Propagation (2-sentence Non-Interference Proof)**:
   - **Pure passthroughs** (cannot branch on, deduplicate by, sort by, or copy `cropped_org` into another column):
     - `select` (pure copy/rename): `org_tainted = input.org_tainted` (preserves `col.scope_tag`).
     - `union(mode: "all")`: `org_tainted = inputs.some(r => r.org_tainted)` (column gets lattice max `unreadable > cropped_org > undefined`).
   - **Every non-passthrough entity operator** (`filter`, `derive`, `window`, `dedupe`, `sort_limit`, `aggregate(staysEntity)`, `attach_survival`, `join`):
     - `org_tainted = inputs.some(r => r.org_tainted) || use.cropped_org`!
   - **`union(mode: "distinct")`**:
     - Fail `ORG_ATTRIBUTION_AMBIGUOUS` if any output column has `scope_tag === "unreadable"`.
     - `org_tainted = inputs.some(r => r.org_tainted) || names.some(n => columns[n]!.scope_tag !== undefined)`!
   - **Membrane Gate (`checkJoin`)**:
     - On Entity `left` / `semi` / `anti` join: if `R.org_tainted || node.on.some(p => R.columns[p.right]?.scope_tag)` → fail `ORG_ATTRIBUTION_AMBIGUOUS`.
     - On Entity `left` join: every right column with `scope_tag` upgrades to `scope_tag = "unreadable"`.
5. **Single Drilldown Projection (`DrillLineage.readable_columns`)**:
   - Add `readable_columns: string[]` to `DrillLineage` (computed directly in `checkAggregate` by `typeCheck` via ONE canonical predicate: `!name.startsWith("__") && col.scope_tag !== "unreadable" && col.identity?.class !== "join_only_pseudonym" && col.sensitivity.every(t => granted.has(t))`).
   - `server/src/kernel/drilldown.ts` deletes its own `authorized()` predicate and consumes `new Set(lineage.readable_columns)` directly!

---

## Axiom 3 · Single Admissibility Boundary (`typeCheck` + `SuppressionContract`) + Clean Historical Policy Meet

### Problem Eliminated
Eliminates shadow-policy drift across discovery, first execution, cached cards, and historical replays (`P0-5`, `P0-6`, `P1`, `P2`), and removes ~300 lines of redundant `ProofClosure` / `origins` / `policyAllowsViewer` / `policySubsumes` / `projectPolicy` machinery.

### Architecture
1. **Delete Redundant Shadow Machinery**:
   - Delete `ProofClosure`, `ClosureTrace`, `originsOf`, `ColumnType.origins`, `CheckedGraph.closure`.
   - Delete `projectPolicy`, `policyAllowsViewer`, `policySubsumes` from `packages/kernel/src/policy.ts`.
   - Keep `packages/kernel/src/policy.ts` strictly for its ONE real algebraic purpose: **Historical-to-Current Catalog Policy Meet** (`ColumnPolicy` with normalized `personal_identity`, `SourcePolicy` including `org_grain_dept_id` for `org_aggregate` physical grain preservation and `strict_answer_keys`, `sourcePolicy`, `extractPolicy`, `policyMeet`, `applyPolicy`). Policy tightening never removes an `org_aggregate` physical grain column or manufactures a coarser unique key.
2. **Implicit PII Gate inside `typeCheck` (Terminates P0-6 at First Execution)**:
   - `readSource()` computes `piiImplicit = implicitCols.filter(c => source.columns[c]?.pii && !allowPii)`.
   - `checkScan`, `checkSurveySummarize`, and `checkAttachSurvival` ALL fail `PII_UNAUTHORIZED` when `piiImplicit.length > 0`!
   - `catalogForViewer` in `viewer_adapter.ts` likewise checks `(!s.columns[c]?.pii || viewer.capabilities.pii_drilldown)` on `implicitScanColumns`.
3. **Explicit `default_predicate` Contract (Resolves P1 Cleanly)**:
   - `default_predicate` is **frozen vintage business inclusion logic** (e.g. `employee_type = 'regular'`), NOT a live governance/access-control filter (governance uses `org_scope`, `sensitivity`, `pii`, `privacy_tier`, `k_anonymity`, `identity`, `safe_slice_dimensions`).
   - Cross-version pinned replay (`applyCurrentGovernance(historical, current)`) preserves `historical`'s frozen `default_predicate` while overlaying `current`'s live column/source security (`pii`, `sensitivity`, `identity`, `k_anonymity`, `privacy_tier`, `public_group_keys`, `strict_slice_keys`, `strict_answer_keys`) onto every surviving column — including columns referenced by `historical.default_predicate`!
   - In-place catalog mutation updates the active vintage directly, so `typeCheck` immediately checks the mutated `default_predicate`.
4. **Compact `SuppressionContract` Computed Directly by `typeCheck`**:
   ```ts
   export interface SuppressionGate {
     node_id: string;
     k: number;
     having_min_support: boolean;
     masked_columns: string[];
   }

   export interface SuppressionContract {
     /** Effective `k_anonymity` of every catalog source read by the checked graph. */
     source_k: Record<string, number>;
     /** Per-node cohort / censor suppression gates enforced by the checked graph. */
     gates: SuppressionGate[];
   }
   ```
   - `CheckedGraph` carries `suppression: SuppressionContract` (computed once over `checked.nodes`, covering every `scan`, `survey_summarize`, `attach_survival`, `aggregate` node — including `having_min_support: !!n.suppression?.min_support` and sorted `masked_columns`!).
   - Pure helper `suppressionSubsumes(current: SuppressionContract, recorded: SuppressionContract): boolean` (exported from `@pa/kernel`, ~15 lines):
     - For every `[src, curK]` in `current.source_k`: fail if `curK > 0 && (recorded.source_k[src] === undefined || curK > recorded.source_k[src])`.
     - For every `cur` gate in `current.gates`: find matching `rec` by `node_id`; fail if missing, `cur.k > rec.k`, `cur.having_min_support && !rec.having_min_support`, or any `c` in `cur.masked_columns` is absent from `rec.masked_columns`.
5. **ONE Admissibility Path Across All 4 Server Surfaces**:
   - **Discovery (`unitVisibleToViewer` in `viewer_adapter.ts`)**: literally `return typeCheck({ ..., plugin_ids: pluginIds, require_aggregated: true }).ok`! (Terminates P2 & P0-6; `executor.ts` likewise passes `plugin_ids: Object.keys(plugins)` into `typeCheck`.)
   - **First Execution (`analyze` in `service.ts`)**: `executeUnit({ ..., require_aggregated: true })`, persists `RunGovernanceSnapshot = { logic_digest, suppression: result.checked.suppression }`.
   - **Historical Replay (`manageArtifacts(run)` in `service.ts`)**: applies `applyCurrentGovernance(historical, current)` and executes via `executeUnit({ ..., require_aggregated: true })`.
   - **Cached Card (`getCrystalPayload` in `service.ts`)**:
     1. Resolve `governedCatalog` (`pkg === ctx.pkg ? pkg.catalog : applyCurrentGovernance(pkg.catalog, ctx.pkg.catalog)`).
     2. Fail closed (`403 FORBIDDEN`) if `!run.viewer || !run.governance?.suppression || !viewerSubsumes(viewer, run.viewer)`.
     3. Re-run `typeCheck({ unit: run.unit, catalog: governedCatalog, registry, viewer: analysisViewer, clock: run.clock, manifest: pkg.manifest, params: run.params, require_aggregated: true })`; fail closed (`403 FORBIDDEN`) if `!check.ok`, `logicDigest(run.unit, registry, pkg.catalog) !== run.governance.logic_digest` (catches in-place vintage mutations while preserving immutable cross-version relaxations), or `!suppressionSubsumes(check.checked.suppression, run.governance.suppression)`.
     4. Return `run.payload`!

---

## TCB Modular Decomposition (`packages/kernel/src/`)

Decompose the 1,720-line `type_checker.ts` monolith into clean, axiom-aligned internal modules (public `@pa/kernel` exports stay clean and browser-safe):

| Module | Responsibility | Target Size |
|---|---|---:|
| `types.ts` | Core IR/checked types, `StockProof`, `ScopeTag`, `SuppressionContract`, `DrillLineage.readable_columns` | ~280 lines |
| `grain.ts` | Axiom 1: 4-state Fail-Closed `StockProof` lattice (`inferQuantity`, `exprNullable`, `dedupedStock`, `joinGrain`, `measureStock`) | ~245 lines |
| `policy.ts` | Historical Catalog `GovernancePolicy` meet-semilattice (`sourcePolicy`, `extractPolicy`, `policyMeet`, `applyPolicy`) | ~230 lines |
| `source_read.ts` | Scan-boundary governance (`readSource`, `implicitScanColumns`, `piiImplicit`, `default_predicate` cropped-org taint) | ~195 lines |
| `expr_check.ts` | Axiom 2 expression gate (`lookup()` blocking `unreadable` + raising `use.cropped_org`, `checkExpr`, `checkScalar`) | ~420 lines |
| `check_rows.ts` | Unary row operators (`checkFilter`, `checkSelect`, `checkDerive`, `checkDedupe`, `checkWindow`, `checkSortLimit`, `checkPlugin`) | ~345 lines |
| `check_relations.ts` | Axiom 2 membrane (`checkJoin`, `checkAttachSurvival`, `checkUnion`, `org_tainted` non-interference) | ~510 lines |
| `check_aggregate.ts` | Aggregation & suppression (`checkSurveySummarize`, `checkMeasure`, `checkAggregate`, `suppressionContract`, `suppressionSubsumes`) | ~515 lines |
| `type_checker.ts` | Entry point (`checkScan`, `checkOutput`, `typeCheck`, re-exported check plan types) | ~375 lines |

---

## Required Regression Coverage & Acceptance Gate

1. **In `packages/kernel/tests/invariants.test.ts`**:
   - **Axiom 1**: Codex P0-1a (self-join `quarter INNER JOIN dedupe(emp)` summing `fte` by `r_snapshot_month`), P0-1b (cross-scan join on `snapshot_month` deduping by left `employee_id` to sum `r_fte`), P0-2 (`coalesce(month) + MAX -> SUM`, `UNION ALL + MAX -> SUM`, unpartitioned & partitioned `lag(fte) -> SUM`), plus positive controls (`selfJoinRightPeriod`, `selfJoinEquatedPeriod`, `dedupeAfterOuter`, `chainedDedupe`, `planDedupeAfterOuter`).
   - **Axiom 2**: Codex P0-3 (`UNION DISTINCT` + `count=1`, `UNION ALL + entity aggregate(emp, org_name)` + `count=2`, `attach_survival` `extra_on` / `horizon_guard`, `window` over `org_name` into `LEFT/SEMI/ANTI JOIN`), plus `default_predicate` referencing cropped `org_name`, plus positive controls (same-dept retention, `attach_survival` company retention).
   - **Axiom 3**: Policy lattice 7×7 algebraic matrix (adding `reclassified` variant with personal `reference_key` + survey `score` promoted to `safe_slice_dimensions` — testing idempotence, commutativity, associativity, round-trip), `suppressionSubsumes` tests, and `piiImplicit` rejection on first execution.
2. **In `server/tests/kernel_runtime.test.ts`**:
   - **P0-4**: `inspectRecords` strips `r_org_name` (`unreadable`) after entity left join under dept-scoped `detailD11`.
   - **P0-5**: Personal `reference_key` reclassification and survey `score` → `safe_slice_dimensions` rejected across fresh query, cached card (`403`), and historical pinned replay (`in-place` and `cross-version`).
   - **P0-6**: `default_predicate` referencing `employee_name` (PII) rejected with `PII_UNAUTHORIZED` on first `analyze` execution (never executes, never leaks into narrative or SQLite `payload_json`), hidden in `discoverWorkspace`, and rejected on cached card & replay.
   - **P1**: Explicit test verifying frozen `default_predicate` vs live column security overlay across versions (`employee_type` reclassified as PII/restricted blocks pinned replay & cached card; `V2` changing its own `default_predicate` to `perf_rating = 'A'` blocks `V2` while preserving `V1` pinned reproducibility).
   - **P2**: Row-outputting certified unit is NOT listed by `discoverWorkspace` (`unitVisibleToViewer` enforces `require_aggregated: true`).
3. **Hard Verification**:
   - `bunx biome format --write packages/kernel server/src server/tests && bun run check` exits `0` with 0 Biome warnings, 0 TS errors, all Bun / Python / Node 24 tests passing, and open-source boundary clean.
   - Do **NOT** commit or push — leave cleanly verified in the working tree for final review.
