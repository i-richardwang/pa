# PA Next Kernel v3.2 — Two-Layer One-Way Membrane Architecture Specification

## 1. Design Thesis (Make Illegal States Unrepresentable)

Previous iterations allowed 5 fundamentally incompatible data forms (entity rows, unanchored global survival streams, raw strict-anonymous survey responses, unaggregated `k > 0` business tables, and already-aggregated cohorts) to mix freely in one flat 12-operator soup, causing `type_checker.ts` to balloon to 2,334 lines and 23 interacting state flags.

This specification replaces flat-soup taint chasing with a **Two-Layer One-Way Membrane Algebra** and **two encapsulated domain boundaries**, slashing TCB complexity by ~50% while making entire vulnerability classes syntactically impossible:

```text
Layer 1: EntityRelation (RLS-scoped, pseudonymized, NEVER directly output, NEVER touches anonymous surveys)
   ├── scan (entity_state | entity_event | process_event ONLY)
   ├── attach_survival (encapsulated entity_survival LEFT JOIN — hard-wires entity_key equality)
   ├── filter | select | derive | dedupe | window | sort_limit | transform_plugin (Entity -> Entity)
   ├── join (Entity ⋈ Entity ONLY; k > 0 requires 1:1 entity-key equality)
   ├── union (Entity ∪ Entity ONLY)
   └── aggregate (by row-identifying key -> stays Entity; forbidden when k_guard is active)
                │
                ▼   ═══ ONE-WAY SUMMARIZE MEMBRANE ═══
                │   (aggregate onto non-identifying cohort keys:
                │    terminates PII/pseudonyms/k_guard, materializes <k cells to NULL,
                │    mints DrillLineage)
                ▼
Layer 2: CohortRelation (public/governed result algebra — ZERO PII, ZERO pseudonyms, ZERO unmasked <k values)
   ├── aggregate across membrane (Entity -> Cohort)
   ├── scan (org_aggregate ONLY)
   ├── survey_summarize (encapsulated strict_anonymous safe-slice cube -> Cohort, <k materialized at exit)
   ├── call (certified units -> Cohort)
   ├── filter | select | derive | dedupe | window | sort_limit | aggregate (2nd-stage) | transform_plugin (Cohort -> Cohort)
   ├── join (Cohort ⋈ Cohort ONLY)
   └── union (Cohort ∪ Cohort ONLY, preserving SQL 3-valued OR on suppression flags)
```

---

## 2. Stratified Type System (`packages/kernel/src/types.ts` & `type_checker.ts`)

### 2.1 Minimal `ColumnType`

Remove `safe_slice`, `time_column`, `anonymous_answer`, and redundant `k_protected` from `ColumnType` (a column is k-protected iff `suppression_flags?.length > 0`).

```ts
export interface ColumnType {
  scalar: ScalarType;
  title: string;
  quantity?: QuantityKind;
  identity?: { entity: string; class: IdentityClass; person: boolean };
  sensitivity: string[];
  role: "dimension" | "measure";
  /** Cohort columns only: internal `__k_sup_*` boolean columns masking this column. */
  suppression_flags?: string[];
  /** Entity columns under k_guard only: tracks CASE WHEN / plugin conditional derivation. */
  conditional_derived?: boolean;
  /** Entity columns under k_guard only: underlying nullable columns hidden by coalesce. */
  non_null_deps?: string[];
}
```

### 2.2 Discriminated Union `RelationType = EntityRelation | CohortRelation`

Delete `grain`, `has_support` (derive from `layer === "cohort" && suppression_flags.length > 0` where needed, or omit), `support_obligations`, `support_key`, `survival_unanchored`, `survival_entity`, `org_scoped`, `strict_anonymous`, `drillable_entity_base` (renamed cleanly to `drillable_base` on `EntityRelation` only).

```ts
export interface KGuard {
  /** Distinct-count entity key column present in this EntityRelation. */
  key: string;
  k: number;
}

export interface DrillLineage {
  pre_node_id: string;
  agg_node_id: string;
  output_to_group: Record<string, string>;
  pre_clocked: boolean;
  /** Entity-side k-anonymity guard carried to drilldown's live DuckDB support gate. */
  k_guard?: KGuard;
}

interface RelationBase {
  columns: Record<string, ColumnType>;
  clocked: boolean;
  org_context: string | null;
  org_columns: string[];
  sensitivity: string[];
  period_column?: string;
  multi_period: boolean;
  sources: string[];
}

export interface EntityRelation extends RelationBase {
  layer: "entity";
  row_entities: string[];
  /** Primary row-identifying key of this entity stream (e.g. `employee_id`, NOT foreign key `manager_id`). */
  primary_key?: string;
  k_guard?: KGuard;
  withheld_pii: string[];
  drillable_base: boolean;
}

export interface CohortRelation extends RelationBase {
  layer: "cohort";
  suppression_flags: string[];
  row_suppression_flags: string[];
  k_anonymity: number;
  /** True if any upstream source is strict_anonymous (for narration & anonymous-isolation messaging). */
  from_anonymous: boolean;
  drill_source?: DrillLineage;
}

export type RelationType = EntityRelation | CohortRelation;
```

---

## 3. Two Encapsulated Domain Operators (`ir.ts`, `hybrid.ts`, `compiler.ts`)

### 3.1 `survey_summarize` (`op: "survey_summarize"`)

Encapsulates the entire `strict_anonymous` privacy boundary in one atomic operator (`→ CohortRelation`):

```ts
export interface SurveySummarizeNode extends NodeBase {
  op: "survey_summarize";
  source: string;
  time: TimeBinding;
  /** Optional safe-slice equality/IN/single-col-OR and time range predicate. */
  where?: Expr;
  /** Optional row-level transforms referencing ONLY anonymous_answer columns (e.g. eNPS weights). */
  answer_derive?: Record<string, { expr: Expr; title?: string; quantity?: QuantityKind }>;
  /** Subset of `safe_slice_dimensions` and `time_column`. */
  group_by: string[];
  /** Measures over anonymous_answer columns / counts (with answer-only `where`). */
  measures: Record<string, MeasureSpec>;
  alias_org_context?: string;
}
```

Strict-Op Hybrid shorthand (`HybridSurveySummarizeStep`):
- `op: "survey_summarize"`, `source`, `time` (unified string or `TimeBinding`, plus shorthand aliases `at`/`during`/`latest_on_or_before`), optional `where` (leaf SQL string or `Expr`), optional `answer_derive` (record of SQL string or `{ expr, title?, quantity? }`), `by` / `group_by` (defaults to `[]`), `measures` (strict `HybridMeasure` objects), optional `alias_org_context`.
- Lossless `formatHybridUnit()` emits canonical `op: "survey_summarize"`, unified `time` string, `where` string, `answer_derive` strings, `by`, `measures`.

Static rules (self-contained inside `checkSurveySummarize`, ~60 lines):
1. `source.privacy_tier === "strict_anonymous"` (otherwise `GRAPH_INVALID` directing to `scan` + `aggregate`).
2. `where` (if present) MUST pass `strictSafe` (only `safe_slice_dimensions` `eq`/`in_set`/same-column `or` + `time_column` comparisons combined by `and`; else `STRICT_ANONYMOUS_FILTER_FORBIDDEN`).
3. `answer_derive` (if present) MUST reference ONLY `anonymous_answer` columns (raw non-safe, non-time, non-org, non-identity columns with `quantity`); referencing any slicing/dimension/time column fails with `STRICT_ANONYMOUS_FILTER_FORBIDDEN`. Derived columns remain `anonymous_answer` inside this node.
4. `group_by` MUST contain ONLY `safe_slice_dimensions` (and `time_column` / clock internal); else `STRICT_ANONYMOUS_GROUP_FORBIDDEN`.
5. `measures`:
   - `measure.where` MUST reference ONLY `anonymous_answer` columns; else `STRICT_ANONYMOUS_FILTER_FORBIDDEN`.
   - Pure `anonymous_answer` `count` / `count_distinct` (no non-answer column, answer-only `where`) uses group support `COUNT(DISTINCT anonymous_key) >= k`.
   - All other measures (`sum`, `avg`, `min`, `max`, `quantile`, `corr`, `count(col)`) use per-measure support `COUNT(DISTINCT anonymous_key) FILTER (WHERE <where> AND col IS NOT NULL) >= k`.
   - `safe_ratio` combines numerator and denominator guards via `any`.
   - Materializes `< k` measures to `NULL` immediately at the CTE exit and emits deduplicated `__k_sup_<id>_*` flags (including `__k_sup_<id>_row`).
6. Output is ALWAYS `CohortRelation` with `from_anonymous: true`, `drill_source: undefined`, `k_anonymity: source.k_anonymity ?? 0`.

### 3.2 `attach_survival` (`op: "attach_survival"`)

Encapsulates transfer-safe global survival enrichment (`EntityRelation → EntityRelation`):

```ts
export interface AttachSurvivalNode extends NodeBase {
  op: "attach_survival";
  input: string;
  source: string;
  time: TimeBinding;
  /** Entity key column on `input` matched against `source`'s entity_key. */
  entity_col: string;
  /** Optional additional equality keys (e.g. horizon_month = status_month). */
  extra_on?: JoinKeyPair[];
  right_prefix?: string;
  horizon_guard?: HorizonGuard;
}
```

Strict-Op Hybrid shorthand (`HybridAttachSurvivalStep`):
- `op: "attach_survival"`, `from` / `input`, `source`, `time` (unified string or `TimeBinding` + aliases), `entity_col` (defaults to the survival source's entity key if omitted? Require explicit `entity_col` or accept `on` string — keep `entity_col` required & clear!), optional `extra_on` (`HybridJoinKey[]`), optional `right_prefix` / `prefix`, optional `horizon_guard`.
- Lossless `formatHybridUnit()` emits canonical `op: "attach_survival"`, `from`, `source`, unified `time`, `entity_col`, `extra_on`, `right_prefix`, `horizon_guard`.

Static rules (self-contained inside `checkAttachSurvival`, ~45 lines):
1. `input.layer === "entity"` (if `CohortRelation`: report `ANONYMOUS_ENTITY_JOIN_FORBIDDEN` when `input.from_anonymous`, else `SURVIVAL_REQUIRES_SCOPED_ANCHOR`).
2. `source.role === "entity_survival"` (else `SURVIVAL_REQUIRES_SCOPED_ANCHOR`).
3. `input.columns[node.entity_col]` MUST have `identity?.entity === source.entity` and `identity.class` in `("entity_key", "join_only_pseudonym")` (else `SURVIVAL_REQUIRES_SCOPED_ANCHOR`).
4. `extra_on` keys checked for existence & scalar family match; `horizon_guard` validated against `input` + `manifest.watermarks[source.id]`.
5. Always compiles as `LEFT JOIN <survival_scan> AS r ON l.<entity_col> = r.<survival_key> [AND extra_on] [AND clock]` (with pseudonymized `r.<survival_key>` using the same session salt when `!viewer.capabilities.pii_drilldown`!).
6. Output is `EntityRelation` inheriting `input.org_context`, `input.org_columns`, `input.k_guard`, `input.drillable_base`, `input.withheld_pii`, `input.row_entities`.

---

## 4. Simplified Operator Laws Across the Two Layers

1. **`scan`**:
   - Rejects `role === "entity_survival"` → `SURVIVAL_REQUIRES_SCOPED_ANCHOR`.
   - Rejects `privacy_tier === "strict_anonymous"` → `STRICT_ANONYMOUS_FILTER_FORBIDDEN`.
   - `role === "org_aggregate"` → `CohortRelation` (RLS-scoped, `from_anonymous: false`, `suppression_flags: []`, `k_anonymity: 0`).
   - `entity_state | entity_event | process_event` → `EntityRelation` (RLS-scoped, pseudonymized, `k_guard: k > 0 ? { key, k } : undefined`, `drillable_base: true`).
2. **`join`**:
   - **Strict Layer Law**: `L.layer !== R.layer` is FORBIDDEN:
     - If either side is a `CohortRelation` with `from_anonymous: true` → `ANONYMOUS_ENTITY_JOIN_FORBIDDEN`.
     - Otherwise → `K_ANONYMITY_ROW_OUTPUT_FORBIDDEN` (`"不能把明细层与已聚合的群体层直接关联，请先将明细聚合后再关联"`).
   - **If `Entity ⋈ Entity`**:
     - If `L.k_guard` or `R.k_guard` is active:
       - `semi | anti`: if `R.k_guard` is active, require `on` to equate `L.primary_key` to `R.k_guard.key` (same entity) and propagate `k_guard` with `max(k)` on `L.primary_key`.
       - `inner | left`: require `on` to contain an exact primary-key-to-primary-key equality `L.primary_key === p.left && R.primary_key === p.right` (with matching entity; this allows true same-person enrichment `staff_snapshot.employee_id = staff_k.employee_id` while rejecting foreign-key fan-out `manager_id = employee_id` and `department_id = department_id`!); otherwise report `K_ANONYMITY_ROW_OUTPUT_FORBIDDEN` (`"含小样本匿名保护的数据源在明细层仅支持按同一实体主键 1:1 关联，跨实体联立请先各自聚合为群体层后再关联"`). Result carries single merged `k_guard = { key: L.primary_key, k: Math.max(L.k_guard?.k ?? 0, R.k_guard?.k ?? 0) }`.
     - `org_attribution` enforced when `L.org_context !== R.org_context` (non-semi/anti).
   - **If `Cohort ⋈ Cohort`**:
     - Propagates `L.suppression_flags` + renamed `R.suppression_flags` (self-join safe), preserves heterogeneous `k` independently, `semi`/`anti` excludes `R.row_suppression_flags`, clears `drill_source`.
3. **`union`**:
   - **Strict Layer Law**: all inputs MUST share the same `layer` (`entity` or `cohort`); mixing layers reports `K_ANONYMITY_ROW_OUTPUT_FORBIDDEN`.
   - Rejects mixing `identity` with non-identity (`IDENTITY_LEAK_FORBIDDEN` / `ANONYMOUS_ENTITY_JOIN_FORBIDDEN`).
   - `Entity ∪ Entity`: if any branch has `k_guard`, requires all branches to carry that same `k_guard.key` (taking `max(k)`), else `K_ANONYMITY_ROW_OUTPUT_FORBIDDEN`; clears `drillable_base`.
   - `Cohort ∪ Cohort`: merges column suppression flags via pure SQL 3-valued `OR` (`TRUE > NULL > FALSE`), merges `sensitivity` & conservative `quantity`, clears `drill_source`.
4. **`aggregate`**:
   - **`Entity → Entity` (per-entity intermediate grouping)**:
     - Triggered when `group_by` contains any row-identifying key (`identity.person || row_entities.includes(identity.entity)`).
     - Forbidden when `input.k_guard` is active (`K_ANONYMITY_ROW_OUTPUT_FORBIDDEN`).
     - Returns `EntityRelation` with `drillable_base: false`.
   - **`Entity → Cohort` (THE MEMBRANE)**:
     - Triggered when `group_by` contains NO row-identifying keys.
     - If `input.k_guard` is active: rejects `conditional_derived` measures, verifies every measure (and `safe_ratio` parts) on the SINGLE `input.k_guard` (with `m.where`, `IS NOT NULL` on measure columns & `non_null_deps`), materializes `< k` cells to `NULL` at SQL exit, emits deduplicated `__k_sup_<id>_*` flags + `__k_sup_<id>_row`.
     - Mints `drill_source` (with `k_guard: input.k_guard`) iff `input.drillable_base && !crossClock`.
     - Returns `CohortRelation`.
   - **`Cohort → Cohort` (2nd-stage aggregation)**:
     - Inherits residual suppression flags cleanly (recursively for `safe_ratio`; excludes suppressed rows from `count(*)`), clears `drill_source`.
5. **Unary operators (`filter`, `select`, `derive`, `dedupe`, `window`, `sort_limit`, `transform_plugin`)**:
   - All preserve `input.layer`.
   - `Entity` side:
     - `select` forbids dropping `input.k_guard.key`; `derive` / `window` / `transform_plugin` track `conditional_derived` and `non_null_deps` when `input.k_guard` is active (cross-entity window without `partition_by` containing `k_guard.key` marks `conditional_derived`).
     - `select` forbids explicit `__`-prefixed columns.
   - `Cohort` side:
     - `derive` / `window` wrap SQL referencing `suppression_flags` with `CASE WHEN <flag> IS DISTINCT FROM FALSE THEN NULL ELSE <expr> END`.
     - `derive` / `sort_limit` preserve `drill_source`; `select` remaps `drill_source.output_to_group` (clears if any group col dropped); `filter` / `dedupe` / `window` / `transform_plugin` clear `drill_source`.
     - `transform_plugin` forwards `suppression_flags` with `assertFlagsKept` tamper check.
6. **`checkOutput`**:
   - Checks `join_only_pseudonym` → `IDENTITY_LEAK_FORBIDDEN`.
   - Checks `sensitivity` → `SENSITIVITY_UNAUTHORIZED`.
   - If `rel.layer === "entity" && (ctx.requireAggregated || rel.k_guard)` → `K_ANONYMITY_ROW_OUTPUT_FORBIDDEN`.

---

## 5. Semantic Business-Prose Narrator (`packages/kernel/src/narrator.ts`)

Upgrade `narrateGraph` (keeping `NarrativeReport` schema unchanged and 100% deterministic from `CheckedGraph`):
1. **`survey_summarize`**: single cohesive Chinese caliber sentence covering source title, time binding, safe-slice `where`, `group_by`, measures, and built-in anti-differencing + k-anonymity protection.
2. **`attach_survival`**: single cohesive Chinese caliber sentence covering survival stream attachment (transfer-safe, no other-org attributes) + right-censoring exclusion count when `horizon_guard` is present.
3. **Deterministic helper folding** (zero caliber omission!):
   - When an unlabelled `derive` node computes helper column(s) consumed ONLY by an immediately following `aggregate` or `derive` (and not present in the final output), inline the concise formula into the consumer narration or omit redundant intermediate boilerplate while still narrating every substantive calculation!
   - When a trailing unlabelled `select` only reorders/renames final columns (without dropping filters/logic), render cleanly as a concise output column summary or fold aliases into the aggregate display rather than dumping mechanical SQL projection noise.
   - Always explicitly narrate: clock(s), data sources + default inclusion rules, viewer RLS scope, filters, joins + org attribution, right-censoring counts, aggregations/metrics, and k-anonymity / anonymous-domain protections.

---

## 6. Lifecycle, Diff, Instructions & Server Updates

- **`ir.ts`**: add `SurveySummarizeNode` & `AttachSurvivalNode` schemas, update `nodeInputs`, `primaryInput`, `renameNodeRefs`, `instantiateCall`, `exprColumns` traversal.
- **`hybrid.ts`**: add `survey_summarize` and `attach_survival` compilation + lossless `formatHybridUnit` round-trip.
- **`lifecycle.ts`**: update `diffUnits` (`addedDescription` & `modifiedEntries`) and `anchorOf` for `survey_summarize` and `attach_survival`; update `crystallize` literal lifting (automatically walks `survey_summarize.where` / `time` and `attach_survival.time`).
- **`instructions.ts`**: simplify Layer 1 & Layer 2 around the Two-Layer Membrane (`Entity` → `aggregate` → `Cohort`), `survey_summarize`, and `attach_survival`.
- **`server/src/kernel/drilldown.ts`**: simplify to read `checked.output.type.layer === "cohort" ? checked.output.type.drill_source : undefined` and check `lineage.k_guard` live in DuckDB!
- **Target Complexity Goal**: `packages/kernel/src/type_checker.ts` MUST be dramatically cleaner and shorter (target **<= 1,450 lines**, down from 2,334 lines!) with ZERO legacy dead flags (`strict_anonymous`, `safe_slice`, `anonymous_answer`, `survival_unanchored`, `survival_entity`, `org_scoped`, `support_obligations`, `grain`).

---

## 7. Acceptance & Verification Matrix

1. **All 5 benchmark scenarios** (`scenarios.test.ts` + `hybrid.test.ts` round-trip) pass with exact DuckDB SQL parity using `attach_survival` and `survey_summarize`.
2. **All 22 `DIAGNOSTIC_CODES`** retain active negative proofs in `governance.test.ts`.
3. **Full Red-Team Adversarial Matrix (`adversarial_matrix.test.ts`)** updated & expanded to prove:
   - `scan(enps_survey)` rejected (`STRICT_ANONYMOUS_FILTER_FORBIDDEN`);
   - `scan(employment_survival)` rejected (`SURVIVAL_REQUIRES_SCOPED_ANCHOR`);
   - `attach_survival` on `Cohort` / `survey_summarize` / wrong entity col rejected;
   - `survey_summarize` rejects unsafe `where`, non-answer `answer_derive`, non-safe `group_by`, non-answer `measure.where`, and masks `< k` at exit;
   - Cross-layer `join(Entity, Cohort)` and `union(Entity, Cohort)` rejected statically;
   - `Entity ⋈ Entity` with `k > 0` allows 1:1 `employee_id = employee_id` enrichment and rejects cross-entity fan-out (`department_id` / `manager_id = employee_id`);
   - Per-entity `aggregate` on `k > 0` rejected statically;
   - Materialized masking blinds `window`, `filter`, `join`, `dedupe`, `sort_limit`, `derive(coalesce)`, `union` (3-valued `OR`), `semi_join`, 2nd-stage `aggregate`, and `transform_plugin`;
   - `server/tests/kernel_runtime.test.ts`: live k-anonymity drilldown gate, 3-pin independent historical replay, MCP JSON-RPC surface all green!
4. **Full Repository Gate**: `bun run check` exits 0 cleanly (Biome, Ruff, `tsc`, frontend architecture check confirming `@pa/kernel/protocol` browser safety, Bun tests, Python tests, workspace builds, Node 24 tests, open-source boundary check).
