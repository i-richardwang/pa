# PA Next Phase 2A Specification — Strict-Op Hybrid Protocol, Server Runtime, MCP Surface & Crystal-Box ResultCard

## 1. Purpose & Scope

Phase 1 delivered the typed analytical graph micro-kernel [`@pa/kernel`](./kernel_v3_spec.md) (12 orthogonal operators, 6 static governance axioms, temporal binding calculus, bi-directional `crystallize` ↔ `fork + Diff`, deterministic Chinese narration, and DuckDB execution).

Phase 2A turns `@pa/kernel` into an end-to-end governed service consumable by external/embedded AI agents (via MCP) and human users (via Crystal-Box ResultCard):

- **Milestone 2A.1 (`@pa/kernel` Protocol Layer)**: Production Strict-Op Hybrid parser/formatter, browser-safe `@pa/kernel/protocol` subpath export, and the three-layer decoupled `v3_universal` workspace instruction generator.
- **Milestone 2A.2 (`@pa/server` + `@pa/result-view` + `@pa/web` Widgets)**: Additive SQLite persistence (`0007_kernel_v3.sql`), catalog/snapshot loader, `Principal` → `ViewerContext` adapter, controlled `inspect_records` cell drilldown, 5 atomic MCP tools + `show_crystal_card` MCP App, and the upgraded `CrystalBoxCard` component & widget.

Coexistence invariant: Phase 2A adds clean PA Next modules without modifying or breaking existing PA v2 tests or routes; full metric/console cutover happens in Phase 2B.

---

## 2. Milestone 2A.1 — Strict-Op Hybrid Protocol & `@pa/kernel/protocol`

### 2.1 Why Strict-Op Hybrid (Empirical Contract)

- Operator skeletons (`scan`, `call`, `filter`, `select`, `derive`, `dedupe`, `join` / `left_join` / `inner_join` / `semi_join` / `anti_join`, `window`, `aggregate`, `union`, `sort_limit`, `transform_plugin`) remain **strict structured JSON objects** so MCP JSON Schema validation, Web UI capsules, and `fork` patches map 1:1 with zero syntax ambiguity.
- Only **3 pure leaf slots** accept concise SQL single-line strings (losslessly parsed into and formatted from `Expr` / `TimeExpr` / `TimeBinding` ASTs):
  1. Boolean predicates: `filter.where`, `measure.where`, `insert_filter.where`
  2. Row formulas: `derive.cols.<name>`, `insert_derive.cols.<name>`
  3. Temporal expressions & scan bindings: `scan.time` (canonical unified string `"at(clock)"` | `"during(2025, 2025)"` | `"latest_on_or_before(clock)"` | `"all_history"`) and `call.args` time strings.

### 2.2 Diagnostic Code Addition (`packages/kernel/src/types.ts`)

Add `"SYNTAX_ERROR"` to `DIAGNOSTIC_CODES`. Every parser/hybrid syntax failure raises `KernelError` with code `"SYNTAX_ERROR"`, `node_id` (step id or `""`), an actionable Chinese `message` including character offset when applicable, and a concrete `suggestion`.

### 2.3 Leaf SQL Expression & Time Parser/Formatter (`packages/kernel/src/expr_parser.ts`)

Pure TypeScript, zero Node/DuckDB imports:

- `parseExpr(src: string, nodeId?: string): Expr`
- `formatExpr(expr: Expr): string`
- `parseTimeExpr(src: string | number, nodeId?: string): TimeExpr`
- `formatTimeExpr(expr: TimeExpr): string`
- `parseTimeBinding(raw: unknown, nodeId?: string): TimeBinding`
- `formatTimeBinding(binding: TimeBinding): string`

Supported leaf syntax:

- **Literals**: integers/decimals, single-quoted strings (`''` SQL escape and `\'` escape; `'YYYY-MM-DD'` sets `scalar: "date"`), `DATE 'YYYY-MM-DD'`, `TRUE`, `FALSE`, `NULL`.
- **Identifiers & params**: lowercase `snake_case` columns; `param(name)` or `param('name')` → `{ kind: "param", name }` (or `{ kind: "param_ref", param: name }` in time context).
- **Precedence (low → high)**:
  1. `OR`
  2. `AND`
  3. `NOT`
  4. Comparisons: `=` / `==`, `!=` / `<>`, `<`, `<=`, `>`, `>=`, `IS NULL`, `IS NOT NULL`, `IN (...)` / `IN [...]`, `NOT IN (...)`, `BETWEEN a AND b` (desugars to `x >= a AND x <= b`)
  5. Additive: `+`, `-`, plus interval shift sugar `col + 18 month`, `col - INTERVAL 1 year` (unit accepts singular/plural `day(s)` / `month(s)` / `year(s)`)
  6. Multiplicative: `*`, `/` (always parses to `safe_div` for zero-division safety)
  7. Unary: `-x`, `+x`
  8. Primary: `(...)`, `CASE WHEN ... THEN ... [ELSE ...] END`, function calls
- **Functions**: `safe_div(a, b)`, `coalesce(a, ...)`, `contains(a, b)`, `date_diff(unit, from, to)`, `date_trunc('month'|'year', arg)`, `extract('year'|'month', arg)`, `year(arg)`, `month(arg)`, `clock`, `start_of_year(t)`, `end_of_year(t)`, `start_of_month(t)`, `end_of_month(t)`, `shift(t, n, unit)`, `shift_event(t, n, unit)`, `param(name)`.
- **Unified `TimeBinding` strings**:
  - `"all_history"` → `{ mode: "all_history" }`
  - `"at(<time>)"` → `{ mode: "at", point }`
  - `"during(<from>, <to>)"` → `{ mode: "during", from, to }`
  - `"latest_on_or_before(<time>)"` → `{ mode: "latest_on_or_before", point }`
- **Error hygiene**: Unrecognized functions (especially aggregate/window functions like `sum`/`count`/`lag` placed inside `derive`/`where`) produce a clear Chinese `SYNTAX_ERROR` directing the caller to `aggregate` or `window`.

### 2.4 Strict-Op Hybrid Compiler & Lossless Formatter (`packages/kernel/src/hybrid.ts`)

Pure TypeScript, zero Node/DuckDB imports:

- `unwrapJsonInput(raw: unknown, fieldName: string): unknown` — defensive ingress unwrap: if `typeof raw === "string"`, attempts `JSON.parse(raw)` and throws `KernelError(SYNTAX_ERROR)` with helpful Chinese message if invalid JSON.
- `compileHybridUnit(input: unknown): AnalysisUnit`:
  - Applies `unwrapJsonInput`.
  - Accepts BOTH Strict-Op Hybrid (`{ id?, title?, description?, version?, status?, space?, params?, steps: HybridStep[], output?, lineage?, assertions? }`) AND canonical raw `AnalysisUnit` (`{ nodes: GraphNode[], ... }`).
  - Defaults `output` to the last step's `id` when omitted, `id` to `"draft_query"`, `title` to `"探索分析"`, `version` to `"1"`, `status` to `"draft"`, `space` to `"personal"`, `params` to `[]`.
  - **Unified `scan` time binding**: prefers canonical `time: "at(clock)" | "during(2025, 2025)" | "latest_on_or_before(clock)" | "all_history"` (or raw `TimeBinding` object), and also accepts shorthand aliases `at`, `during: [from, to]`, `latest_on_or_before` for robustness.
  - **Operator shorthands** (all also accept canonical IR field names as aliases):
    - `filter`: `from` / `input`, `where` / `predicate` (string or `Expr`)
    - `select`: `from` / `input`, `cols` / `columns` (array of `"col"`, `"col as alias"`, or `SelectItem`)
    - `derive`: `from` / `input`, `cols` / `columns` (record of SQL string or `{ expr: string | Expr, title?, quantity? }`)
    - `dedupe`: `from` / `input`, `by` / `partition_by`, `order` / `order_by` (`"col asc|desc"` or `OrderSpec`), `keep?`
    - `join` | `left_join` | `inner_join` | `semi_join` | `anti_join`: `left`, `right`, `on` (`"col"`, `"l = r"`, or `JoinKeyPair`; `[]` allowed for scalar cross-join), `right_prefix` / `prefix`, `org_attribution` (`"left"` | `"right"` | `OrgAttribution`), `horizon_guard` (`HorizonGuard` or `{ anchor_col, window: "18 month", policy?, flag_column? }`)
    - `window`: `from` / `input`, `by` / `partition_by`, `order` / `order_by`, `functions` (strict `WindowExpr` objects; string values fail with actionable `SYNTAX_ERROR`)
    - `aggregate`: `from` / `input`, `by` / `group_by` (defaults to `[]`), `measures` (strict `HybridMeasure` objects whose `where` accepts SQL string or `Expr`; raw arithmetic strings fail with actionable `SYNTAX_ERROR`)
    - `call`: `unit_id`, `version?`, `args` (scalar literals, date/month strings, time expression strings, or raw `Expr`/`TimeExpr`)
    - `union`: `inputs`, `mode?` (defaults to `"all"`)
    - `sort_limit`: `from` / `input`, `order` / `order_by`, `limit?`
    - `transform_plugin`: `from` / `input`, `plugin_id`, `config?`, `output_schema`
  - Runs `validateUnit()` before returning so every returned `AnalysisUnit` is schema-valid and acyclic.
- `compileHybridPatches(rawPatches: unknown): GraphPatch[]`:
  - Applies `unwrapJsonInput`.
  - Supports all 7 `GraphPatch` kinds (`insert_filter`, `insert_semi_join` with `right_steps` or `right_nodes`, `insert_derive`, `replace_param`, `set_group_by`, `set_org_attribution`, `add_measure`).
- `formatHybridUnit(unit: AnalysisUnit): HybridUnit`:
  - Lossless inverse conversion from any `AnalysisUnit` back to canonical Strict-Op Hybrid (always emits unified `scan.time` string, string `where`/`derive.cols`, `left_join`/`inner_join`/`semi_join`/`anti_join`, concise `select.cols`, `order: ["col desc"]`).
  - Round-trip invariant: `compileHybridUnit(formatHybridUnit(unit))` must validate and produce identical DuckDB execution results across all 12 operators.

### 2.5 Universal Three-Layer Instruction Builder (`packages/kernel/src/instructions.ts`)

Implements the empirically verified `v3_universal` prompt architecture (zero dataset-specific patches):

- `buildWorkspaceInstructions(input: { catalog: Catalog; certified_units: AnalysisUnit[]; viewer: ViewerContext; watermarks: Record<string, string> }): string`
- **Layer 1 (Protocol Syntax)**: Strict-Op Hybrid with unified `scan.time`, all 11 AI-authorable operators, all 7 `fork` patch shapes, and 2 abstract dataset-agnostic structural patterns.
- **Layer 2 (Kernel Axioms & Safety Rules)**: Observation clock & vectorization, `horizon_guard`, `derive` immutability, viewer RLS & global survival anchoring, identity/PII, strict anonymous anti-differencing, multi-org attribution, additivity, sensitivity, and the **explicit refusal discipline**:
  > When a user request fundamentally violates governance or authorization with no legal exact fulfillment, refuse clearly and list every blocker plus safe alternative suggestions—do NOT auto-execute an unrequested downgraded query without user confirmation.
- **Layer 3 (Viewer-Authorized Runtime Metadata)**: Objective summary of each catalog source (role, time column/grain, watermark, default filter, org context, k-anonymity, safe_slice_dimensions, column types/sensitivities, marking withheld PII columns as unavailable when `!viewer.capabilities.pii_drilldown`) and each certified unit (id, version, title, description, params, output node, internal node ids for `fork`).

### 2.6 Browser-Safe Subpath Export (`packages/kernel/src/protocol.ts`)

- Add `"./protocol"` export to `packages/kernel/package.json` pointing to `./src/protocol.ts` (dist `./dist/protocol.js`).
- Re-exports all pure modules (`types`, `catalog`, `temporal`, `ir`, `type_checker`, `lifecycle`, `narrator`, `expr_parser`, `hybrid`, `instructions`) plus the `CrystalBoxPayload` type and `CrystalBoxPayloadSchema` Zod contract:
  ```ts
  export type TrustBadge = "certified" | "derived" | "draft";

  export interface CrystalBoxPayload {
    run_id: string;
    trust_badge: TrustBadge;
    unit_id: string;
    unit_version: string;
    title: string;
    description?: string;
    clock: ClockSpec;
    publication_version: string;
    effective_watermarks: Record<string, string>;
    columns: OutputColumn[];
    rows: KernelRow[];
    meta: ExecutionMeta;
    narrative: NarrativeReport;
    diff?: DiffSummary;
    hybrid_unit: HybridUnit;
    params: Record<string, unknown>;
    param_defs: ParamDef[];
    can_drilldown: boolean;
    explore_url?: string;
  }
  ```
- **Invariant**: `packages/kernel/src/protocol.ts` and its transitive imports MUST NOT import `@duckdb/node-api` or any `node:*` builtin (verified by automated test).
- Update `scripts/check_frontend_architecture.ts` to allow `@pa/kernel/protocol` in browser layers (`lib`, `ui/*`, `features`, `routes`, `widgets`) while continuing to forbid `@pa/kernel` root in browser layers.

---

## 3. Milestone 2A.2 — Server Runtime, Persistence, Controlled Drilldown, MCP Surface & Crystal-Box UI

### 3.1 SQLite Migration (`server/src/storage/migrations/0007_kernel_v3.sql`)

Strictly additive migration following `0006_explicit_sort_and_table_axes.sql`:

- `kernel_unit`:
  - `(id TEXT NOT NULL, version TEXT NOT NULL, space TEXT NOT NULL CHECK(space IN ('personal','project','certified')), status TEXT NOT NULL CHECK(status IN ('draft','derived','certified')), owner_id TEXT NOT NULL, title TEXT NOT NULL, description TEXT, parent_id TEXT, parent_version TEXT, unit_json TEXT NOT NULL CHECK(json_valid(unit_json)), assertions_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(assertions_json)), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(id, version))`
  - Index `(space, id, created_at DESC)` and `(owner_id, space, created_at DESC)`.
- `kernel_artifact`:
  - `(id TEXT PRIMARY KEY NOT NULL, owner_id TEXT NOT NULL, title TEXT NOT NULL, description TEXT, visibility TEXT NOT NULL DEFAULT 'private' CHECK(visibility IN ('private','shared')), logic_pin_json TEXT NOT NULL CHECK(json_valid(logic_pin_json)), vintage_pin_json TEXT NOT NULL CHECK(json_valid(vintage_pin_json)), clock_pin_json TEXT NOT NULL CHECK(json_valid(clock_pin_json)), archived_at TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`
  - Index `(owner_id, archived_at, updated_at DESC)` and `(visibility, archived_at, updated_at DESC)`.
- `kernel_run`:
  - `(id TEXT PRIMARY KEY NOT NULL, user_id TEXT NOT NULL, mode TEXT NOT NULL CHECK(mode IN ('certified','fork','compose')), trust_badge TEXT NOT NULL CHECK(trust_badge IN ('certified','derived','draft')), unit_id TEXT NOT NULL, unit_version TEXT NOT NULL, publication_version TEXT NOT NULL, unit_json TEXT NOT NULL CHECK(json_valid(unit_json)), clock_json TEXT NOT NULL CHECK(json_valid(clock_json)), params_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(params_json)), payload_json TEXT NOT NULL CHECK(json_valid(payload_json)), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, expires_at TEXT NOT NULL)`
  - Stores ONLY k-anonymized, pseudonym-free aggregated `CrystalBoxPayload` (never raw employee drilldown records).
  - Index `(user_id, created_at DESC)` and `(expires_at)`.
- `kernel_audit_log`:
  - `(id INTEGER PRIMARY KEY, user_id TEXT NOT NULL, action TEXT NOT NULL, run_id TEXT, unit_id TEXT, unit_version TEXT, publication_version TEXT, sensitivity_tags_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(sensitivity_tags_json)), suppressed_cell_count INTEGER NOT NULL DEFAULT 0, censored_count INTEGER NOT NULL DEFAULT 0, row_count INTEGER, outcome TEXT NOT NULL CHECK(outcome IN ('ok','error')), error_code TEXT, duration_ms INTEGER, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`
  - Zero caller prompt text, zero employee PII.

### 3.2 Server Kernel Runtime (`server/src/kernel/`)

1. **`viewer_adapter.ts`**:
   - `principalToViewer(principal: Principal, catalog: Catalog, deptPathIndex?: ReadonlyMap<string, string[]>): ViewerContext`
   - Enforces intersection of `principal.orgScope` and `principal.orgFilter` (narrowing only, never widening).
   - Grants `authorized_orgs: ["*"]` ONLY when effective scope is `kind === "all"`.
   - Expands `department_ids` via `deptPathIndex` (or passes canonical `/.../` prefixes when already path-formatted); empty effective grant produces `authorized_orgs: []`, `authorized_dept_paths: []` (fail-closed!).
   - Grants `capabilities.sensitivities`: for `role === "admin"`, all distinct sensitivity tags declared across `catalog.sources`; otherwise `principal.sensitiveScopes`.
   - Grants `capabilities.pii_drilldown`: `principal.role === "admin" || principal.sensitiveScopes.includes("restricted_detail")`.

2. **`catalog_loader.ts`**:
   - `loadKernelPackage(packageDir: string, dataDir: string)`:
     - Containment-checked via `resolveInside()` (`catalog.yml` or `catalog.json`, optional `units/*.yml|json`, and `dataDir/current/manifest.json` + resolved Parquet paths staying strictly inside `dataDir/current` or `packageDir`).
     - Resolves relative `table_ref` entries against the immutable `current` publication directory so readers bind to one atomic version directory.
     - Validates catalog with `validateCatalog()` and compiles/validates every bundled certified unit (`status === "certified"`, `space === "certified"`).

3. **`store.ts`**:
   - `KernelStore` over `SqliteDatabase` with strictly parameterized queries.
   - `resolverFor(principal: Principal, baseUnits: UnitRegistry): UnitResolver`: resolves certified units (DB + base package) plus `project` units (for `analyst`/`admin`) and the caller's own `personal` units — never exposes another user's `personal` units.
   - Immutability invariant: `(id, version)` cannot be overwritten once registered; `space` cannot change across versions of the same `id`.
   - Owner/visibility enforcement on `kernel_run` (`user_id === principal.userId` and `expires_at > now`) and `kernel_artifact` (`owner_id === principal.userId || visibility === "shared"`).

4. **`drilldown.ts` — Controlled `inspect_records` Executor**:
   - Strict security gate sequence (fail-closed at every step):
     1. Run exists, owned by `principal.userId`, and unexpired.
     2. `viewer.capabilities.pii_drilldown === true` (else `403 PII_UNAUTHORIZED`).
     3. Active `publication_version === run.publication_version` (else `409` stale-snapshot conflict).
     4. Re-type-check the run's `AnalysisUnit` under current `viewer`:
        - Reject (`403`) if ANY reachable scan touches a `strict_anonymous` source (anti-reidentification!).
        - Trace from output to the primary entity-grain branch (`entity_state`, `entity_event`, or `process_event`, NEVER `entity_survival` or `org_aggregate`) feeding the output aggregation. Reject cleanly with Chinese message if no drillable entity-grain branch exists.
     5. Validate `cell_coordinates` keys against the aggregation's `group_by` columns (reject unknown keys or unauthorized columns) and validate `clock_label` if vectorized.
     6. Compile a single parameterized DuckDB query over the pre-aggregation CTE (preserving all upstream `filter`, `semi`/`anti` joins, `dedupe`, `derive`, and viewer RLS!), filtering by exact `cell_coordinates` (`col = ?` or `col IS NULL`) and `clock_label`, projecting ONLY non-anonymous columns authorized under `viewer.capabilities.sensitivities` (never sensitive columns the viewer lacks!), ordered deterministically, paginated (`limit` default `25`, max `100`, `offset >= 0`) plus `COUNT(*)` total.
     7. Never cache or persist employee records in SQLite; always write a `kernel_audit_log` entry (`action = "inspect_records"`).

5. **`service.ts` — `KernelService` (5 Core Operations)**:
   - `discoverWorkspace(principal, options?: { search?: string; include_instructions?: boolean })`:
     - Returns authorized catalog summary, active `publication_version` & per-source `watermarks`, visible certified units (with params, titles, internal node ids), visible saved artifacts with live `checkArtifactDrift` status, and `instructions` from `buildWorkspaceInstructions`.
   - `analyze(principal, rawInput)`:
     - Defensive `unwrapJsonInput` on `query`, `patches`, `clock`, `params`.
     - Supports 3 explicit modes:
       - `mode: "certified"`: `{ mode: "certified", unit_id, version?, clock, params? }` → `trust_badge: "certified"`.
       - `mode: "fork"`: `{ mode: "fork", parent_id, parent_version?, patches, clock, params?, title? }` → compiles Hybrid patches, applies `fork()`, computes structural Chinese `diff = diffUnits(parent, derived)` → `trust_badge: "derived"`.
       - `mode: "compose"`: `{ mode: "compose", query, clock, params? }` → compiles Strict-Op Hybrid → `trust_badge: "draft"`.
     - Executes via `@pa/kernel` `executeUnit` inside DuckDB connection lease.
     - Persists safe aggregated `CrystalBoxPayload` in `kernel_run` (with TTL) and writes `kernel_audit_log`.
     - Returns `{ ok: true, run_id, trust_badge, title, publication_version, effective_watermarks, columns, rows (capped at 200 rows for LLM response with truncated flag; full payload in kernel_run), meta, narrative, diff?, can_drilldown }` OR `{ ok: false, diagnostics }` with actionable Chinese diagnostics for self-healing.
   - `inspectRecords(principal, input)`:
     - Delegates to `drilldown.ts` and returns `{ run_id, title, total_matched, offset, limit, has_more, publication_version, columns, rows }`.
   - `crystallize(principal, rawInput)`:
     - Requires `principal.role === "admin"` (else `403`).
     - Accepts `{ run_id? | query?, id, title, description?, version, lift_params, assertions, validation_clock, sample_params? }`.
     - Calls `@pa/kernel` `crystallize()` (lifting literals into typed params & static type-checking).
     - Runs EVERY `RegressionAssertion` live against DuckDB via `@pa/kernel` `runAssertions()` — rejects promotion if ANY assertion fails!
     - Persists immutable `certified` unit to `kernel_unit` and writes `kernel_audit_log`.
   - `manageArtifacts(principal, rawInput)`:
     - `action: "save"`: pins `logic_pin` (`unit_id`, `unit_version`, `unit_status`), `vintage_pin` (`publication_version`, `effective_watermarks`), `clock_pin` (`clock_spec`, `resolved_points`). If saving from an unpersisted `run_id` draft/derived unit, registers that unit in `personal` space first so `logic_pin` always resolves cleanly!
     - `action: "list"` / `"get"` / `"archive"`: enforces owner/shared visibility and owner-only archival.
     - `action: "check_drift"`: runs `@pa/kernel` `checkArtifactDrift(...)` against current registry & active publication manifest.
     - `action: "run"`: re-executes the artifact under `pin_mode: "pinned" | "latest"` and returns a fresh `run_id` + `CrystalBoxPayload`.

6. **`mcp_v3.ts` — Self-Describing PA Next MCP Server (`serveKernelMcp`)**:
   - Exposes 5 atomic tools + 1 MCP App card tool (`show_crystal_card` bound to `ui://pa/crystal.html`):
     1. `discover_workspace` (readOnly)
     2. `analyze` (accepts `mode: "certified" | "fork" | "compose"`, explicit `clock`, Strict-Op Hybrid `query`/`patches`)
     3. `inspect_records` (`visibility: ["app"]`, `"openai/widgetAccessible": true`; raw employee rows returned strictly in `_meta.payload`, never in LLM `content` or `structuredContent`)
     4. `crystallize` (admin promotion + live assertion gate)
     5. `manage_artifacts` (3-pin save / list / get / check_drift / run / archive)
     6. `show_crystal_card` (opens `CrystalBoxCard` MCP App for `run_id`, returning `_meta.payload: CrystalBoxPayload`)
   - Server `instructions` concisely directs the agent to call `discover_workspace` first, honor governance diagnostics without guessing, and never auto-run downgraded queries on unauthorized requests.

### 3.3 Crystal-Box ResultCard (`packages/result-view` + `web/src/widgets`)

1. **`packages/result-view/src/components/CrystalBoxCard.tsx`** (exported from `@pa/result-view`):
   - Strictly uses design tokens from `packages/result-view/src/tokens.css` & `design_tokens.ts` (zero hardcoded hex colors; passes `bun run check:architecture`).
   - Props: `{ payload: CrystalBoxPayload; fullscreen?: boolean; onToggleFullscreen?: () => void; onDrilldown?: (cell: { coordinates: Record<string, Scalar>; clockLabel?: string }) => void; onEditParam?: (name: string, value: unknown) => void; onEditClock?: (clock: ClockSpec) => void }`.
   - Visual sections:
     - **Header + Trust Badge**:
       - `certified`: jade indicator + `官方认证` + `v{unit_version}`
       - `derived`: blue indicator + `基于官方派生`
       - `draft`: yellow/neutral indicator + `探索草稿`
       - Right side: observation clock summary + fullscreen toggle button.
     - **Certified-vs-Derived Diff Banner** (when `payload.diff?.changed`):
       - Shows `diff.summary` (`基于《...》派生 · 仅变更 N 处`) and expandable list of `diff.changes`.
     - **Governance & Freshness Strip**:
       - Effective per-source watermarks (`数据水位：...`), `narrative.org_attribution_note`, k-anonymity suppression pill (`已按最小样本量隐藏 N 个单元格`), right-censoring pill (`已排除 N 条未满观察窗样本`), sensitivity domain tags.
     - **Result Stage**:
       - Single-row all-scalar result → crisp KPI readout cards; multi-row result → clean sortable/scrollable data table with tabular numerals, formatted ratios/counts, muted `—` for suppressed cells (`title="样本量低于匿名保护阈值，已隐藏"`), and clickable drilldown affordance on non-suppressed cells when `payload.can_drilldown && onDrilldown`.
     - **Collapsible "透明口径步骤" Drawer** (`<details>` / controlled toggle):
       - Renders `narrative.steps` as numbered plain-Chinese steps, `narrative.assumptions`, `narrative.governance_notes`, `narrative.censoring_notes`.
       - Renders interactive **Parameter & Clock Capsules** (`param_defs` + current `params` + `clock`) for lightweight parameter/time inspection and callbacks.
2. **`web/src/widgets/crystal_widget.tsx`** + `web/vite.widgets.config.ts` (`--mode crystal`) + `web/package.json` build target:
   - Connects to MCP Apps host via `connectHostShell` / `createHostApp` / `applyDocumentTheme`, validates `_meta.payload` against `CrystalBoxPayloadSchema`, renders `CrystalBoxCard` with fullscreen toggle and controlled `inspect_records` drilldown table overlay!

---

## 4. Verification & Acceptance Criteria

1. **Milestone 2A.1 Tests (`packages/kernel/tests/`)**:
   - `hybrid.test.ts`:
     - Leaf SQL parser precedence, escapes, dates, intervals, `CASE WHEN`, `IN`/`NOT IN`/`BETWEEN`, `safe_div`, `date_diff`, `date_trunc`, `extract`, `param(...)`, and negative syntax tests (`SYNTAX_ERROR` with Chinese diagnostics).
     - Strict-Op Hybrid compilation across all 12 operators + all 7 `fork` patches + unified `scan.time` + defensive JSON-string unwrap.
     - Lossless round-trip (`compileHybridUnit(formatHybridUnit(unit))`) verified with exact DuckDB parity on all 5 end-to-end scenarios.
     - Browser-safety test asserting `@pa/kernel/protocol` has zero `@duckdb/node-api` or `node:*` imports.
     - `v3_universal` instruction builder test verifying Layer 1/2/3 decoupling, PII hiding for unauthorized viewers, and explicit refusal guidance.
2. **Milestone 2A.2 Tests (`server/tests/kernel_runtime.test.ts` + `packages/result-view/tests/crystal_box_card.test.tsx`)**:
   - Migration `0007_kernel_v3.sql` applies cleanly and rolls back safely on error; existing migration tests remain green.
   - `KernelService` end-to-end against real synthetic Parquet + SQLite:
     - `discoverWorkspace` respects viewer org scope, sensitivities, and PII visibility.
     - `analyze` covers `compose` (draft), `certified`, `fork` (derived + Chinese Diff), defensive JSON-string unwrap, and governance diagnostics.
     - `inspectRecords` enforces `pii_drilldown`, rejects `strict_anonymous` and `entity_survival`, rejects stale publication snapshots (409), filters by `cell_coordinates` + RLS, never caches rows, and writes `kernel_audit_log`.
     - `crystallize` enforces admin role, lifts params, runs live assertions, rejects failing assertions, and seals immutable `certified` versions.
     - `manageArtifacts` saves 3 independent pins, detects logic drift & vintage drift independently via `check_drift`, enforces owner/shared visibility, and re-runs pinned vs latest.
   - `serveKernelMcp` protocol integration test calling all 5 tools + `show_crystal_card` over JSON-RPC HTTP (verifying `_meta.payload` privacy isolation for `inspect_records`).
   - `CrystalBoxCard` component tests (`@testing-library/react`): trust badges (`certified`/`derived`/`draft`), Diff banner, suppressed cell rendering, censoring badge, collapsible caliber steps, and parameter capsules.
3. **Full Repository Gate**:
   - `bun run check` exits 0 cleanly (Biome format/lint, Ruff, `tsc`, frontend architecture guard, Bun tests, Python tests, workspace builds including `crystal` widget, Node 24 tests, and open-source boundary scan).
