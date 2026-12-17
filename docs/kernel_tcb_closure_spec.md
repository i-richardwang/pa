# `@pa/kernel` TCB Closure & Algebraic Soundness Specification (Phase 2A-Hardening)

## 1. Purpose

This specification hardens the Trusted Computing Base (TCB) of `@pa/kernel` and `@pa/server/kernel` from per-operator heuristic checks into a **closed algebraic type lattice** with **materialized k-anonymity masking**, **first-class relation grain & drilldown lineage**, and **true three-pin historical vintage execution**.

Every security invariant MUST hold under **structural induction across all 12 operators** (`scan`, `call`, `filter`, `select`, `derive`, `dedupe`, `join`, `window`, `aggregate`, `union`, `sort_limit`, `transform_plugin`) and any legal DAG composition.

---

## 2. Upgrade 1 — First-Class `Grain` & `DrillLineage` in `RelationType`

Governance belongs inside `@pa/kernel/type_checker.ts`, never in ad-hoc post-execution AST walkers inside `server/`.

### 2.1 Ordered `RelationGrain` Lattice

```ts
export type RelationGrain = "entity_row" | "entity_grouped" | "cohort_aggregated";
```

Lattice order: `entity_row < entity_grouped < cohort_aggregated`.
Lattice meet (`meetGrain(a, b)`): returns the finer (smaller) grain.

Track `row_entities: string[]` on `RelationType` (entities whose row-level keys identify individual records):
- `scan`:
  - `org_aggregate`: `grain = "cohort_aggregated"`, `row_entities = []`.
  - `entity_state | entity_event | entity_survival | process_event`: `grain = "entity_row"`, `row_entities = source.entity ? [source.entity] : []`.
  - `anonymous_survey`: `grain = "entity_row"`, `row_entities = []`.
- `filter | select | derive | dedupe | window | sort_limit | transform_plugin`:
  - Preserve `input.grain` and `input.row_entities`. (A plugin CANNOT forge `"cohort_aggregated"` without an explicit `aggregate`.)
- `aggregate`:
  - A `group_by` column `g` is **row-identifying** iff `col.identity?.person === true` OR `col.identity?.class === "anonymous_key"` OR (`col.identity?.class === "entity_key"` AND `input.row_entities.includes(col.identity.entity)`).
  - If ANY `group_by` column is row-identifying → `grain = "entity_grouped"`; else `grain = "cohort_aggregated"`.
  - Preserve `input.row_entities` when `grain === "entity_grouped"`, clear to `[]` when `grain === "cohort_aggregated"`.
- `join`:
  - `semi | anti`: inherit `L.grain` and `L.row_entities`.
  - `inner | left`: `grain = meetGrain(L.grain, R.grain)`, `row_entities = union(L.row_entities, R.row_entities)`.
- `union`:
  - `grain = inputs.reduce((g, r) => meetGrain(g, r.grain), "cohort_aggregated")`.
  - `row_entities = union(...inputs.map(r => r.row_entities))`.

### 2.2 Static Output Grain Enforcement (`CheckInput.require_aggregated`)

- Add optional `require_aggregated?: boolean` (default `false`) to `CheckInput` and `ExecuteInput`.
- In `checkOutput`:
  - If `rel.k_anonymity > 0 && rel.grain !== "cohort_aggregated"` → report `K_ANONYMITY_ROW_OUTPUT_FORBIDDEN`.
  - If `ctx.requireAggregated && rel.grain !== "cohort_aggregated"` → report `K_ANONYMITY_ROW_OUTPUT_FORBIDDEN` (`"分析结果仍是逐行或逐个体粒度，不能直接输出或保存"`).
- `KernelService` (`server/src/kernel/service.ts`) MUST always pass `require_aggregated: true` to `executeUnit` and **delete** its post-execution `aggregated()` AST walker. Static rejection happens BEFORE DuckDB runs.

### 2.3 First-Class `DrillLineage` (`drill_source`)

```ts
export interface DrillLineage {
  pre_node_id: string;
  agg_node_id: string;
  /** Output column key -> pre-aggregation group_by column key. */
  output_to_group: Record<string, string>;
  /** True when the aggregate's input relation itself carries `__clock_label`. */
  pre_clocked: boolean;
}
```

Also track `drillable_entity_base: boolean` on `RelationType`:
- `scan`: `drillable_entity_base = ["entity_state", "entity_event", "process_event"].includes(source.role) && source.privacy_tier !== "strict_anonymous"`; `drill_source = undefined`.
- `filter | select | derive | dedupe | window | sort_limit`:
  - Before aggregate: preserve `drillable_entity_base && !input.strict_anonymous`.
  - After aggregate:
    - `derive`, `sort_limit`: preserve `input.drill_source`.
    - `select`: remap every key of `input.drill_source.output_to_group` through `select.columns`; if ANY mapped `group_by` column is dropped, clear `drill_source = undefined`.
    - `filter`, `dedupe`, `window`: clear `drill_source = undefined`.
- `join`:
  - `semi | anti`: `drillable_entity_base = L.drillable_entity_base && !L.strict_anonymous && !R.strict_anonymous`; `drill_source = undefined`.
  - `inner | left`: `drillable_entity_base = L.drillable_entity_base && !L.strict_anonymous && !R.strict_anonymous`; `drill_source = undefined`.
- `aggregate`:
  - If `input.drillable_entity_base && !input.strict_anonymous && outputGrain === "cohort_aggregated" && !crossClock`:
    - `drill_source = { pre_node_id: node.input, agg_node_id: node.id, output_to_group: Object.fromEntries(nonClockGroupBy.map(g => [g, g])), pre_clocked: input.clocked }`.
  - Else `drill_source = undefined`.
  - Always set `drillable_entity_base = false` (no nested drilldown through a second aggregate).
- `union | transform_plugin`: `drillable_entity_base = false`, `drill_source = undefined`.

### 2.4 Hardware k-Anonymity Gate in `drilldown.ts`

- `server/src/kernel/drilldown.ts` reads `checked.output.type.drill_source` directly (deleting `drillTarget()` backward AST climbing).
- In addition to verifying the cell is `"visible"` in `run.payload.rows`:
  - If `pre.type.k_anonymity > 0`, `inspectRunRecords` MUST execute a live support check on the filtered `pre` relation (`COUNT(DISTINCT pre.support_key)` when present, else `COUNT(*)`) in DuckDB and reject with `403 FORBIDDEN` (`"该单元格低于匿名保护阈值，已隐藏"`) if `< pre.type.k_anonymity` — EVEN IF `select` dropped all `k_protected` measure columns from the aggregate output!
- Keep `strict_anonymous` check (`checked.nodes.some(c => c.scan?.source.privacy_tier === "strict_anonymous")` → reject) as defense-in-depth.

---

## 3. Upgrade 2 — Materialized Masking at `aggregate` Exit & Per-Column Suppression Flags

Suppressed values MUST NEVER travel in plaintext through downstream SQL operators (`sort_limit`, `window`, `filter`, `join`, `dedupe`, `derive`, `transform_plugin`).

### 3.1 Per-Column Suppression Flag Columns (`__k_sup_*`)

- Replace the single global `__support_count` column with typed internal boolean columns prefixed `__k_sup_` (`SUPPRESSION_PREFIX = "__k_sup_"`).
- `ColumnType` carries `suppression_flags?: string[]` (and keeps `k_protected?: boolean`, true iff `suppression_flags.length > 0`).
- `RelationType` carries:
  - `suppression_flags: string[]` (all `__k_sup_*` internal boolean columns currently present in the node's SQL CTE).
  - `row_suppression_flags: string[]` (the subset representing whole-group `< k` suppression, used for 2nd-stage aggregates).
  - Keep `has_support: boolean` (`suppression_flags.length > 0`) for backward readability.
- `select` MUST reject explicit user references to any `__`-prefixed internal column (`GRAPH_INVALID`), while automatically forwarding all `input.suppression_flags` in SQL.

### 3.2 `aggregate` Materialized Masking Rules

When `k = input.k_anonymity > 0`:

#### Case A: 1st-stage aggregate (`input.suppression_flags.length === 0`)
- `supportKey`: `input.support_key && input.columns[input.support_key] ? input.support_key : undefined`.
- `supportCountSql(predSql?: string)`:
  - If `supportKey`: `count(DISTINCT i.${quoteIdent(supportKey)})` + (` FILTER (WHERE ${predSql})` if `predSql`).
  - Else: `count(*)` + (` FILTER (WHERE ${predSql})` if `predSql`).
- Group guard: `groupGuardSql = "(${supportCountSql()} >= ${k})"`.
- Always emit row suppression flag: `(NOT ${groupGuardSql}) AS ${quoteIdent(`__k_sup_${node.id}_row`)}`.
- For each measure `m`, compute `measureGuardSql(m)`:
  - `safe_ratio(num, den)`: `(${measureGuardSql(num)} AND ${measureGuardSql(den)})`.
  - Pure `anonymous_answer` count on `strict_anonymous`:
    If `input.strict_anonymous && (m.op === "count" || m.op === "count_distinct")` AND (`!m.column` || `m.column === supportKey` || `input.columns[m.column]?.identity?.class === "anonymous_key"`) AND (`!m.where` || every col in `exprColumns(m.where)` has `anonymous_answer === true`):
    → `groupGuardSql`.
  - All other measures (`sum`, `avg`, `min`, `max`, `quantile`, `corr`, `count(non_key)`, or any `measure.where` on `governed_business` `k > 0`):
    Collect filter predicates `preds`:
    - If `m.where`: `(${exprSql(m.where)})`
    - If `m.column && m.column !== supportKey`: `i.${quoteIdent(m.column)} IS NOT NULL`
    - If `m.column_b`: `i.${quoteIdent(m.column_b)} IS NOT NULL`
    - For every column `dep` in `input.columns[m.column]?.non_null_deps ?? []`: `i.${quoteIdent(dep)} IS NOT NULL`
    - For every column `dep` in `input.columns[m.column_b]?.non_null_deps ?? []`: `i.${quoteIdent(dep)} IS NOT NULL`
    → `(${supportCountSql(preds.length ? preds.join(" AND ") : undefined)} >= ${k})`.
- Emit each measure materialized at `aggregate` exit:
  ```sql
  CASE WHEN ${guardSql} THEN ${rawMeasureSql} ELSE NULL END AS ${quoteIdent(name)}
  ```
- Deduplicate identical `guardSql` expressions per `aggregate` node:
  - Reuse `__k_sup_${node.id}_row` when `guardSql === groupGuardSql`;
  - Otherwise allocate `__k_sup_${node.id}_${idx}` with SQL `(NOT ${guardSql})`.
- Set `columns[name].suppression_flags = [flagName]`, `columns[name].k_protected = true`.

#### Case B: 2nd-stage aggregate (`input.suppression_flags.length > 0`)
- Incoming `k_protected` values are ALREADY `NULL` for suppressed rows.
- Measures over unprotected columns (`m.column` has `suppression_flags.length === 0`) aggregate normally without suppression (e.g., `sum(headcount)` on `left_join(depth, enps)` stays unprotected).
- For any measure referencing a `k_protected` column `col` with `flags` (or `safe_ratio` whose numerator/denominator references one):
  - Let `anyColSup = flags.map(f => "coalesce(i." + quoteIdent(f) + ", FALSE)").join(" OR ")`.
  - Because suppressed rows already carry `NULL` in `col`, non-suppressed rows aggregate cleanly without ever reading suppressed values.
  - Allocate flag `__k_sup_${node.id}_${idx}` with SQL: `(bool_or(${anyColSup}) AND (count(${colRef}) FILTER (WHERE NOT (${anyColSup})) = 0))` (true iff suppressed rows were present and no unsuppressed non-null values remained in the group).
  - Materialize `CASE WHEN (${flagSql}) THEN NULL ELSE (${rawMeasureSql}) END` (excluding suppressed rows from `count` via `FILTER (WHERE NOT (${anyColSup}))`).
- For `count(*)` (no column) on a relation with `input.row_suppression_flags.length > 0`:
  - Let `anyRowSup = input.row_suppression_flags.map(f => "coalesce(i." + quoteIdent(f) + ", FALSE)").join(" OR ")`.
  - Exclude suppressed rows: `count(*) FILTER (WHERE NOT (${anyRowSup}))`.
  - Row flag `__k_sup_${node.id}_row`: `(bool_or(${anyRowSup}) AND (count(*) FILTER (WHERE NOT (${anyRowSup})) = 0))`; materialize `CASE WHEN (${rowFlagSql}) THEN NULL ELSE count(*) FILTER (WHERE NOT (${anyRowSup})) END`.

### 3.3 Downstream Propagation of `suppression_flags`

- **`derive`**:
  - `flags = union(...[...use.refs].map(r => input.columns[r]?.suppression_flags ?? []))`.
  - When `flags.length > 0`, wrap derived SQL expression:
    ```sql
    CASE WHEN ${flags.map(f => `i.${quoteIdent(f)} IS DISTINCT FROM FALSE`).join(" OR ")} THEN NULL ELSE (${rawExprSql}) END AS ${quoteIdent(name)}
    ```
    (This guarantees BOTH suppressed rows `TRUE` and unmatched left-join `NULL`s cannot be turned into fabricated constants via `coalesce(enps, 0)`.)
  - Set `columns[name].suppression_flags = flags`, `columns[name].k_protected = flags.length > 0`.
- **`window`**:
  - Collect `flags` from `w.column` AND all `node.order_by` columns!
  - Because `k_protected` values are ALREADY materialized to `NULL`, `ORDER BY` has ZERO ordering side-channel (remove legacy `__support_count` `CASE WHEN` hack in `compiler.ts:order()`).
  - If `flags.length > 0`, wrap window expression in `CASE WHEN ${flags.map(f => `i.${quoteIdent(f)} IS DISTINCT FROM FALSE`).join(" OR ")} THEN NULL ELSE (${windowSql}) END` and assign `suppression_flags = flags`, `k_protected = true`.
- **`join`**:
  - `semi | anti`: carry `L.suppression_flags` and `L.row_suppression_flags`.
  - `inner | left`: carry all `L.suppression_flags` and all `R.suppression_flags`. If any flag name `f` collides between `L` and `R` (self-join of the same aggregate node!), rename `R`'s flag in SQL to `${f}__r_${node.id}` and remap `R`'s output columns' `suppression_flags` accordingly!
  - Multi-branch heterogeneous `k` thresholds (`k=3` joined with `k=10`) remain completely independent!
- **`union`**:
  - For every output column `col` where ANY branch has `suppression_flags.length > 0`:
    - Allocate unified flag `__k_sup_${node.id}_${col}`.
    - In branch `i`: project pure SQL 3-valued `OR` (`branchFlags.map(f => quoteIdent(f)).join(" OR ")`, preserving `TRUE > NULL > FALSE` so unmatched `LEFT JOIN` `NULL` flags survive `union` and downstream `derive(coalesce(...))` cannot fabricate constants!) if branch `i` has flags for `col`, else `FALSE`.
    - Assign `columns[col].suppression_flags = [unifiedFlag]`, `k_protected = true`.
  - Similarly emit unified `__k_sup_${node.id}_row` if any branch has `row_suppression_flags`.
- **`semi` / `anti` join against flagged cohort right side**:
  - `EXISTS (SELECT 1 FROM r WHERE <on> AND NOT (<anyRowSup(r)>))` excludes suppressed `R` groups from acting as a membership oracle.
- **Multi-source `support_obligations` (`{ column?: string; k: number }[]`)**:
  - Each pre-aggregation `k > 0` source emits a `SupportObligation` (`{ column: support_key, k }`) that propagates through `join` (remapping right-side keys and deduplicating by key with `max(k)`), `union`, `select` (rejecting pre-aggregate `select` that drops an active obligation key), and `drilldown.ts` (verifying every active obligation live in DuckDB).
  - At `aggregate`, every undischarged obligation is verified independently (`below_k` per obligation, combined via `any`), preventing `k=0` left-joins onto `k>0` sources (e.g., `staff_snapshot JOIN enps_survey` or `reports LEFT JOIN manager_bonus`) from counting the wrong entity key!
- **`sort_limit` & `dedupe` & `filter`**:
  - Carry all `input.suppression_flags` unchanged; since suppressed cells are ALREADY `NULL` in DuckDB, `ORDER BY ... NULLS LAST`, `QUALIFY`, and `WHERE` are information-theoretically blind to suppressed values!
- **`transform_plugin`**:
  - Pass all `input.suppression_flags` as `boolean` internal columns to the plugin (`stage.internal.suppression_flags`).
  - Inherited columns keep `inherited.suppression_flags`; newly declared columns inherit `input.suppression_flags` (`k_protected = input.suppression_flags.length > 0`).
  - In `runPluginStage`:
    - Every `f` in `stage.internal.suppression_flags` MUST exist in every returned row as `boolean | null` (else `PLUGIN_OUTPUT_INVALID`).
    - Keyed anti-tampering check: group input rows by `(clock_point, non-k-protected dimension values present in output)`. For any key where an input row had `f === true`, if an output row with the same key has `f !== true` → throw `PLUGIN_OUTPUT_INVALID`. Also if all input rows in a clock had `f === true` and any output row in that clock has `f !== true` → throw `PLUGIN_OUTPUT_INVALID`.
- **`executor.ts` `gate()`**:
  - Read `plan.column_suppression: Record<string, string[]>` (output column key → its `__k_sup_*` flags).
  - For each row and each visible column `key` with flags `fs`:
    - `isTrue = fs.some(f => row[f] === true)`
    - `isUnmatched = !isTrue && fs.some(f => row[f] === null || row[f] === undefined)`
    - If `isTrue || (isUnmatched && value !== null)` → `{ value: null, suppressed: true }` (`suppressed++`).
    - Else → `{ value }`.
  - Strip all `__k_sup_*` internal columns from returned rows.

---

## 4. Upgrade 3 — Algebraic Closure of the 3 Remaining Lattice Gaps

### 4.1 Strict Anonymous Expression Purity & `k > 0` Conditional Derive Guard

1. **On pre-aggregate `strict_anonymous` (`input.strict_anonymous && input.grain !== "cohort_aggregated"`)**:
   - In `checkDerive`: EVERY column referenced inside ANY derived expression MUST have `anonymous_answer === true`! Referencing any non-answer column (`department_id`, `org_name`, `tenure_band`, `wave_date`, etc.) in pre-aggregate `derive` fails compile with `STRICT_ANONYMOUS_FILTER_FORBIDDEN`.
   - Legitimate pre-aggregate answer transforms (e.g., `CASE WHEN score >= 9 THEN 100 WHEN score <= 6 THEN -100 ELSE 0 END`, `(score - 1) / 9`) continue to pass cleanly and preserve `anonymous_answer: true`.
2. **On pre-aggregate `governed_business` with `k_anonymity > 0` (`!input.strict_anonymous && input.k_anonymity > 0 && input.grain !== "cohort_aggregated"`)**:
   - In `checkDerive`:
     - If `def.expr` contains a `case_when` whose `when` references any non-`anonymous_answer` column (or references a column with `conditional_derived: true`) → set `columns[name].conditional_derived = true`.
     - If `def.expr` contains `coalesce(...)`, record all input column refs inside `coalesce` arguments (plus transitive `non_null_deps`) in `columns[name].non_null_deps` so `aggregate` checks `IS NOT NULL` on the underlying columns before computing measure support.
   - In `checkMeasure`:
     - If `input.k_anonymity > 0 && input.suppression_flags.length === 0` and `m.column` or `m.column_b` has `conditional_derived === true` → report `K_ANONYMITY_ROW_OUTPUT_FORBIDDEN` (`"含小样本匿名保护的数据源不能对 derive 中条件分支（CASE WHEN）派生列直接汇总"` / suggestion: `"请改用 filter、group_by 或 aggregate 的 measure.where 表达条件汇总，以便内核精确校验子群基数"`).
     - Note: using a `conditional_derived` column in `aggregate.group_by` (e.g. bucketing tenure bands) remains 100% allowed because each group receives its own `support >= k`.

### 4.2 Complete Column-Level Lattice Merge in `checkUnion`

For every column `name` in `first.columns`, merge across ALL `inputs`:
- **Identity**:
  - Collect `{ branchIndex, identity }` across all branches.
  - If any branch has `anonymous_key` and any other branch has a different identity or `person` or non-anonymous key → report `ANONYMOUS_ENTITY_JOIN_FORBIDDEN`.
  - If some branches have `person` or `join_only_pseudonym` and another branch lacks a matching `identity` (same `entity`) → report `IDENTITY_LEAK_FORBIDDEN`.
  - If any branch has `join_only_pseudonym`, the merged column keeps `join_only_pseudonym`.
- **Sensitivity**: union of all branches' column sensitivities.
- **k-Anonymity**: `k_protected = inputs.some(r => !!r.columns[name]?.k_protected)` + unified `__k_sup_${node.id}_${name}` flag (Section 3.3).
- **Strict-Anonymous attributes**: `safe_slice = inputs.every(...)`, `time_column = inputs.every(...)`, `anonymous_answer = inputs.every(...)`.
- **Conditional / Coalesce tracking**: `conditional_derived = inputs.some(...)`, `non_null_deps = union(...)`.
- **Quantity (conservatively monotonic)**: `"rate"` if any branch is `"rate"`, else `"stock"` if any branch is `"stock"`, else `first.columns[name].quantity`.
- **Role**: `"measure"` if any branch is `"measure"`, else `"dimension"`.

### 4.3 Explicit Entity-Key Anchor Proof for `entity_survival`

- Track `survival_entity?: string` on `RelationType` (set to `source.entity` at `scan` when `source.role === "entity_survival"`, preserved through `filter`/`select`/`derive`/`dedupe`/`window`).
- In `checkJoin`: when `R.survival_unanchored === true`:
  1. Require `L.org_scoped === true` AND `(node.join_type === "left" || node.join_type === "semi")`.
  2. Require `node.on` to contain **at least one** pair `{ left, right }` where BOTH `L.columns[pair.left]` AND `R.columns[pair.right]` have `identity?.entity === R.survival_entity` and `identity.class` in `("entity_key", "join_only_pseudonym")`.
  3. Otherwise report `SURVIVAL_REQUIRES_SCOPED_ANCHOR`.

### 4.4 Join `safe_slice` Symmetry

- In `checkJoin` (`!semiLike`), when a join key column `p.left === p.right` is omitted from `rightColumns` because `L.columns[p.left]` already exists:
  - If `!L.strict_anonymous && R.strict_anonymous && R.columns[p.right]?.safe_slice`: set `columns[p.left].safe_slice = true` so joining `dept_metrics LEFT JOIN survey` on `department_id` preserves `department_id` as a legal `safe_slice` group key.
  - If `L.strict_anonymous && R.strict_anonymous`: set `columns[p.left].safe_slice = L.columns[p.left].safe_slice && R.columns[p.right].safe_slice`.

---

## 5. Upgrade 4 — True Three Independent Pins (`vintage_pin` + Per-Pin Execution)

### 5.1 Historical Publication Binding (`server/src/kernel/catalog_loader.ts`)

- Add `loadKernelPackageAt(packageDir: string, dataDir: string, publicationSubpath = "current"): Promise<KernelPackage>`:
  - `loadKernelPackage(packageDir, dataDir)` delegates to `loadKernelPackageAt(packageDir, dataDir, "current")`.
  - Validates `publicationSubpath` stays strictly inside `dataDir` via `resolveInside(dataDir, publicationSubpath)`.
- In `KernelService`:
  - Add bounded LRU cache (max 8 entries) for historical vintages (`snapshotForVintage(vintage: string)`):
    - If `vintage === currentPkg.manifest.vintage`, return `currentPkg`.
    - Validate `vintage` against `/^[A-Za-z0-9._-]+$/` (else `400 VALIDATION_ERROR`).
    - Load `loadKernelPackageAt(packageDir, dataDir, \`versions/${vintage}\`)` and assert `pkg.manifest.vintage === vintage`.
    - If directory does not exist (pruned), throw `409 Conflict` (`"制品锁定的历史数据版本 ${vintage} 已清理，请将 vintage_override 设为 latest 以当前版本重跑"`).

### 5.2 Per-Pin Independent Execution (`server/src/kernel/service.ts` & `mcp_v3.ts`)

Extend `manageArtifacts` `action: "run"` input:
```ts
{
  action: "run",
  artifact_id: string,
  pin_mode?: "pinned" | "latest",        // default "pinned" (respects artifact's saved pins; "latest" forces all 3 to latest)
  logic_override?: "pinned" | "latest",  // overrides logic pin independently
  vintage_override?: "pinned" | "latest",// overrides vintage pin independently
  clock_override?: "fixed" | "relative", // overrides clock pin independently
}
```

Resolution rules:
1. **Logic**: `const useLatestLogic = input.logic_override ? input.logic_override === "latest" : input.pin_mode === "latest" || artifact.logic_pin.mode === "follow";`
2. **Vintage**: `const useLatestVintage = input.vintage_override ? input.vintage_override === "latest" : input.pin_mode === "latest" || artifact.vintage_pin.mode === "latest";`
   - If `useLatestVintage`, use `current` package; else call `snapshotForVintage(artifact.vintage_pin.publication_version)`!
3. **Clock**: `const useRelativeClock = input.clock_override ? input.clock_override === "relative" : artifact.clock_pin.mode === "relative";`
   - Note: if `clock_override === "relative"` on an artifact saved with `clock_mode: "fixed"`, resolve using `{ kind: "latest" }` against the chosen vintage's manifest; if `artifact.clock_pin.relative` is present, resolve that relative spec against the chosen vintage's manifest!
4. Return `{ ...result, pin_mode, resolved_pins: { logic: ..., vintage: ..., clock: ... } }`.
5. `inspect_records` continues to enforce `ctx.manifest.vintage === run.publication_version` (`409 STALE_PUBLICATION`) so raw PII drilldown only ever runs against the active `current` publication.

---

## 6. Upgrade 5 — Adversarial Red-Team Matrix Test Suite (`packages/kernel/tests/adversarial_matrix.test.ts` + `server/tests/kernel_runtime.test.ts`)

Every single attack vector below MUST have a dedicated executable test (both compile-time and DuckDB runtime assertions):

1. **`derive(CASE WHEN)` on `strict_anonymous`**:
   - `CASE WHEN department_id != 'D10' THEN score ELSE NULL END` → `STRICT_ANONYMOUS_FILTER_FORBIDDEN`.
   - `CASE WHEN tenure_band = '0-1y' THEN score ELSE NULL END` → `STRICT_ANONYMOUS_FILTER_FORBIDDEN`.
   - `CASE WHEN department_id = 'D12' THEN score ELSE NULL END` → `STRICT_ANONYMOUS_FILTER_FORBIDDEN`.
   - `score + (0 / (year(wave_date) - 2026))` (arithmetic non-answer smuggling) → `STRICT_ANONYMOUS_FILTER_FORBIDDEN`.
   - Positive control: `CASE WHEN score >= 9 THEN 100 WHEN score <= 6 THEN -100 ELSE 0 END` → PASSES and produces exact eNPS!
2. **Per-measure & `conditional_derived` k-anonymity on `governed_business` (`k > 0`)**:
   - `avg(col) FILTER (WHERE job_level = 'P6')` in a dept with 5 total employees (`>= k`) but only 1 `P6` (`< k`) → masked to `{ value: null, suppressed: true }` while group `count` remains visible!
   - `avg(nullable_col)` where only 1 of 5 employees has non-null value → masked to `{ value: null, suppressed: true }`!
   - `derive(coalesce(nullable_col, 0))` → `avg(...)` STILL masked because `non_null_deps` tracks `nullable_col`!
   - `derive(CASE WHEN job_level = 'P6' THEN bonus ELSE 0 END)` → `sum(...)` rejected statically (`K_ANONYMITY_ROW_OUTPUT_FORBIDDEN`)!
   - Positive control: `derive(CASE WHEN job_level = 'P6' THEN 'high' ELSE 'base' END)` used in `group_by` → PASSES!
3. **Materialized Masking side-channel immunity across ALL downstream operators**:
   - Post-aggregate `window` (`row_number()`, `rank()`, `lag()`, `sum()` ordered by `k_protected` column): D12 is `NULL` before ordering (sorts last, never leaks relative position against other depts) AND D12's rank cell is `{ value: null, suppressed: true }`!
   - Post-aggregate `filter` (`avg_score > 0` on `governed_business` `k > 0`): small-sample row does NOT survive even when its hidden raw value is `100` (zero binary-search oracle!).
   - Post-aggregate `join` / `dedupe` / `sort_limit` / `derive(coalesce(k_col, -999))`: suppressed cell stays `NULL` + `suppressed: true`; unmatched `LEFT JOIN` + `coalesce` cannot fabricate `-999`!
   - Heterogeneous multi-branch `k` thresholds (`k=3` LEFT JOIN `k=10`): branch with 4 rows (`>= 3`) stays visible even when joined with `k=10` branch (15 rows `>= 10`), and self-joining a k-protected aggregate works cleanly with zero flag collision!
   - `transform_plugin` on k-protected aggregate: plugin receives `NULL` (verified via spy!) for suppressed rows, and flipping `__k_sup_*` from `true` to `false` fails with `PLUGIN_OUTPUT_INVALID`!
4. **`union` column-level lattice closure**:
   - `[dummy_literal_as_x, employee_id_as_x]` → `IDENTITY_LEAK_FORBIDDEN`.
   - `[dummy_literal_as_x, response_id_as_x]` → `ANONYMOUS_ENTITY_JOIN_FORBIDDEN`.
   - `[unprotected_agg_metric, k_protected_agg_metric]` → Branch 2's small-sample row STILL masked `{ value: null, suppressed: true }`!
   - `[dummy_num_as_r, turnover_rate_as_r]` → `avg(r)` STILL rejected with `ADDITIVITY_VIOLATION`!
   - `[agg_dept, raw_entity_selected]` → `grain = "entity_row"`, rejected under `require_aggregated: true`!
5. **`entity_survival` entity-key anchor proof**:
   - `left_join(dept_a, survival, on: [])` → `SURVIVAL_REQUIRES_SCOPED_ANCHOR`.
   - `left_join(dept_a, survival, on: [snapshot_month = status_month])` → `SURVIVAL_REQUIRES_SCOPED_ANCHOR`.
   - `left_join(dept_a, survival, on: [employee_id = employee_id])` → PASSES!
6. **First-class `Grain` & `DrillLineage` enforcement (`server/tests/kernel_runtime.test.ts`)**:
   - `aggregate(by: [employee_id, department_id], sum(...)) → select([department_id, ...])` rejected statically BEFORE execution (`K_ANONYMITY_ROW_OUTPUT_FORBIDDEN`)!
   - `aggregate(by: [department_id], { headcount }) → select([department_id])` (dropping all `k_protected` measures on `k=3` source): `inspectRecords` on 1-person `D21` STILL rejected with `403 FORBIDDEN` by the hardware k-anonymity gate!
   - `left_join(agg_dept, raw_staff)` rejected statically (`K_ANONYMITY_ROW_OUTPUT_FORBIDDEN`)!
7. **Three Independent Pins (`server/tests/kernel_runtime.test.ts`)**:
   - After `publish(VINTAGE_2)` + `crystallize(v2)`:
     - Default `run` on pinned artifact replays `v1` on `VINTAGE_1` (amber replay succeeds with `publication_version === VINTAGE_1`!).
     - `logic_override: "latest", vintage_override: "pinned"` runs `v2` on `VINTAGE_1`!
     - `logic_override: "pinned", vintage_override: "latest"` runs `v1` on `VINTAGE_2`!
     - `pin_mode: "latest"` runs `v2` on `VINTAGE_2`!
     - Live dashboard artifact (`follow` + `latest` + `relative`) automatically resolves latest logic + latest vintage + latest clock on default `run`!
     - Pruning `versions/${VINTAGE_1}` from disk causes pinned replay to fail cleanly with `409 Conflict`!
