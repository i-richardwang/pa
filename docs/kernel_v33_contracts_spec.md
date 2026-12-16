# PA Kernel v3.3 — Formal Contracts & Verifiable Invariants Specification

> **Status**: Bounded Architecture Convergence (Pre-Phase 2B)
> **Baseline**: `feat/pa-kernel` commit `78de616f` (Kernel v3.2 Two-Layer One-Way Membrane)
> **Trigger**: Independent Architecture & Security Review (Codex Astra 6.3 `high`) identified 4 P0 + 7 P1 + 5 P2 gaps where v3.2 still relied on implicit operator conventions rather than explicit verifiable contracts.
> **Goal**: Close every structural gap across 5 orthogonal contracts and prove them continuously via 8 executable property-based invariants — **without** rewriting the working Two-Layer Membrane, Strict-Op Hybrid protocol, or temporal algebra.

---

## 1. Pillar 1 · Identity, Grain, Quantity & Closed Type-Compiler Contracts

### 1.1 Subject Key vs. Reference Key (`identity.class`)

In `packages/kernel/src/catalog.ts` (`ColumnSpec.identity`) and `packages/kernel/src/types.ts` (`ColumnType.identity`):

- Catalog `identity.class` expands cleanly to 3 explicit roles:
  - `"entity_key"` — **Subject key** of rows in this source (e.g., `employee_id` on `staff_snapshot`, `promotions`, `employment_survival`). **Invariant**: for any `ROLES_WITH_ENTITY` source, there MUST be **exactly one** column with `identity.class === "entity_key" && identity.entity === source.entity`. Declaring zero or multiple subject keys for `source.entity` fails `CATALOG_INVALID`.
  - `"reference_key"` — **Foreign / referenced entity key** on a row (e.g., `manager_id` on `staff_snapshot`, `recruiter_id` on `applications`). Still pseudonymized at scan (`join_only_pseudonym`) when `!viewer.capabilities.pii_drilldown`, still blocked from leaking in outputs/groupings/sorts, **never** treated as the row's own subject key.
  - `"anonymous_key"` — Response key of a `strict_anonymous` survey; never leaves `survey_summarize`.
- `ColumnType.identity` becomes:
  ```ts
  identity?: { entity: string; class: IdentityClass; person: boolean; subject: boolean };
  ```
  - `subject: true` ONLY for `entity_key` columns of `source.entity` (preserved through `filter`/`derive`/`window`/`dedupe`/`select` rename; on `join`, left keeps `subject` from left, right keeps `subject` only on `inner` join when both sides are unique on the matching subject key, else `subject: false`).
  - `attach_survival` **requires** `anchor.identity?.subject === true && anchor.identity.entity === source.entity`! Attaching global survival to a `reference_key` (`manager_id`) is statically rejected with `SURVIVAL_REQUIRES_SCOPED_ANCHOR`.
- `entity_survival` catalog column whitelist (`catalog.ts`):
  - Beyond the single `entity_key` (`subject`) and `time_column`, every remaining column MUST be a plain `string` or `boolean` status column (no `org_scope`, no `pii`, no `sensitivity`, no `k_anonymity`, no `quantity`, no other `identity`, no column name matching any org column in the catalog).

### 1.2 Explicit Natural Grain, Uniqueness & Per-Column Stock/Rate Semantics

Replace fragile `period_column + multi_period: boolean` with explicit uniqueness & per-column additivity tracking:

1. **Relation uniqueness (`unique_keys: string[][]` on `RelationBase`)**:
   - Each element `K` in `unique_keys` is a column set proven unique per clock point in this relation.
   - `scan`:
     - `entity_state`: `[[entity_key]]` if single-period binding (`at`, `latest_on_or_before`, single-period `during`); `[[entity_key, time_column]]` if multi-period (`all_history` or multi-period `during`).
     - `org_aggregate`: `[orgCols]` if single-period; `[[...orgCols, time_column]]` if multi-period.
     - `entity_event` / `process_event`: `[]`.
   - `survey_summarize`: `[group_by]` (deduped non-clock group columns).
   - `filter` / `derive` / `window` / `sort_limit`: preserves `unique_keys`.
   - `select`: keeps each `K` whose columns are all projected (remapped via `to()`).
   - `dedupe(partition_by: P)`: preserves surviving keys and adds `P` to `unique_keys`.
   - `aggregate(group_by: G)`: `unique_keys = [G]`.
   - `join(L, R, on)`:
     - `semi` / `anti`: preserves `L.unique_keys`.
     - `inner` / `left`:
       - Define `rightUniqueOnJoin = R.unique_keys.some(K => K.every(k => on.some(p => p.right === k)))`.
       - Define `leftUniqueOnJoin = L.unique_keys.some(K => K.every(k => on.some(p => p.left === k)))`.
       - If `rightUniqueOnJoin`: `L.unique_keys` survive (N:1 or 1:1 join does not fan out `L`).
       - If `leftUniqueOnJoin && join_type === "inner"`: remapped `R.unique_keys` survive.
       - Otherwise: combined keys `[...K_L, ...renamed(K_R)]` for `K_L ∈ L.unique_keys, K_R ∈ R.unique_keys` (capped cleanly), indicating fan-out!
   - `attach_survival`: `employment_survival` has natural `R.unique_keys = [[key]]` (single-period) or `[[key, source.time_column]]` (multi-period). Applies the **exact same `rightUniqueOnJoin`** rule!
   - `union`: `unique_keys = []`.

2. **Per-column stock provenance (`stock_period?: string | "duplicated"` on `ColumnType`) & automatic `quantity` inference**:
   - At `scan`: each scan instance assigns its time column a scan-instance `period_key = "<node_id>:<source_id>:<time_column>"`, and any column with `quantity === "stock"` gets `stock_period = bindingSpansPeriods ? period_key : undefined`.
   - In `derive`:
     - Automatically infer `quantity` from `def.expr` via `inferQuantity(def.expr, input.columns)` (with **`rate` dominating `stock`**):
       - `col(x)` -> `x.quantity` and inherits `x.stock_period` (and `period_key` on a direct copy).
       - `/` or `safe_div` with a column/measure denominator (`isRatio(e)`): result is `"rate"` (dividing by a literal constant scales without changing unit, preserving `"stock"`).
       - `coalesce(...)` / `case_when(...)` and arithmetic `+`, `-`, `*`: if any branch/operand is `"rate"`, result is `"rate"`; else if any is `"stock"`, result is `"stock"` (inheriting `stock_period`, becoming `"duplicated"` if branches have conflicting periods).
     - `settleQuantity` is a **pure monotone lattice**: explicit `def.quantity` may tighten (`* -> rate`, `untyped -> stock`), but can NEVER downgrade an inferred `"stock"` or `"rate"` to `"flow"` / `"attribute"` / `"duration"` (rejected with `ADDITIVITY_VIOLATION`).
   - In `dedupe(partition_by: P)`:
     - For each column with `stock_period: p` (where `p !== "duplicated"`):
       - Clear `stock_period` **ONLY IF** `!hasPeriod(P, p)` AND `P` is non-empty AND consists strictly of non-null `subject` keys of a single entity (on entity relations; outer-join right keys lose `subject: true`) or columns carrying `org_grain_period === p` (on cohort `org_aggregate` relations; outer-join right columns lose `org_grain_period` independently of mutable `org_attribution` / `org_columns`) — never trusting arbitrary upstream `unique_keys`.
       - If `hasPeriod(P, p)` (e.g., `dedupe by [employee_id, snapshot_month]`), `stock_period` **remains `p`**!
   - In `select`: keep `stock_period` only if some surviving projected column still carries that `period_key`; otherwise set `stock_period = "duplicated"`.
   - In `join` (`inner`/`left`) and `attach_survival`:
     - Period equivalence is **directional**: on `inner` join, equi-joining a left `period_key` column with a right `period_key` column unifies both sides onto the left's `period_key`; on `left` (outer) join, right-side period columns receive a fresh nullable identity (`<period_key>@outer:<join_id>`) even when both sides share an upstream scan, so a nullable right period can NEVER satisfy a left stock's period, while an equated right stock maps onto the non-nullable left `period_key`. Separate scans without an equi-join on period keep distinct `period_key`s.
     - If `!rightUniqueOnJoin`, every `stock` column from `L` gets `stock_period = "duplicated"` (fan-out multiplies stock!).
     - If `!leftUniqueOnJoin` (for `join`), every `stock` column from `R` gets `stock_period = "duplicated"`.
     - Right-side `subject: true` survives ONLY when `inner && rightUniqueOnJoin && leftUniqueOnJoin` on the matching entity key; right-side `org_grain_period` is dropped on every outer join and on inner joins unless explicitly equated to a left column carrying that same `org_grain_period` (or belonging to a disjoint right-side period with `leftUniqueOnJoin`).
   - In `union`:
     - Every `stock` column across branches (`ALL` or `DISTINCT`) conservatively gets `stock_period = "duplicated"`, preventing double-counting across overlapping or duplicated union branches.
   - In `aggregate(group_by: G)`:
     - `sum(c)` on a `stock` column fails `ADDITIVITY_VIOLATION` whenever `c.stock_period === "duplicated"` OR (`c.stock_period !== undefined && !hasPeriod(G, c.stock_period)`).
     - `sum(c)` or `avg(c)` on a `rate` column fails `ADDITIVITY_VIOLATION`; `safe_ratio` enforces numeric operands and passes `"rate"` through `settleQuantity` (cannot be downgraded to `"flow"`).
     - Output of `aggregate`: if `G` includes `c.stock_period` (e.g., `SUM(fte) GROUP BY snapshot_month`), the resulting measure column STILL carries `quantity: "stock"` and `stock_period: c.stock_period` so a downstream second `aggregate` without `snapshot_month` STILL catches `SUM(monthly_fte)`!

### 1.3 Row-Identifying Columns & Sub-k Grouping Key Protection

1. **`row_identifying?: boolean` & `cross_entity_derived?: boolean` on `ColumnType`**:
   - `row_identifying: true` on `window` outputs of `row_number`/`rank`/`dense_rank` and running cumulative `count`/`sum` (`order_by.length > 0 && frame !== "partition"`) on `EntityRelation` (propagated through `derive` expressions referencing any `row_identifying` or `person` `identity` column). Grouping by any `row_identifying` column keeps the result in `layer: "entity"`.
   - `cross_entity_derived: true` on non-subject-partitioned `window` outputs on `EntityRelation` (propagated through `derive`/`window`/`union`/`horizon_guard` flag, stripped on `dimension()`). Under `k_guard`, referencing any `cross_entity_derived` column in `filter`, `aggregate.group_by`, `measure` (`column` or `where`), `horizon_guard(exclude_immature)`, `join.on`, `attach_survival.extra_on`, `dedupe`, or `sort_limit` is statically rejected with `K_ANONYMITY_ROW_OUTPUT_FORBIDDEN` (while row-local `CASE WHEN` bucketing remains safe under `HAVING count(DISTINCT key) >= k` and subject-partitioned intra-entity windows remain allowed).
2. **Non-public grouping key protection under `k_guard`**:
   - Track `public_group_key?: boolean` (true for `org_columns`, `time_column`, `safe_slice_dimensions`, and `CLOCK_LABEL`).
   - In `checkAggregate` when `guard` (`k_guard`) is active:
     - If ALL `group_by` columns are `public_group_key` (e.g., `department_id`, `org_name`, `snapshot_month`), sub-k rows remain visible with their measures masked to `NULL (suppressed)` (preserving HR's "D12: 样本不足" UX).
     - If ANY `group_by` column is NOT a `public_group_key` (e.g., `bonus`, `rating`, `job_level`, derived attributes), the aggregate emits **`HAVING count(DISTINCT key) >= k`** in SQL so sub-k groups are **completely dropped** and individual attribute values like `bonus = 1000` NEVER leak as grouping keys!
   - `refine()` split cleanly into `refineEntity()` and `refineCohort()` with zero `Partial<RelationType>` unsafe casts.

### 1.4 Closed Type-Compiler Soundness Contract

Every graph accepted by `typeCheck` MUST compile cleanly and run in DuckDB without SQL binder, syntax, or parameter mismatch errors:

1. **`MeasureSpec` discriminated union by `op`** (`ir.ts`, `hybrid.ts`, `type_checker.ts`, `compiler.ts`, `narrator.ts`):
   - `safe_ratio`: `{ op: "safe_ratio", numerator: MeasureSpec, denominator: MeasureSpec, title?: string, quantity?: QuantityKind }` — **`where` is FORBIDDEN** at schema and Hybrid parse time (explicit error directing callers to put `where` on `numerator` and/or `denominator`).
   - `count`: `{ op: "count", column?: string, where?: Expr, title?: string, quantity?: QuantityKind }`.
   - `count_distinct | sum | avg | min | max`: require `column: string`.
   - `quantile`: require `column: string, quantile: number`.
   - `corr`: require `column: string, column_b: string`.
2. **Non-empty `aggregate` / `survey_summarize`**: reject when `group_by.length === 0 && Object.keys(measures).length === 0` (`GRAPH_INVALID`).
3. **Window function scalar & column checks**:
   - `sum`, `avg`: require `column` with `scalar === "number"` (`TYPE_MISMATCH` if string/date/boolean!).
   - `min`, `max`, `lag`, `lead`, `first_value`, `last_value`: require valid `column`.
   - `row_number`, `rank`, `dense_rank`: forbid `column` (return `scalar: "number"`).
   - `count`: optional `column` (return `scalar: "number"`).
4. **List parameters (`string_list` / `number_list`) strictly restricted to `in_set`**:
   - Using a `string_list` or `number_list` param in any expression slot other than an element of `in_set.values` fails statically in `checkExpr` with `TYPE_MISMATCH`.
5. **Full branch type unification for `case_when` and `coalesce`**:
   - Check every `when` is boolean; check every branch `result` + `else` (and every `coalesce` arg) is mutually compatible via `sameFamily`; return the first non-`"null"` scalar (not blindly `branches[0]`).
6. **`instantiateCall` parameter substitution parity (`ir.ts`)**:
   - `mapParamRefs` receives separate `onExpr` and `onTime` callbacks; for a `year` param (whose `paramScalar` is `"number"`), `onExpr` substitutes `{ kind: "lit", value: yearNum }` while `onTime` substitutes `{ kind: "literal_year", value: yearNum }`. Standalone, `call`, and `unfold` behave identically!
7. **Output ordering preservation (`compiler.ts`)**:
   - `resolveOutputOrder` walks cleanly through `select`, `derive`, `filter`, and `window` when tracing upstream `sort_limit` so `sort_limit` (with or without `limit`) followed by `derive`/`select` preserves `ORDER BY`.

---

## 2. Pillar 2 · First-Class Temporal Completeness & Tri-State Separation

### 2.1 Fixing Cross-Source Watermark Completeness

1. **`latest` clock resolution across clock-bound sources (`linker.ts`, `type_checker.ts`, `lifecycle.ts`)**:
   - Introduce `clockAnchorSources(linked, output)`: collects every source read in the graph via `scan` or `attach_survival` whose `time` binding is clock-exact (`at(t)` or `during(..., to)` where `classifyTimeExpr(point/to) === "clock_rel"`), excluding `latest_on_or_before` (which intentionally reads the most recent wave ≤ τ) and `all_history`.
   - When `clock.kind === "latest"`, `resolveClock` uses the **minimum watermark** across `clockAnchorSources` (falling back to the output's primary `anchorSource` watermark if none). If any clock-exact source is missing a watermark in `manifest`, fail closed with `CLOCK_INVALID`.
   - Result on `cohortSplitUnit()`: `staff_snapshot` (`2026-12`) + `employment_survival` (`2026-11`) → `latest` resolves to **`2026-11`** (the latest month where both current roster and survival status are complete!).
2. **Fail-closed out-of-watermark `at(t)` checks (`type_checker.ts`)**:
   - Whenever a `scan` or `attach_survival` uses `time.mode === "at"` on an `entity_state` or `entity_survival` source, evaluate `evalTimeExpr(time.point, at, "end")` for every resolved clock point `τ` (when not event-relative):
     - If the source has NO watermark in `manifest`, or the target period exceeds `watermarkDate(manifest.watermarks[source])` (compared at the source's grain: month `YYYY-MM`, year `YYYY`, day `YYYY-MM-DD`), fail closed with `CLOCK_INVALID`:
       > 「全局在职存续」数据仅截至 `2026-11`，无法在观察时点 `2026-12` 判定结局状态；请改用不晚于 `2026-11` 的时点或 `latest_on_or_before(clock)`。
   - **No silent fabrication of "left company" from unpublished future months!**
3. **`horizon_guard` fail-closed on missing watermark (`type_checker.ts`)**:
   - If any target source of `horizon_guard` lacks a watermark in `manifest.watermarks`, reject with `CLOCK_INVALID` instead of falling back to `clock` and pretending missing data is mature!
4. **Honest narrative for absolute-time graphs under vectorized clocks (`narrator.ts`)**:
   - If `g.clock.vectorized && !g.output.type.clocked`, narrate explicitly: `该分析使用固定绝对时间口径，结果不随观察时点序列展开（请求时点：...）`.
   - Also upgrade `window` narration in `narrator.ts` to readable Chinese (no raw `lag`/`row_number`, always include `offset` and `frame` when non-default).

### 2.2 Separating Business Attribution from Viewer RLS (`cohortSplitUnit` & Instructions)

- Update `cohortSplitUnit()` in `packages/kernel/tests/fixture.ts` so "retained in original dept" compares **atomic business attribution explicitly** (`now_employee_id IS NOT NULL AND now_department_id = department_id`), identical across D11 (`/1/10/11/`), Dept A (`/1/10/`), Org A, and Full-org HRBP (`*`).
- Track `rls_cropped_org` (value flow across `derive`, `window`, `union`, and entity-layer `aggregate` groups & measures including `measure.where`) and `rls_cropped_org_filtered` (relation-level row-membership control flow across `filter`, `join`, `dedupe`, `sort_limit`) whenever a viewer has any dept-path scope (`authorized_dept_paths` non-empty, including mixed org + dept-path grants): on entity `left_join` / `semi_join` / `anti_join` into a cropped scan, filtering or matching on a coarser `org_column` (or comparing any right-side `cropped_right_org` column in any expression) fails statically with `ORG_ATTRIBUTION_AMBIGUOUS`.
- Document this invariant explicitly in `packages/kernel/src/instructions.ts` Layer 2.
- Proven across `(D11 | Dept A | Org A | Full-org HRBP) × (2026-11 | latest)` + fail-closed at `2026-12` in our Permission Monotonicity invariant test!

### 2.3 Fixed Clock Pin Never Drifts (`service.ts` & `temporal.ts`)

- In `server/src/kernel/service.ts` (`saveArtifact`): when `clock_mode === "fixed"`, materialize `clock_spec` from `run.payload.meta.clock_points`:
  - 1 point `[p]` -> `{ kind: "point", at: p }`
  - N points `ps` -> `{ kind: "series", points: ps }`
- In `packages/kernel/src/temporal.ts` (`resolveClockPin`): reject `{ mode: "fixed", spec: { kind: "latest" } }` with `CLOCK_INVALID`!
- In `server/src/kernel/service.ts` (`runArtifact`): when `clockPin.mode === "fixed"` (and not overridden to relative), replay using the frozen concrete `clock_spec` (or fallback to `resolved_points` for legacy rows) so fixed clock pins NEVER drift!

---

## 3. Pillar 3 · Unified Publication Governance Boundary

Every externally observable output obeys the same authorization and privacy rules:

1. **Strict-anonymous minimum threshold, dimension hygiene & honest narrative**:
   - `catalog.ts`: `strict_anonymous` sources MUST declare `k_anonymity >= 2` (integer) and MUST NOT include any `identity` or `pii` column in `safe_slice_dimensions` (also re-checked in `checkSurveySummarize`). Missing or invalid declarations fail `CATALOG_INVALID`.
   - `narrator.ts`: replace over-claimed `"禁止...做反向差分筛选"` with honest `"匿名隔离：问卷数据仅限安全维度切片与单次查询等值/枚举筛选，禁止与个人身份关联（多查询组合发布仍需由外部发布策略控制）"`.
2. **Workspace instructions & metadata filtered to authorized catalog (`service.ts`, `viewer_adapter.ts`, `instructions.ts`)**:
   - `service.ts` constructs an authorized `Catalog` view for `ctx.viewer` (stripping sources whose `sensitivity` is unauthorized and columns whose `sensitivity` is unauthorized) BEFORE returning `sources`, `watermarks`, `certified_units`, and calling `buildWorkspaceInstructions(...)`.
   - Fix `instructions.ts` inaccuracy noted by Codex: clarify that `scan` produces明细层 for entity/process sources and 群体层 directly for `org_aggregate` sources.
3. **Cached Crystal-Box payload & historical replay governance re-check (`0008_kernel_v33.sql`, `store.ts`, `viewer_adapter.ts`, `service.ts`)**:
   - Keep `0007_kernel_v3.sql` immutable; add additive migration `0008_kernel_v33.sql` adding `viewer_json` and `governance_json` (`{ logic_digest, source_k, source_columns, min_support }`) to `kernel_run`. Legacy runs with null snapshots fail closed (`FORBIDDEN` on card read, `CONFLICT` on artifact save). Legacy pre-v3.3 certified units in SQLite with unpinned calls are quarantined in `loadResolver()` instead of breaking `discoverWorkspace()`, returning explicit `LIFECYCLE_INVALID` diagnostics if invoked.
   - `applyCurrentGovernance(historicalCatalog, currentCatalog)` drops sources and columns removed from the active catalog (and fails closed if `time_column`, `org_scope` presence, `org_column`, or `dept_path_column` changed, or if `defineCatalog` fails after pruning), unions newly added source/column `sensitivity` and `pii`, takes `max(k_anonymity)`, preserves `strict_anonymous`, drops revoked `org_scope.dept_id_column`, and computes effective public group keys as the exact intersection `published(historical) ∩ published(current)` (and exact `safe_slice_dimensions` intersection for `strict_anonymous`, omitted = `[]`).
   - On cached `getCrystalPayload(principal, runId)`: resolve current `ViewerContext` and `governedCatalog`, verify `viewerSubsumes(viewer, run.viewer)`, check `kRaisedSinceExecution` against `run.governance.source_k` and `executionDepsUnauthorized` against `run.governance.source_columns`, re-run `typeCheck` against `governedCatalog`, and verify no aggregate now requires stricter `HAVING min_support` than recorded in `run.governance.min_support` (catching revoked `safe_slice_dimensions` or `org_scope.dept_id_column` even when the query stays valid!).
   - On `saveArtifact` (pinned): verify `logicDigest` (using machine-independent relative `table_ref`) against `run.governance.logic_digest` and reject with `409 CONFLICT` on drift between execution and save. On historical `runArtifact(...)`: verify `logicDigest` (for pinned logic) and re-execute live under `applyCurrentGovernance(historicalCatalog, currentCatalog)` with current `ViewerContext`.
4. **Strip internal `assertions` from public cards (`hybrid.ts`, `service.ts`)**:
   - `formatHybridUnit(unit, { include_assertions?: boolean })` (default `true` for round-trip parity, `false` when embedding into `CrystalBoxPayload.unit` in `service.ts`) so full-org assertion expectations never leak into scoped viewer cards.
5. **Censor probe k-anonymity masking (`compiler.ts`, `executor.ts`)**:
   - When a `horizon_guard` (`exclude_immature`) sits on an `EntityRelation` with `k_guard` (threshold `k`), `CensorProbe` carries `k_anonymity: k`. In `executor.ts`, if `0 < count < k`, mark `CensoredCount` with `suppressed: true` and `count: null` (or mask in narrative as `"少于 k 条未成熟样本已隐藏"`) so censor probes never create a small-n side-channel!
6. **Terminal cohort-only `transform_plugin` (`type_checker.ts`)**:
   - Until a sandboxed pure-function host contract is built, `checkPlugin` enforces `input.layer === "cohort"` (rejecting entity-layer plugins with `K_ANONYMITY_ROW_OUTPUT_FORBIDDEN`), propagates full upstream `sensitivity` to every output column, and forbids downstream nodes other than `select` / `sort_limit` (enforcing the original "末端受控扩展节点" architecture!).
   - Migrate the session-pseudonym salting test in `governance.test.ts` to verify salting directly via `compileGraph` + DuckDB execution rather than passing entity rows to a plugin.
7. **CrystalBoxCard drilldown coordinates alignment (`protocol.ts`, `service.ts`, `CrystalBoxCard.tsx`)**:
   - Add optional `drilldown_dimensions?: string[]` to `CrystalBoxPayload` (populated from `Object.keys(lineage.output_to_group)` when `can_drilldown` is true).
   - `CrystalBoxCard.tsx` uses `payload.drilldown_dimensions` (when provided) to build exact cell coordinates matching `drilldown.ts`, avoiding mismatch when a post-aggregate `derive` adds a new dimension column!

---

## 4. Pillar 4 · Immutable Logic Closure, Unified Call Expansion & Complete Structural Diff

1. **Single call-expansion engine (`linker.ts` ← `lifecycle.ts`)**:
   - Eliminate duplicate call-expansion logic between `linker.ts` and `lifecycle.ts`: export a shared `expandCalls()` helper in `linker.ts` used by both `linkCalls()` and `unfold()`.
2. **Transitive version pinning & dependency closure (`lifecycle.ts`, `catalog_loader.ts`, `store.ts`, `service.ts`)**:
   - `crystallize()` automatically pins every `call` node inside the unit to the exact resolved `callee.version` (recursively checking that callees are certified with pinned versions!).
   - `UnitRegistry.register()` & `loadKernelPackageAt()` reject any `certified` unit containing a `call` node without an explicit `version` (`LIFECYCLE_INVALID`: "认证单元内的 call 必须显式锁定被调用单元的版本号").
   - Compute deterministic `logicDigest(unit, registry, catalog)` (SHA-256 over canonical unfolded graph + referenced catalog source column specs & `default_predicate`s).
   - `loadKernelPackageAt(packageDir, dataDir, publicationSubpath)`:
     - Resolve the publication directory ONCE (`resolveInside(dataDir, publicationSubpath)` -> `realpath`) and eliminate the `current` cache race in `service.ts:385-394` by resolving `realpath` first and loading from that exact directory!
     - If `publicationDir` contains a snapshotted `catalog.yml`/`catalog.yaml`/`catalog.json` (or `package/catalog.*`), load catalog & certified units from that immutable snapshot directory; otherwise fall back to `packageDir` and record `catalog_digest` on saved artifacts so `checkArtifactDrift` / `artifactView` detects catalog rule changes!
   - `checkArtifactDrift` checks BOTH root version AND `logic_digest` (catching transitive callee or catalog changes!).
3. **Two-Layer Complete Structural Diff (`lifecycle.ts`, `narrator.ts`)**:
   - `UnitDiffEntry` gains `before?: unknown; after?: unknown` (lossless canonical node/param snapshots), optional `group_with?: string` (for right-branch nodes of an inserted `join`), and optional `rewired?: { node_id: string; before_inputs: string[]; after_inputs: string[] }[]` (when an inserted refinement rewires downstream consumers, with partial-scope consumers annotated explicitly in the description).
   - **Never drop absorbed right-branch nodes from `entries`!** Every added right-branch node (e.g., `scan`, `filter` inside `insert_semi_join`) is recorded in `entries` AND summarized into the human-readable join description (e.g., `+ 新增限定条件：仅保留在「目标组」（条件：org = 'A'）中存在的记录`).
   - Fix `modifiedEntries` for `filter`: do NOT `return` early before comparing `rest(a) !== rest(b)` (so rewiring `filter.input` is always recorded!).
   - Set `unchanged_steps` and render `"其余 N 步口径与官方完全一致"` ONLY with respect to the complete unfolded graph including transitive callees (`before/after` proof layer is complete and lossless!).

---

## 5. Pillar 5 · 8 Executable Property-Based Invariant Suites

Create `packages/kernel/tests/invariants.test.ts` (plus server-side property checks in `server/tests/kernel_runtime.test.ts`) verifying all 8 invariants continuously in `bun run check`:

1. **Type-Compiler Soundness**: Parameterized corpus of valid graphs covering all 14 operators, all measure ops, all window fns, list params, `case_when`/`coalesce` null branches, and `sort_limit -> derive` — every `typeCheck().ok` graph MUST compile and execute in DuckDB with matching output scalars.
2. **Equivalence-Transform Invariance**: Systematically wrapping columns in `derive y = x`, `select` rename, `dedupe(entity, period)`, and 1:N joins NEVER weakens `stock`/`rate` additivity, `k_guard`, `sensitivity`, or `identity` protection.
3. **Call / Unfold / Direct Equivalence**: Comparing direct execution vs `call` vs `unfold` (including defaulted `year`/`month`/`date` params and nested calls) yields identical rows, suppression, and watermarks.
4. **Crystallize Equivalence**: Crystallized unit with default params equals draft execution across multiple clocks and viewers.
5. **Three-Pin Replay Determinism**: Pinning logic + vintage + fixed clock (including saved from `latest`!) produces identical results after new callee versions and new data vintages are published.
6. **Permission Monotonicity**: Expanding viewer org scope (`Dept A` → `Full-org HRBP`) NEVER changes business classification of authorized records (`cohortSplitUnit` across Dept A / HRBP × `2026-11` / `latest`, plus fail-closed at `2026-12`).
7. **Diff Completeness**: Distinct derived units (differing in `semi_join` right-branch predicate, `filter` input, or callee version) ALWAYS produce distinct structured `UnitDiff`s.
8. **Full-Surface Publication Safety**: Main table, non-public sub-k grouping keys (`HAVING`), `row_number` pseudo-aggregation, k-guarded censor probes, workspace instructions filtering, cached CrystalBox payload after viewer demotion, and stripped assertions all hold simultaneously.

---

## 6. Acceptance Criteria

- `bun run check` exits `0` (Biome 0 warnings, Ruff, `tsc` root + web, frontend architecture check, all Bun tests including `invariants.test.ts`, Python tests, workspace builds, Node 24 tests, open-source boundary check).
- Every P0 & P1 finding from Codex Astra 6.3's independent review has an automated reproducing test proving it is closed.
- Independent re-review by Codex Astra 6.3 (`high`) confirms all 5 pillars hold without new P0/P1 regressions.
