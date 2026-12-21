# PA Next Micro-Kernel Specification (`@pa/kernel`)

> **v3.2 update.** The relation type system is now the Two-Layer One-Way Membrane described in
> [`kernel_membrane_architecture_spec.md`](./kernel_membrane_architecture_spec.md): `EntityRelation`
> and `CohortRelation` are separate layers joined only by `aggregate`; strict-anonymous surveys are
> read only through `survey_summarize`, and global survival streams only through
> `attach_survival`. Where this document describes the earlier flat operator set (12 nodes, survey
> scans, survival joins), the membrane specification takes precedence.

## 1. Core Thesis

`@pa/kernel` replaces the split between predefined metrics and ad-hoc scripts with a single homogeneous abstraction: **a Typed Analytical Graph (`AnalysisUnit`)** compiled over a **Capability-Scoped Relational + Temporal Algebra** into DuckDB SQL.

Four invariants govern the entire kernel:

1. **One representation, three states (`draft` / `derived` / `certified`)**: Every KPI, cohort retention curve, org-structure diagnostic, and process funnel is an `AnalysisUnit`. Sealing/parameterizing (`crystallize`) and expanding/patching (`unfold` / `fork`) are lossless, mechanical graph transformations with structural semantic diffs.
2. **Governance is a static type system**: Identity pseudonymization, anonymous-survey isolation, two-tier anti-differencing, dual-layer transfer-safe organization RLS, multi-temporal org attribution checks, sensitivity taint propagation, k-anonymity support injection, and stock/flow additivity are checked on the DAG before any query executes.
3. **Temporal Binding Calculus**: Every evaluation separates **Definition (`AnalysisUnit`)**, **Business Clock (`τ`)**, and **Data Vintage (`ν`)**. Time inside a graph is always explicitly typed as clock-relative (`f(τ)`), event-relative (`g(t0)` with native right-censoring detection against `τ`), or absolute/parameterized (`c` / `θ`). Any single-clock unit automatically vectorizes over a clock series.
4. **Code-as-documentation**: Plain-Chinese caliber narratives and certified-vs-derived diffs are compiled deterministically from the type-checked DAG and runtime metadata.

## 2. Package Architecture

Location: `packages/kernel` (`@pa/kernel`), added to root `package.json` `workspaces`.

Module layout (ASCII `snake_case`, pure TypeScript, strict ESM with `.ts` relative imports matching `tsconfig.base.json`):

```
packages/kernel/
  package.json
  tsconfig.json
  src/
    index.ts              # Public barrel exports
    types.ts              # Semantic types, governance types, diagnostics, viewer context
    catalog.ts            # Source ontology, column metadata, publication vintage & watermarks
    temporal.ts           # TimeExpr ADT, ClockSpec expansion, horizon/right-censoring rules, 3 pins & drift
    ir.ts                 # AnalysisUnit, GraphNode (11 operators), Expr AST, Zod schemas
    type_checker.ts       # Static type & governance verifier (all 6 axioms) -> CheckedGraph
    lifecycle.ts          # Registry, unfold, fork (graph patches), crystallize, diffUnits
    wording.ts            # Shared text core: precedence-aware phrases and the expert/reader `Voice`
    caliber.ts            # Structured caliber of a CheckedGraph: formula terms, time windows, filters, tracking, gates
    caliber_text.ts       # Reader voice; renders the structured caliber into `CaliberCard`
    narrator.ts           # Expert step narrative (`narrateGraph`) & diff summary
    compiler.ts           # CheckedGraph -> safe parameterized DuckDB SQL + output gate metadata
    executor.ts           # DuckDB execution via @duckdb/node-api, session salt, k-anonymity gate, audit record
  tests/
    fixture.ts            # Deterministic synthetic Parquet/DuckDB fixture (multi-entity, transfers, promotions, org tree, offers, eNPS)
    temporal.test.ts      # Clock projections, vectorized series, year-end HC without duplication, right-censoring, 3 pins + drift
    governance.test.ts    # All 6 axioms: positive & negative security/type-rejection proofs
    lifecycle.test.ts     # Crystallize, unfold, fork, structural diff, Chinese narration
    scenarios.test.ts     # End-to-end execution of 5 benchmark scenarios + parity checks against independent reference SQL
```

Dependencies: `zod` (`4.6.7`), `@duckdb/node-api` (`2.0.1-r.1`). No dependency on `@pa/semantic` or `@pa/server`.

## 3. Data Ontology (`catalog.ts`)

A `Catalog` declares data sources by semantic role, never by hard-coded business-specific tables:

| `role` | Meaning | Required semantics |
| --- | --- | --- |
| `entity_state` | Periodic state snapshot of an entity (e.g., monthly staff snapshot) | `entity`, `entity_key`, `time_column`, `org_scope` |
| `entity_event` | Point-in-time entity lifecycle event (e.g., promotion, hire, leave) | `entity`, `entity_key`, `time_column`, `org_scope` |
| `entity_survival` | Global desensitized entity existence/status stream for transfer-safe retention | `entity`, `entity_key`, `time_column`; **must NOT expose other-org attributes**; **forbidden as standalone root scan without an RLS-scoped cohort join** |
| `org_aggregate` | Organization-level non-person fact (e.g., headcount plan, reporting tree) | `time_column`, `org_scope` (no person `entity_key`) |
| `anonymous_survey` | Anonymous survey responses (e.g., eNPS / pulse) | `anonymous_key`, `time_column`, `org_scope` (no person `entity_key`), `privacy_tier: "strict_anonymous"` |
| `process_event` | Multi-stage workflow/pipeline record (e.g., recruitment offers) | `process_key`, optional `entity_key`, `time_column`, `org_scope` |

Each `SourceSpec` declares:
- `id: string`, `title: string`, `role: SourceRole`, `table_ref: string` (Parquet path or DuckDB view/table name)
- `privacy_tier: "governed_business" | "strict_anonymous"`
- `time_column: string`, `time_grain: "day" | "month" | "wave" | "year"`
- `org_scope?: { org_column: string; dept_id_column?: string; dept_path_column?: string; context_label: string }`
- `default_predicate?: Expr` (baseline inclusion rule owned by the source, e.g., regular employees only, auto-injected at Scan and rendered in narrative)
- `safe_slice_dimensions?: string[]` (required when `privacy_tier === "strict_anonymous"`)
- `k_anonymity?: number` (minimum distinct entity/anonymous count before aggregate cells are shown)
- `sensitivity?: string[]` (e.g., `["restricted_perf"]`)
- `columns: Record<string, ColumnSpec>`

Each `ColumnSpec` declares:
- `scalar: "string" | "number" | "boolean" | "date" | "timestamp"`
- `title: string`
- `identity?: { entity: string; class: "entity_key" | "anonymous_key" }`
- `pii?: boolean` (stripped at Scan boundary if viewer lacks `pii_drilldown`)
- `quantity?: "stock" | "flow" | "rate" | "duration" | "attribute"`
- `sensitivity?: string[]`

`PublicationManifest`:
- `vintage: string` (immutable version ID, e.g., `20261210T100131Z`)
- `published_at: string`
- `watermarks: Record<string, string>` (per-source `available_through`, `YYYY-MM-DD` or `YYYY-MM`)

## 4. Temporal Binding Calculus (`temporal.ts`)

### 4.1 `TimeExpr` ADT

Every temporal reference inside a graph is explicitly one of 3 kinds:

1. **Clock-Relative (`clock_rel`)** — pure projection `f(τ)` of observation clock `τ`:
   - `{ kind: "clock" }` (`τ`)
   - `{ kind: "start_of_year", of: TimeExpr }`
   - `{ kind: "end_of_year", of: TimeExpr }`
   - `{ kind: "start_of_month", of: TimeExpr }`
   - `{ kind: "end_of_month", of: TimeExpr }`
   - `{ kind: "shift", of: TimeExpr, amount: number, unit: "day" | "month" | "year" }`
2. **Event-Relative (`event_rel`)** — anchored to each record's intrinsic event timestamp `t0`:
   - `{ kind: "event_col", column: string }`
   - `{ kind: "shift_event", of: EventTimeExpr, amount: number, unit: "day" | "month" | "year" }`
3. **Absolute / Parameterized (`absolute` / `param`)**:
   - `{ kind: "literal_date", value: string }` (`YYYY-MM-DD`)
   - `{ kind: "literal_month", value: string }` (`YYYY-MM`)
   - `{ kind: "literal_year", value: number }`
   - `{ kind: "param_ref", param: string }`

### 4.2 `TimeBinding` on `scan`

- `{ mode: "at", point: TimeExpr }` — exact month/date match (`end_of_year(τ)` solves year-end HC without duplicating rows)
- `{ mode: "during", from: TimeExpr, to: TimeExpr }` — inclusive interval `[from, to]` (e.g., YTD `[start_of_year(τ), τ]`, prior year `[start_of_year(shift(τ, -1, 'year')), end_of_year(shift(τ, -1, 'year'))]`)
- `{ mode: "latest_on_or_before", point: TimeExpr }` — latest available observation wave/snapshot `<= point` (handles irregular survey waves and asynchronous watermarks cleanly)
- `{ mode: "all_history" }` — unfiltered time range (used for event histories combined via downstream `join` / `window` / `filter`)

### 4.3 `ClockSpec` & Vectorized Evaluation

- `{ kind: "point", at: string }` (`YYYY-MM` or `YYYY-MM-DD`)
- `{ kind: "latest" }` (resolves to primary anchor watermark in `PublicationManifest`)
- `{ kind: "series", points: string[] }`
- `{ kind: "range", from: string, to: string, grain: "month" | "quarter" | "year" }`

When a `ClockSpec` resolves to >1 clock points, the compiler automatically binds a synthetic `__clock_points(__clock_point DATE, __clock_label VARCHAR)` CTE and evaluates every clock-relative scan/projection per `__clock_point`, automatically carrying `__clock_point` / `__clock_label` through joins, windows, and aggregates.

### 4.4 Native Right-Censoring (`horizon_guard`)

An operator/step evaluating an event-relative horizon (e.g., retention at `t0 + 18 months`) declares:

```ts
interface HorizonGuard {
  anchor_col: string; // e.g. "promotion_date"
  amount: number;     // e.g. 18
  unit: "day" | "month" | "year";
  policy: "exclude_immature" | "flag_immature";
  flag_column?: string; // default "__is_mature"
}
```

The compiler compares `anchor_col + INTERVAL (amount unit)` against `LEAST(clock_end_date, target_source_watermark)`:
- Under `exclude_immature`, immature rows are excluded from the main relation AND counted into `executionMeta.censored_counts` so the narrator explicitly outputs: `"已自动排除观测期未满 18 个月的 N 条未成熟样本"`.
- Under `flag_immature`, rows remain and receive boolean `flag_column`.

### 4.5 Three Independent Pins & Drift Detection

```ts
interface SavedArtifactSpec {
  id: string;
  title: string;
  logic_pin: { mode: "follow"; unit_id: string } | { mode: "pinned"; unit_id: string; version: string };
  vintage_pin: { mode: "latest" } | { mode: "pinned"; vintage: string };
  clock_pin:
    | { mode: "relative"; spec: { kind: "latest" } | { kind: "trailing"; count: number; unit: "month" | "year" } }
    | { mode: "fixed"; spec: ClockSpec };
  params: Record<string, unknown>;
}
```

`checkArtifactDrift(artifact, registry, manifest)` returns structured drift status for `logic` (including semantic diff between pinned and latest versions) and `vintage` independently, never conflating clock changes with logic/vintage drift.

## 5. Unified Analytical Graph IR (`ir.ts`)

```ts
interface AnalysisUnit {
  id: string;
  title: string;
  description?: string;
  version: string;
  status: "draft" | "derived" | "certified";
  space: "personal" | "project" | "certified";
  params: ParamDef[];
  nodes: GraphNode[];
  output: string; // terminal node id
  lineage?: {
    parent_id: string;
    parent_version: string;
    patch_summary?: string[];
  };
  assertions?: RegressionAssertion[];
}
```

### 12 Orthogonal Graph Nodes

Every node has `id: string` and optional `label?: string` (used by narrator):

1. `scan`: `{ op: "scan", source: string, time: TimeBinding, alias_org_context?: string }`
2. `call`: `{ op: "call", unit_id: string, version?: string, args: Record<string, Expr | TimeExpr> }`
3. `filter`: `{ op: "filter", input: string, predicate: Expr }`
4. `select`: `{ op: "select", input: string, columns: { column: string, as?: string, title?: string }[] }` (explicit column projection & renaming; preserves internal clock/support columns and relation-level governance taints)
5. `derive`: `{ op: "derive", input: string, columns: Record<string, { expr: Expr; title?: string; quantity?: QuantityKind }> }`
6. `dedupe`: `{ op: "dedupe", input: string, partition_by: string[], order_by: OrderSpec[], keep: "first" | "last" }`
7. `join`: `{ op: "join", left: string, right: string, join_type: "inner" | "left" | "semi" | "anti", on: JoinKeyPair[], right_prefix?: string, org_attribution?: { mode: "left" | "right" | "explicit"; org_column?: string; context_label?: string }, horizon_guard?: HorizonGuard }`
8. `window`: `{ op: "window", input: string, partition_by: string[], order_by: OrderSpec[], functions: Record<string, WindowExpr> }`
9. `aggregate`: `{ op: "aggregate", input: string, group_by: string[], measures: Record<string, MeasureSpec> }`
10. `union`: `{ op: "union", inputs: string[], mode: "all" | "distinct" }`
11. `sort_limit`: `{ op: "sort_limit", input: string, order_by: OrderSpec[], limit?: number }`
12. `transform_plugin`: `{ op: "transform_plugin", input: string, plugin_id: string, config?: Record<string, unknown>, output_schema: Record<string, ColumnSpec> }` (Phase 2 extension slot: type-checked and taint-propagated now; delegates to registered host pure function if present, else fails cleanly with `PLUGIN_NOT_REGISTERED`).

`MeasureSpec`:
- `op`: `"count" | "count_distinct" | "sum" | "avg" | "min" | "max" | "quantile" | "corr" | "safe_ratio"`
- `column?: string`, `column_b?: string` (for `corr` / `safe_ratio`), `quantile?: number` (0..1)
- `where?: Expr` (conditional aggregate `FILTER (WHERE ...)`)
- `numerator?: MeasureSpec`, `denominator?: MeasureSpec` (for `safe_ratio`, compiled with `NULLIF(den, 0)`)
- `title?: string`, `quantity?: QuantityKind`

`Expr` AST supports literals, column refs, param refs, binary ops (`+`, `-`, `*`, `/`, `safe_div`, `eq`, `neq`, `gt`, `gte`, `lt`, `lte`, `and`, `or`), unary (`not`, `is_null`, `is_not_null`), `in_set`, `contains`, `case_when`, `coalesce`, `date_diff` (`day` | `month` | `year`), `date_trunc`, `extract` (`year` | `month`), `time_eval` (evaluates a `TimeExpr` to a SQL date).

## 6. Governance as a Static Type System (`type_checker.ts`)

Input: `(unit, catalog, registry, viewer, clockSpec, manifest)`.
Output: `{ ok: true, checked: CheckedGraph }` or `{ ok: false, diagnostics: KernelDiagnostic[] }` (every diagnostic has `code`, `node_id`, `message` in actionable Chinese, and `suggestion`).

### Viewer Context

```ts
interface ViewerContext {
  viewer_id: string;
  // CNF org authorization: a row must pass every clause, a clause admits a row through any of its
  // grants. [] is unrestricted; a clause with no grant admits no row.
  org_clauses: {
    orgs: string[];         // organization names
    dept_ids: string[];     // department ids, matched as whole "/id/" segments of the row's path
    dept_paths?: string[];  // canonical "/id1/id2/" subtree prefixes
  }[];
  capabilities: {
    pii_drilldown: boolean;
    sensitivities: string[];        // granted sensitivity domains
  };
}
```

### The 6 Non-Negotiable Static Axioms

1. **Identity & Pseudonym Soundness (`IDENTITY_LEAK_FORBIDDEN`, `PII_UNAUTHORIZED`)**:
   - When `viewer.capabilities.pii_drilldown` is `false`:
     - All `pii: true` columns are physically absent from `scan` output; referencing them raises `PII_UNAUTHORIZED`.
     - All `entity_key` columns belonging to a person entity (declared `person_entity: true`; a catalog that omits the field reads `employee`, and only `employee`, as a person) are automatically typed as `join_only_pseudonym`.
     - `join_only_pseudonym` is allowed in `join.on`, `dedupe.partition_by`, `window.partition_by`, `count_distinct(...)`, and `is_null` / `is_not_null` checks — **never** in final output columns, final `group_by`, or `sort_limit` on output! Attempting to expose it fails compile with `IDENTITY_LEAK_FORBIDDEN`.
2. **Anonymous Domain Physical Isolation (`ANONYMOUS_ENTITY_JOIN_FORBIDDEN`)**:
   - Any `join.on` pairing an `anonymous_key` with an `entity_key` or `join_only_pseudonym` (or mismatched entity kinds) fails compile with `ANONYMOUS_ENTITY_JOIN_FORBIDDEN`.
   - Joining an anonymous source with a business source on a shared non-personal entity key (e.g., `department_id` or `organization_name`) succeeds cleanly.
3. **Two-Tier Anti-Differencing (`STRICT_ANONYMOUS_FILTER_FORBIDDEN`, `STRICT_ANONYMOUS_GROUP_FORBIDDEN`)**:
   - On any node whose direct or upstream lineage is `privacy_tier === "strict_anonymous"`:
     - `filter` may ONLY use `eq` or `in_set` (combined with `and`) on columns listed in `safe_slice_dimensions` (plus time filters). `not`, `neq`, `or` over unsafe predicates, or arbitrary columns fail with `STRICT_ANONYMOUS_FILTER_FORBIDDEN`.
     - `aggregate.group_by` may only reference `safe_slice_dimensions` (and `__clock_label` / wave columns); otherwise `STRICT_ANONYMOUS_GROUP_FORBIDDEN`.
4. **Dual-Layer Transfer-Safe Organization RLS (`SURVIVAL_REQUIRES_SCOPED_ANCHOR`)**:
   - `entity_state`, `entity_event`, `org_aggregate`, `anonymous_survey`, and `process_event` scans receive mandatory viewer org-scope filtering at the Scan boundary (one parenthesized disjunction per `org_clauses` entry, joined by `AND`), unless `org_clauses` is empty.
   - `entity_survival` scans receive **NO** org filter (so transferred employees' company-wide survival status remains accurate), MUST contain zero other-org/sensitive columns, and **MUST** only appear as the `right` side of a `left` or `semi` join whose `left` input is already `org_scoped === true`! Attempting to scan `entity_survival` standalone or as an unscoped root fails compile with `SURVIVAL_REQUIRES_SCOPED_ANCHOR`.
5. **Multi-Temporal Org Attribution Conflict (`ORG_ATTRIBUTION_AMBIGUOUS`)**:
   - When a `join` combines two branches that BOTH carry distinct non-null `org_context` labels (e.g., `promotion_2025` vs `snapshot_current`), the `join` node **MUST** specify `org_attribution` (`left`, `right`, or `explicit`). Omitting it fails compile with `ORG_ATTRIBUTION_AMBIGUOUS`, explicitly guiding the user/agent to declare which point-in-time organization governs attribution.
6. **Sensitivity Taint, k-Anonymity Propagation & Quantity Additivity (`SENSITIVITY_UNAUTHORIZED`, `ADDITIVITY_VIOLATION`)**:
   - `sensitivity` sets and `max(k_anonymity)` propagate monotonically through `filter`, `derive`, `dedupe`, `join`, `window`, `aggregate`, `union`, `sort_limit`, `call`, and `transform_plugin`.
   - If the output node's `sensitivity` set contains any tag not in `viewer.capabilities.sensitivities`, compile fails with `SENSITIVITY_UNAUTHORIZED`.
   - If an `aggregate` node has `k_anonymity > 0` in its lineage, masking is materialized at aggregate exit: each measure gets a boolean `__k_sup_<node>_<idx>` flag (`COUNT(DISTINCT support_key) FILTER (measure predicates) < k`, or inherited from upstream flags when the input is already cohort-level) and the measure value is nulled in SQL. Flags propagate through every downstream operator, cannot be referenced by the IR, and the executor reports flagged cells as `null` + `suppressed: true` without exposing the flags (see `docs/kernel_tcb_closure_spec.md`).
   - Quantity additivity:
     - `sum` on a `stock` column across multi-period scans (e.g., `during` spanning >1 month without deduplicating to a single snapshot) fails with `ADDITIVITY_VIOLATION`.
     - `avg` or `sum` on a `rate` column fails with `ADDITIVITY_VIOLATION` (suggesting recomputing via `safe_ratio`).

## 7. Lifecycle, Conversion & Diff (`lifecycle.ts`)

1. **`UnitRegistry`**:
   - Stores versioned `AnalysisUnit`s separated by `space` (`personal` | `project` | `certified`).
   - Default discovery (`listCertified()`) only exposes `certified` units; `personal`/`project` units stay isolated from global certified discovery.
2. **`crystallize(draftUnit, options)`**:
   - Lifts specified literal values inside nodes into typed `ParamDef`s (`lift_params`), seals `status: "certified"`, `space: "certified"`, assigns `version`, attaches `assertions`, and validates that the unit type-checks cleanly under sample parameter bindings. Zero manual rewrite.
3. **`unfold(unit, registry)`**:
   - Recursively expands `call` nodes into their underlying white-box nodes (namespaced deterministically to prevent ID collisions, substituting `args` for `param_ref`s).
4. **`fork(parentId, patch, registry, options)`**:
   - Loads certified parent, unfolds its root if needed, applies structured `GraphPatch[]` (`insert_filter`, `insert_semi_join`, `insert_derive`, `replace_param`, `set_group_by`, `set_org_attribution`, `add_measure`), produces a new `AnalysisUnit` with `status: "derived"`, `space: options.space ?? "personal"`, and `lineage: { parent_id, parent_version }`.
5. **`diffUnits(baseUnit, derivedUnit, registry)`**:
   - Unfolds both units to canonical form and computes structured `UnitDiffEntry[]` (added/removed/modified filters, joins, measures, group_by, org_attribution, params, time bindings), plus a concise Chinese diff summary:
     `基于《YTD主动离职率 v1》派生 · 仅变更 1 处：+ 新增限定条件 ...（其余 N 步口径与官方完全一致）`.

## 8. SQL Compiler, Safe Executor & Narrator (`compiler.ts`, `executor.ts`, `narrator.ts`)

- **SQL Safety**: All identifiers validated/quoted; all string/date literals safely escaped or bound; zero raw user SQL strings accepted anywhere in the IR.
- **Session Pseudonymization**: Every `executeUnit()` invocation generates a fresh random 256-bit `sessionSalt` via `crypto.randomBytes(32).toString("hex")`. In DuckDB SQL, person `entity_key` columns are projected at Scan as `sha256('<salt>:' || CAST(col AS VARCHAR))` whenever `!viewer.capabilities.pii_drilldown` — deterministic across ALL scans within the same query so multi-table joins match 100%, completely unlinkable across sessions and non-reversible.
- **Output Gate**:
  - Verifies no `join_only_pseudonym` column exists in returned columns;
  - Enforces `k_anonymity` cell masking (`value: null, suppressed: true`) and strips internal `__k_sup_*` flag columns;
  - Records structured `AuditRecord` (`audit_id`, `viewer_id`, `unit_id`, `unit_status`, `vintage`, `effective_watermarks`, `clock_points`, `censored_counts`, `suppressed_cell_count`, `executed_at`).
- **Narrator (`narrateGraph`)**:
  - Deterministically compiles `CheckedGraph` + `ExecutionMeta` into `NarrativeReport`:
    - `trust_badge`: `"certified" | "derived" | "draft"`
    - `diff_from_certified?: string` (if `derived`)
    - `effective_dates: Record<string, string>`
    - `steps: string[]` (ordered plain-Chinese caliber steps: data sources + default inclusion rules, cohort/filters, temporal projections, joins + org attribution, right-censoring exclusions, aggregations, privacy/k-anonymity protections).
    - `caliber: CaliberCard`: `caliber.ts` derives the structured caliber (formula `Term` trees with lineage through calls, joins, survival attachments and windows; time windows; `population` / `result` filter stages; tracking; gates) and `caliber_text.ts` words it in the reader voice. Arithmetic keeps its grouping when an upstream formula is substituted into a product or quotient.
    - Entity nouns come from the catalog's optional top-level `entity_labels` (`employee: 员工`): a distinct count of a subject key reads 「员工人数」 for a person entity and 「<称谓>数」 otherwise; without a label it reads 「<列名>去重数」. `entity_labels` sits outside `SourceSpec`, so logic digests do not depend on it.

## 9. Acceptance Verification Matrix

Synthetic fixture tests (`packages/kernel/tests/`) MUST execute against real DuckDB (`@duckdb/node-api`) and prove:

1. **Year-End Headcount Fulfillment without ETL duplication**: Single unit using `headcount_plan.at(end_of_year(τ))` + `snapshot.at(τ)` evaluated across a 12-month `ClockSpec` range produces exact monthly fulfillment progress against Dec plan.
2. **Last-Year Promoted Cohort Retention + Dual-Layer Transfer-Safe RLS + Right-Censoring**:
   - Dept A manager (restricted to Dept A) sees exact split: `retained_in_dept_a` / `transferred_active_elsewhere` / `left_company` — matching company truth while failing compile if attempting to read Dept B attributes.
   - 18-month post-promotion retention automatically excludes immature promotions (`promotion_date + 18m > τ`) and reports exact `censored_count` in metadata & Chinese narrative.
3. **Org Span of Control & Depth + Legal Dept-Level eNPS Join + Illegal Person-Level Survey Join**:
   - Computing direct span of control and max depth from reporting relations and joining `anonymous_survey` on `department_id` succeeds with automatic k-anonymity cell suppression (`count < 5`).
   - Attempting to join `anonymous_survey` on employee key fails compile with `ANONYMOUS_ENTITY_JOIN_FORBIDDEN`.
   - Attempting a `neq` / `not` filter on `anonymous_survey` fails compile with `STRICT_ANONYMOUS_FILTER_FORBIDDEN`.
4. **Hiring Process Funnel (Multi-stage cycle time & acceptance rate)**:
   - Computes median approval-to-send & send-to-accept days (`quantile`) and acceptance/hire conversion rates, auto-vectorized across clock range.
5. **Bi-Directional Conversion (`Unfold / Fork + Diff` & `Crystallize`)**:
   - Certified `ytd_voluntary_turnover_rate` forked to restrict cohort to promoted employees produces `derived` status, exact numerical match to independent SQL, and exact 1-change Chinese Diff summary.
   - Draft promoted-retention unit crystallized with lifted `promo_year` param becomes a certified unit callable via `call` node from another graph.
6. **Negative Governance Proofs**:
   - Exposing `join_only_pseudonym` in output → `IDENTITY_LEAK_FORBIDDEN`.
   - Referencing `employee_name` without `pii_drilldown` → `PII_UNAUTHORIZED`.
   - Standalone `entity_survival` scan → `SURVIVAL_REQUIRES_SCOPED_ANCHOR`.
   - Joining two org-scoped branches without `org_attribution` → `ORG_ATTRIBUTION_AMBIGUOUS`.
   - Reading restricted performance without capability → `SENSITIVITY_UNAUTHORIZED`.
   - Summing `stock` across multi-month `during` or averaging `rate` → `ADDITIVITY_VIOLATION`.
   - Three independent pins + `checkArtifactDrift` detecting logic drift and vintage drift separately.
