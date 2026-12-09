import assert from "node:assert/strict";
import { test } from "node:test";
import {
  adminUsersPageDto,
  apiKeyDto,
  appErrorPayload,
  boardDto,
  boardPatch,
  queryInput,
  businessTermDto,
  catalogDto,
  feedbackGroupDto,
  queryRunResponseDto,
  recordCell,
  reportDto,
  sessionInfoDto,
  usageSummaryDto,
} from "../src/index.ts";
import { manifest } from "./package_fixture.ts";

const stamp = "2025-02-01T00:00:00Z";
const scope = { kind: "scoped", department_ids: ["north"] };
const access = { role: "viewer", orgScope: scope, sensitiveScopes: [] };
const operator = { name: "Viewer", email: "viewer@example.org" };
const query = {
  time: { kind: "latest_month" },
  columns: [{ kind: "metric", key: "n", metric: "count" }],
};
const presentation = { type: "table" };
const asset = {
  id: "r",
  owner_id: "u",
  name: "Report",
  visibility: "private",
  is_official: false,
  revision: 1,
  archived_at: null,
  created_at: stamp,
  updated_at: stamp,
};

test("SessionInfoDto accepts anonymous and scoped sessions and rejects invalid grants", () => {
  const principal = { ...access, ...operator, userId: "u" };
  assert.equal(sessionInfoDto.parse({ authenticated: false, principal: null }).principal, null);
  assert.deepEqual(sessionInfoDto.parse({ authenticated: true, principal }).principal, principal);
  assert.equal(
    sessionInfoDto.safeParse({
      authenticated: true,
      principal: { ...principal, orgScope: { kind: "scoped", department_ids: ["a/b"] } },
    }).success,
    false,
  );
});

test("CatalogDto validates time context and typed public measure capabilities", () => {
  const metric = {
    id: "count",
    title: "人数",
    description: "员工人数",
    domain: "staff",
    format: "integer",
    decimals: 0,
    value_basis: "whole_bucket",
    capabilities: { percent_of_total: true },
    drilldown_available: true,
    feasibility: {
      monthly: false,
      year_scoped: false,
      explicit: false,
      calendar: true,
      dimensions: ["region"],
      incompatible_dimensions: [],
    },
    formula: "计数",
    guards: [],
    incompatible_dimensions: [],
    sensitivity: "public",
  };
  const catalog = {
    domains: manifest.domains,
    dimension_groups: manifest.dimension_groups,
    org_scope: manifest.org_scope,
    hierarchies: [],
    measures: [metric],
    dimensions: [],
    org_directory: { organizations: [], departments: [] },
    as_of_month: "2025-02",
    time_context: { calendar: { actualThrough: "2025-02", availableThrough: "2025-03" } },
    business_terms: [],
  };
  assert.deepEqual(catalogDto.parse(catalog), catalog);
  assert.equal(
    catalogDto.safeParse({ ...catalog, measures: [{ ...metric, value_basis: "monthly" }] }).success,
    false,
  );
  assert.equal(
    catalogDto.safeParse({
      ...catalog,
      time_context: { calendar: { actualThrough: null, availableThrough: "2025-13" } },
    }).success,
    false,
  );
});

test("QueryRunResponseDto validates result scalars, time metadata and presentation fallback", () => {
  const result = {
    columns: [{ key: "n", title: "人数", role: "measure" }],
    rows: [{ bucket_idx: 0, n: null }],
    summary_rows: [],
    metadata: {
      as_of_month: "2025-02",
      time_context: {},
      observation_scopes: [],
      org_scope_summary: scope,
      suppressed_count: 0,
      selection_scope: { anchor_bucket: 0 },
      duration_ms: 2,
      snapshot_fingerprint: "v1",
      buckets: [
        { kind: "primary", from: "2025-02", to: "2025-02", observation: { status: "no_release" } },
      ],
    },
  };
  const response = {
    run_id: "run",
    query,
    presentation,
    result,
    structure_title: "人数",
    explore_url: "https://example.org/explore",
    presentation_fallback: { requested: "pie", actual: "table", reason: "分组数量超限" },
  };
  assert.deepEqual(queryRunResponseDto.parse(response), response);
  assert.equal(
    queryRunResponseDto.safeParse({ ...response, result: { ...result, rows: [{ n: { raw: 1 } }] } })
      .success,
    false,
  );
  assert.equal(
    queryRunResponseDto.safeParse({ ...response, explore_url: "/explore" }).success,
    false,
  );
});

test("ReportDto requires a positive revision and a valid semantic query", () => {
  const report = { ...asset, query_ir: query, presentation };
  assert.deepEqual(reportDto.parse(report), report);
  assert.equal(reportDto.safeParse({ ...report, revision: 0 }).success, false);
  assert.equal(
    reportDto.safeParse({ ...report, query_ir: { ...query, columns: [] } }).success,
    false,
  );
});

test("BoardDto validates report and text tiles including the rightmost grid edge", () => {
  const tile = { type: "report", x: 10, y: 0, w: 2, h: 1, report_id: "r", available: true };
  const board = {
    ...asset,
    tiles: [tile, { type: "text", x: 0, y: 0, w: 2, h: 1, text: "说明" }],
    default_filters: { time: query.time },
  };
  assert.deepEqual(boardDto.parse(board), board);
  assert.equal(boardDto.safeParse({ ...board, tiles: [{ ...tile, w: 3 }] }).success, false);
  assert.equal(
    boardDto.safeParse({ ...board, tiles: [{ ...tile, report_id: undefined }] }).success,
    false,
  );
});

test("BusinessTermDto validates member status and a nonblank definition", () => {
  const term = {
    id: "term",
    name: "人数",
    definition: "在职人员数",
    aliases: [],
    members: ["count"],
    member_status: { count: "active" },
    archived_at: null,
    updated_at: stamp,
  };
  assert.deepEqual(businessTermDto.parse(term), term);
  assert.equal(
    businessTermDto.safeParse({ ...term, member_status: { count: "removed" } }).success,
    false,
  );
  assert.equal(businessTermDto.safeParse({ ...term, definition: " " }).success, false);
});

test("FeedbackGroupDto validates status and individual feedback entries", () => {
  const feedback = {
    topic_key: "coverage",
    topic_title: "覆盖范围",
    status: "open",
    count: 1,
    last_seen: stamp,
    note: null,
    entries: [{ id: "entry", ask: "哪些月份已发布？", detail: "" }],
  };
  assert.deepEqual(feedbackGroupDto.parse(feedback), feedback);
  assert.equal(feedbackGroupDto.safeParse({ ...feedback, status: "pending" }).success, false);
  assert.equal(
    feedbackGroupDto.safeParse({ ...feedback, entries: [{ id: "entry", ask: "" }] }).success,
    false,
  );
});

test("UsageSummaryDto distinguishes aggregate statistics from logged request outcomes", () => {
  const stat = { count: 1, errors: 0, avg_duration_ms: 3 };
  const log = {
    id: 1,
    user_id: "u",
    capability: "query",
    label: "查询",
    outcome: "ok",
    duration_ms: null,
    created_at: stamp,
  };
  const usage = {
    overview: { ...stat, active_users: 1 },
    users: [],
    by_user: [{ ...stat, user_id: "u" }],
    by_capability: [{ ...stat, capability: "query", label: "查询" }],
    recent_logs: [log],
    recent_logs_total: 1,
    catalog_diagnostics: {
      total_searches: 1,
      zero_hit_searches: 1,
      partial_unmatched_searches: 0,
      unmatched_term_total: 1,
    },
    error_groups: [],
  };
  assert.deepEqual(usageSummaryDto.parse(usage), usage);
  assert.equal(
    usageSummaryDto.safeParse({ ...usage, recent_logs: [{ ...log, outcome: "done" }] }).success,
    false,
  );
  assert.equal(usageSummaryDto.safeParse({ ...usage, overview: stat }).success, false);
});

test("AdminUsersPageDto validates each user's email and role", () => {
  const user = { ...operator, ...access, id: "u", banned: false };
  const page = { users: [user], page: 1, page_size: 20, total: 1 };
  assert.deepEqual(adminUsersPageDto.parse(page), page);
  for (const change of [{ email: "missing-domain" }, { role: "owner" }])
    assert.equal(
      adminUsersPageDto.safeParse({ ...page, users: [{ ...user, ...change }] }).success,
      false,
    );
});

test("ApiKeyDto exposes list metadata with nullable timestamps and strips the credential", () => {
  const metadata = {
    id: "k",
    name: null,
    prefix: null,
    created_at: stamp,
    last_request: null,
    expires_at: null,
  };
  assert.deepEqual(apiKeyDto.parse({ ...metadata, key: "example" }), metadata);
  assert.equal(apiKeyDto.safeParse({ ...metadata, created_at: null }).success, false);
});

test("AppErrorPayload carries localized field diagnostics and rejects unknown codes", () => {
  const diagnostic = {
    code: "month_required",
    field: "columns.0",
    message: "指标要求按月查询",
    suggestion: "请选择单月",
  };
  const error = { code: "VALIDATION_ERROR", message: "查询无效", diagnostics: [diagnostic] };
  assert.deepEqual(appErrorPayload.parse(error), error);
  assert.equal(appErrorPayload.safeParse({ ...error, code: "OTHER" }).success, false);
  assert.equal(
    appErrorPayload.safeParse({ ...error, diagnostics: [{ ...diagnostic, suggestion: undefined }] })
      .success,
    false,
  );
});

test("query definitions carry organization scope and publication consent identifies report revisions", () => {
  const org_filter = { organizations: ["north"] };
  assert.deepEqual(
    queryInput.parse({ query: { ...query, org_filter } }).query.org_filter,
    org_filter,
  );
  assert.equal(queryInput.safeParse({ query, org_filter }).success, false);
  assert.ok(
    boardPatch.safeParse({ publish_private_reports: [{ id: "r", if_revision: 1 }] }).success,
  );
  for (const publish_private_reports of [true, [{ id: "r" }], [{ id: "r", if_revision: 0 }]]) {
    assert.equal(boardPatch.safeParse({ publish_private_reports }).success, false);
  }
});
test("record cells type bucket_idx and keep grouping coordinates scalar", () => {
  const accepts = (cell_coordinates: unknown) =>
    recordCell.safeParse({ column: "n", cell_coordinates }).success;
  assert.equal(accepts({ org: "north", bucket_idx: 1 }), true);
  assert.equal(accepts({ org: null }), true);
  for (const bucket_idx of ["0", -1, 0.5, null])
    assert.equal(accepts({ org: "north", bucket_idx }), false, String(bucket_idx));
  assert.equal(accepts({ org: { id: "north" } }), false);
});
