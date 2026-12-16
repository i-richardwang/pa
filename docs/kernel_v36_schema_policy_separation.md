# PA Kernel v3.6 — Physical Schema vs Live Governance Policy Separation (Path B)

> **Baseline**: `feat/pa-kernel` v3.5 commit (Closed-World Axiom Kernel — 733 Bun tests + 7 Python tests + 221 Node 24 tests green).
> **Architectural Goal**: Eliminate the last structural impurity in the kernel by physically separating **Immutable Physical Schema (`Catalog` / physical Parquet types & physical grain)** from **Live Governance Policy (`GovernancePolicy` / `policy.yml`)**, deleting `applyPolicy` / `projectSource` / `applyCurrentGovernance` completely and verifying physical column types directly against DuckDB / Parquet footers.
> **Non-Negotiable Constraints**:
> 1. Never modify `0007_kernel_v3.sql` or `0008_kernel_v33.sql`.
> 2. Keep `@pa/kernel` (`packages/kernel/src/protocol.ts`) 100% browser-safe (DuckDB inspection lives in `packages/kernel/src/executor.ts` and `server/src/kernel/`).
> 3. Keep `defineCatalog` declarative authoring ergonomics intact while adding first-class standalone `policy.yml` / `policy.json` support in `catalog_loader.ts`.
> 4. Net simplification: delete `applyPolicy`, `projectSource`, `applyCurrentGovernance`, and duplicate survey answer computation; shrink `policy.ts` from ~247 lines to ≤ 140 lines.
> 5. `bunx biome format --write packages/kernel server/src server/tests && bun run check` exits `0` with 0 Biome warnings, 0 TS errors, all Bun / Python / Node 24 tests passing, and open-source boundary clean.

---

## Pillar 1 · True Orthogonal Separation: `(catalog: Catalog, policy: GovernancePolicy)`

### Problem Eliminated
In v3.5, historical replay still mutated historical `Catalog` JSON through `applyPolicy(historical, policyMeet(h, c))` (`projectSource` deleting `org_scope.dept_id_column`, stripping `quantity`, re-running `defineCatalog`, and checking round-trip equality). That conflated physical structure with live governance — causing P0-1 (where removing `dept_id_column` could shrink an `org_aggregate`'s physical unique key) and forcing ~120 lines of fragile round-trip code in `policy.ts`.

### Algebraic Model (`packages/kernel/src/policy.ts`, target ≤ 140 lines)

1. **Pure `GovernancePolicy` Types** (browser-safe, exported from `@pa/kernel`):
   ```ts
   export interface PersonalIdentityPolicy {
     readonly entity: string;
     readonly class: "entity_key" | "reference_key";
     readonly person_entity: true;
   }

   export interface ColumnPolicy {
     readonly pii: boolean;
     readonly sensitivity: readonly string[];
     /** Normalized personal identity role (`undefined` for non-personal columns). */
     readonly personal_identity?: PersonalIdentityPolicy;
   }

   export interface SourcePolicy {
     readonly role: SourceRole;
     readonly privacy_tier: PrivacyTier;
     readonly time_column: string;
     readonly entity_key?: string;
     readonly anonymous_key?: string;
     readonly org_column?: string;
     readonly dept_path_column?: string;
     readonly k_anonymity: number;
     readonly sensitivity: readonly string[];
     /** Explicit publishable group keys (NEVER alters physical grain). */
     readonly public_group_keys: readonly string[];
     /** Safe slice dimensions of a strict-anonymous source (`[]` otherwise). */
     readonly strict_slice_keys: readonly string[];
     /** Eligible answer columns of a strict-anonymous source (`[]` otherwise). */
     readonly strict_answer_keys: readonly string[];
     readonly columns: Readonly<Record<string, ColumnPolicy>>;
   }

   export interface GovernancePolicy {
     readonly sources: Readonly<Record<string, SourcePolicy>>;
   }
   ```
   - `STRUCTURE = ["role", "time_column", "entity_key", "anonymous_key", "org_column", "dept_path_column"] as const`.
   - Notice **`org_grain_dept_id` is NO LONGER NEEDED in `STRUCTURE`!** Because `policy` NEVER mutates `catalog.sources[id].org_scope` — revoking `dept_id_column` on an `org_aggregate` only removes it from `public_group_keys`, while the physical grain stays immutable on `Catalog`!
   - `sourcePolicy(s: SourceSpec)` extracts the normalized `SourcePolicy` (normalizing `personal_identity` to `{ entity, class, person_entity: true }` for all `isPersonIdentity(id)` encodings).
   - `extractPolicy(catalog: Catalog)` extracts `GovernancePolicy` from a single-file catalog.
   - `policyMeet(a: GovernancePolicy, b: GovernancePolicy)` computes the exact meet-semilattice GLB:
     - Source survives iff present in both AND `sameStructure(a, b)` holds.
     - `privacy_tier`: `"strict_anonymous"` dominates `"governed_business"`.
     - `k_anonymity`: `Math.max(a, b)`.
     - `sensitivity`: sorted union.
     - `columns`: intersection of column names; `pii = c.pii || d.pii`; `sensitivity = sortedUnion`; `personal_identity` meets cleanly (`undefined ∧ x = x`, equal `x ∧ x = x`, incompatible `x ∧ y` drops column — mathematically proven idempotent, commutative, and associative!).
     - `public_group_keys`, `strict_slice_keys`, `strict_answer_keys`: exact intersection filtered to surviving columns.
   - `parsePolicy(input: unknown): GovernancePolicy`: Zod schema validator for standalone `policy.yml` / `policy.json` files (optional overlay or standalone policy document).
   - **COMPLETELY DELETE**: `applyPolicy()`, `projectSource()`, `samePolicy()`, `canonical()` in `policy.ts`, and `applyCurrentGovernance()` in `viewer_adapter.ts`!

2. **Every Kernel Read Consumes `ctx.policy` Directly (Zero Governance Reads from `SourceSpec`!)**:
   - `CheckInput` (`type_checker.ts`) and `ExecuteInput` (`executor.ts`) accept optional `policy?: GovernancePolicy` (defaulting to `extractPolicy(input.catalog)`).
   - Inside `typeCheck`: `ctx.policy = input.policy ?? extractPolicy(input.catalog)`.
   - `source_read.ts` (`readSource` + `findSource` / `sourcePolicyFor`):
     - Looks up `srcPolicy = ctx.policy.sources[source.id]`.
     - **Fail-closed structure gate**: if `!srcPolicy` or `!sameStructure(sourcePolicy(source), srcPolicy)` → fail `REFERENCE_UNKNOWN` (`数据源「${source.id}」在当前治理策略下不可用`)!
     - **Physical facts come ONLY from `source` (`SourceSpec`)**: `table_ref`, `role`, `entity`, `time_column`, `time_grain`, `org_scope` (`org_column`, `dept_id_column`, `dept_path_column`, `context_label`), `default_predicate`, `col.scalar`, `col.physical_type`, `col.quantity`, `col.title`.
       - In `checkScan`: physical `grain` is ALWAYS derived from immutable `source` (`source.role === "entity_state" ? [key] : source.role === "org_aggregate" ? orgColumns(source.org_scope) : undefined`), NEVER from `srcPolicy.public_group_keys`!
     - **Governance facts come ONLY from `srcPolicy` (`SourcePolicy`)**:
       - Only columns present in `srcPolicy.columns` are visible; any column absent from `srcPolicy.columns` is treated as revoked (skipped from `columns`, triggers `missingImplicit` if required by `implicitScanColumns`!).
       - `cp = srcPolicy.columns[name]`: uses `cp.pii`, `cp.sensitivity`, `cp.personal_identity ?? spec.identity` (never downgrading), `srcPolicy.public_group_keys`, `srcPolicy.k_anonymity`, `srcPolicy.privacy_tier`, `srcPolicy.sensitivity`!
       - `implicitScanColumns` uses `srcPolicy.k_anonymity > 0` (NOT `source.k_anonymity`)!
       - `ScanPlan` carries `k_anonymity: srcPolicy.k_anonymity` (so `suppressionContract` reads `scan.k_anonymity` directly from `srcPolicy`, NEVER from `source.k_anonymity`!).
   - `check_aggregate.ts` (`checkSurveySummarize`):
     - Reads `srcPolicy.privacy_tier`, `srcPolicy.k_anonymity`, `srcPolicy.strict_slice_keys`, `srcPolicy.strict_answer_keys`, and `srcPolicy.columns[g]` (`pii`, `personal_identity`) directly from `srcPolicy`!
     - Deletes duplicate answer-column formula: `answers = new Set(srcPolicy.strict_answer_keys.filter(n => Object.hasOwn(read.columns, n)))`!
     - If `srcPolicy.privacy_tier === "strict_anonymous"` on a `scan` node (`checkScan`): still rejects `ANONYMOUS_ENTITY_JOIN_FORBIDDEN` using `srcPolicy.privacy_tier`!
     - If `srcPolicy.privacy_tier !== "strict_anonymous"` on `survey_summarize`: rejects `GRAPH_INVALID` using `srcPolicy.privacy_tier`!
   - `server/src/kernel/`:
     - `KernelPackage` (`catalog_loader.ts`) holds `catalog: Catalog` AND `policy: GovernancePolicy`.
     - `loadPublication` also checks for an optional standalone `policy.yml` / `policy.yaml` / `policy.json` in `semanticDir`; when present, validates it with `parsePolicy` and binds `policy = policyMeet(extractPolicy(catalog), standalonePolicy)` (and `publicationCacheKey` hashes the policy file too!).
     - `viewer_adapter.ts`:
       - Delete `applyCurrentGovernance`.
       - `policySensitivities(policy: GovernancePolicy)` replaces `catalogSensitivities(catalog)` (keep `catalogSensitivities` as a tiny 1-line wrapper `policySensitivities(extractPolicy(catalog))` if exported/tested).
       - `principalToViewer(principal, policy, deptPathIndex)` (or accepts `Catalog | GovernancePolicy` cleanly—better: pass `policy: GovernancePolicy` everywhere in `server/src/kernel/`, updating tests cleanly if any test calls `principalToViewer` directly!). Let's check existing callers of `principalToViewer` and `catalogForViewer` in `server/tests/` so we keep signatures super clean!
       - `catalogForViewer(catalog, policy, viewer)` filters sources and columns strictly using `policy` (`sameStructure`, `srcPolicy.sensitivity`, `cp.sensitivity`, `cp.pii` on `implicitScanColumns`, hiding revoked sources/columns) and exposes live `k_anonymity` / `safe_slice_dimensions` / `privacy_tier` from `policy`.
       - `unitVisibleToViewer(unit, registry, catalog, manifest, viewer, pluginIds, policy)` passes `policy` into `typeCheck`.
     - `service.ts`:
       - Historical replay (`manageArtifacts(run)` pinned vintage) and cached card (`getCrystalPayload`) compute:
         ```ts
         const effectivePolicy =
           pkg === ctx.pkg ? pkg.policy : policyMeet(pkg.policy, ctx.pkg.policy);
         ```
         and pass `{ catalog: pkg.catalog, policy: effectivePolicy }` directly into `executeUnit` / `typeCheck`!
       - **Zero catalog cloning/mutation! Zero `applyPolicy`!**
       - In `getCrystalPayload`, check `logicDigest(run.unit, registry, pkg.catalog) === governance.logic_digest` (immutable vintage catalog unchanged in place) + `typeCheck({ ..., catalog: pkg.catalog, policy: effectivePolicy })` + `suppressionSubsumes(...)`!
     - `drilldown.ts` (`inspectRunRecords`): accepts `policy: GovernancePolicy` in `DrilldownContext` and passes it into `typeCheck`.

---

## Pillar 2 · Verified Physical Column Types (`PhysicalScalarType` + DuckDB `DESCRIBE`)

### Problem Eliminated
Eliminates the semantic-vs-physical type gap (Codex v3.5 P0-2: `FLOAT 16777216 == INTEGER 16777217`, `DOUBLE 2^53 == BIGINT 2^53+1`, or lying about physical types in a catalog) by modeling exact physical types in the type checker AND verifying them against live DuckDB / Parquet metadata at load and execution time.

### Type System (`packages/kernel/src/types.ts`, `ir.ts`, `catalog.ts`, `grain.ts`, `source_read.ts`, `check_rows.ts`, `check_relations.ts`, `check_aggregate.ts`)

1. **Physical Type Enum (`types.ts`)**:
   ```ts
   export type PhysicalScalarType =
     | "utf8"
     | "boolean"
     | "date"
     | "timestamp"
     | "timestamptz"
     | "int32"
     | "int64"
     | "float32"
     | "float64"
     | "decimal";
   ```
   - Add optional `physical_type?: PhysicalScalarType` to `ColumnSpec` (`ir.ts`, validated in `ColumnSpecSchema` & `defineCatalog`: `utf8↔string`, `boolean↔boolean`, `date↔date`, `timestamp|timestamptz↔timestamp`, `int32|int64|float32|float64|decimal↔number`).
   - Add optional `physical_type?: PhysicalScalarType` to `ColumnType` (`types.ts`).
   - Helper `defaultPhysicalType(scalar: ScalarType): PhysicalScalarType | undefined`:
     - `"string" → "utf8"`, `"boolean" → "boolean"`, `"date" → "date"`, **`"timestamp" → undefined`**, **`"number" → undefined`** (fail-closed: multi-representation scalars require explicit or stamped storage types!).
2. **Propagation Across Operators**:
   - `source_read.ts`: `col.physical_type = spec.physical_type ?? defaultPhysicalType(spec.scalar)`.
   - `select`: preserves `src.physical_type`.
   - `derive`: plain column copy `y = x` preserves `x.physical_type`; non-copy expressions get `defaultPhysicalType(scalar)` (so numeric arithmetic yields `undefined` — fail-closed!).
   - `union`: keeps `physical_type` iff ALL branches share the identical `physical_type`; else `defaultPhysicalType(scalar)`.
   - `aggregate`: grouping cols preserve `physical_type`; measures `count`/`count_distinct` get `"int64"`, other numeric measures get `undefined`, non-numeric (`min`/`max` on string/date/timestamp/boolean) preserve `defaultPhysicalType(scalar)`.
   - `window`: `row_number`/`rank`/`dense_rank`/`count` get `"int64"`; `lag`/`lead`/`first_value`/`last_value`/`min`/`max` preserve `src.physical_type`; `sum`/`avg` get `undefined`.
   - `transform_plugin`: `spec.physical_type ?? defaultPhysicalType(spec.scalar)`.
3. **Exact Injective Join Proof (`grain.ts`)**:
   ```ts
   const EXACT_PHYSICAL = new Set<PhysicalScalarType>([
     "utf8",
     "boolean",
     "date",
     "timestamp",
     "timestamptz",
     "int32",
     "int64",
   ]);
   const EXACT_INT = new Set<PhysicalScalarType>(["int32", "int64"]);

   function exactPair(l: ColumnType | undefined, r: ColumnType | undefined): boolean {
     const [lp, rp] = [l?.physical_type, r?.physical_type];
     if (!lp || !rp || !EXACT_PHYSICAL.has(lp) || !EXACT_PHYSICAL.has(rp)) return false;
     return lp === rp || (EXACT_INT.has(lp) && EXACT_INT.has(rp));
   }
   ```
   - `joinGrain` uses `exactPair(L.columns[p.left], R.columns[p.right])` for `covered`, `subjectOn`, AND `periodEquiv`!
   - **Proves**:
     - `utf8=utf8`, `boolean=boolean`, `date=date`, `timestamp=timestamp`, `int32=int32`, `int64=int64`, `int32=int64` → **proven lossless & injective**!
     - `float32=int32`, `float64=int64`, `float32=float32`, `float64=float64`, `decimal=int64`, `date=timestamp`, or unknown `"number"` (`undefined`) → **fail-closed (`false`)**!
4. **Live DuckDB / Parquet Physical Verification (`packages/kernel/src/executor.ts` + `server/src/kernel/service.ts`)**:
   - Pure helper `mapDuckDbType(raw: string): PhysicalScalarType | undefined` & `inspectPhysicalColumns(conn, tableRef)` in `packages/kernel/src/executor.ts` (exported from `packages/kernel/src/index.ts` — Node/server side, NOT `protocol.ts`!):
     - Runs `DESCRIBE SELECT * FROM <tableSql> LIMIT 0` (reads Parquet footer / catalog metadata only, <0.3ms).
     - Maps DuckDB types cleanly:
       - `VARCHAR|TEXT|STRING` → `"utf8"`
       - `BOOLEAN|BOOL` → `"boolean"`
       - `DATE` → `"date"`
       - `TIMESTAMP|TIMESTAMP_S|TIMESTAMP_MS|TIMESTAMP_US|TIMESTAMP_NS` → `"timestamp"`
       - `TIMESTAMPTZ|TIMESTAMP WITH TIME ZONE` → `"timestamptz"`
       - `TINYINT|SMALLINT|INTEGER|INT|INT1|INT2|INT4` → `"int32"`
       - `BIGINT|INT8|UTINYINT|USMALLINT|UINTEGER` → `"int64"`
       - `FLOAT|FLOAT4|REAL` → `"float32"`
       - `DOUBLE|FLOAT8` → `"float64"`
       - `DECIMAL*|NUMERIC*` → `"decimal"`
       - anything else (`HUGEINT`, `UBIGINT`, etc.) → `undefined`.
   - **Inside `executeUnit` (`executor.ts`)**:
     - Before executing `plan.main.sql`, for every unique scanned `source` in `checked.nodes`, inspect its live DuckDB physical column types via `inspectPhysicalColumns(conn, source.table_ref)`:
       - For every column declared on `source` that is present in the DuckDB relation (or referenced):
         - Verify compatibility with declared `col.scalar` (fail closed `CATALOG_INVALID` if incompatible, e.g., `VARCHAR` declared as `number` or `TIMESTAMP` declared as `date`!).
         - If `col.physical_type` was explicitly declared on `source.columns[name]`, verify exact match (or lossless `int32`↔`int32`, `int64`↔`int64`: `actual === col.physical_type`, fail closed `CATALOG_INVALID` if mismatched — e.g., catalog claims `int32` while DuckDB table holds `FLOAT`!).
   - **Inside `KernelService` (`server/src/kernel/service.ts`)**:
     - When caching a loaded `KernelPackage` (`loadPublication`), call `stampPhysicalTypes(this.instance, pkg.catalog)` once per immutable publication to verify Parquet footers and stamp each column's true `physical_type` onto the cached `pkg.catalog`! (Thus Parquet `int64`/`int32` keys automatically get proven exactness with zero manual catalog boilerplate, while `float32`/`float64`/`decimal` columns are stamped accurately and blocked from lossy join uniqueness proofs!)

---

## Required Regression Coverage

1. **`packages/kernel/tests/invariants.test.ts`**:
   - **7×7 `policyMeet` lattice matrix** (idempotence, commutativity, associativity, lower bound) WITHOUT `applyPolicy`, PLUS direct `typeCheck({ catalog, policy: met })` behavioral checks:
     - `org_aggregate` revoking `dept_id_column` from `public_group_keys`: **source still survives** (no false drop!), its physical grain stays `(org_name, department_id, plan_month)` so grouping/deduping by `org_name` alone STILL rejects `ADDITIVITY_VIOLATION` (`10` NEVER becomes `20`!), while `department_id` loses `public_group_key`!
     - `reclassified` personal `reference_key` and survey `score` promoted to `safe_slice_dimensions` reject under `typeCheck({ catalog, policy: met })`.
     - Equivalent `person_entity` encodings (`undefined`, `false`, `true`) on `employee` commute identically.
     - Associativity check for `personal_identity` triples (`undefined`, `employee`, `candidate(person_entity: true)`).
   - **Physical type join exactness (real DuckDB tests!)**:
     - `FLOAT 16777216` vs `INTEGER 16777216 / 16777217` (both undeclared `number` AND declared `float32`/`int32`) → rejected `ADDITIVITY_VIOLATION`!
     - `DOUBLE 9007199254740992` vs `BIGINT 9007199254740992 / 9007199254740993` → rejected `ADDITIVITY_VIOLATION`!
     - Catalog lying (`physical_type: "int32"` on a live DuckDB `FLOAT` column) → rejected `CATALOG_INVALID` by `executeUnit`!
     - Genuine `INTEGER`/`BIGINT` (`int32`/`int64`) exact join keys verified against DuckDB → PASSES and computes exact `SUM`!
2. **`server/tests/kernel_runtime.test.ts`**:
   - Standalone `policy.json` file alongside `catalog.json` in a publication package overrides/tightens governance cleanly (discovered, executed, cached, replayed, cache-keyed).
   - `org_aggregate` with `dept_id_column` revoked in V2 preserves exact physical grain `(org_name, department_id)` on historical V1 replay (never double-counting) AND continues serving valid V1 queries!
   - Parquet physical type verification at package load stamps `int64`/`float64`/`utf8`/`date` accurately and rejects mismatched physical Parquet columns.
   - All existing v3.5 tests (P0-4, P0-5, P0-6, P1, P2, R8 dept_id_column revocation, 3-pin replay) pass 100%.

---

## Verification Gate
- `bunx biome format --write packages/kernel server/src server/tests && bun run check` exits `0` with 0 Biome warnings, 0 TS errors, all Bun / Python / Node 24 tests passing, and open-source boundary clean.
- Confirm deleted symbols: `applyPolicy`, `projectSource`, `applyCurrentGovernance`, `org_grain_dept_id` — zero remaining references across the repository.
- Confirm `packages/kernel/src/policy.ts` ≤ 140 lines.
- Do **NOT** commit or push — leave cleanly verified in the working tree for final review.
