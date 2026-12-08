import { describe, expect, test } from "bun:test";
import { compileView } from "@pa/result-view";
import type { CatalogDto, QueryResult, QueryRunResponseDto } from "@pa/semantic";
import { renderToStaticMarkup } from "react-dom/server";
import { createEmptyDraft, setDraftPresentation } from "./draft";
import { WorkbenchStageContent } from "./WorkbenchStageContent";

const CATALOG: CatalogDto = {
  domains: [{ id: "org", title: "组织人力", description: "组织人力域", time_source: "cal" }],
  measures: [
    {
      id: "headcount",
      title: "在职人数",
      description: "月末在职人数",
      domain: "org",
      format: "integer",
      decimals: 0,
      value_basis: "bucket_end",
      capabilities: {},
      drilldown_available: true,
      feasibility: {
        monthly: true,
        year_scoped: false,
        explicit: true,
        calendar: true,
        dimensions: ["org_name"],
        incompatible_dimensions: [],
      },
      formula: "count(distinct emp_id)",
      guards: [],
      incompatible_dimensions: [],
      sensitivity: "public",
    },
  ],
  dimensions: [
    {
      id: "org_name",
      title: "组织归属",
      description: "一级组织",
      type: "string",
      dimension_group: "org",
      numeric_filterable: false,
      dimension_kind: "categorical",
      hierarchies: [],
    },
  ],
  dimension_groups: [{ id: "org", title: "组织", description: "组织架构" }],
  hierarchies: [],
  org_scope: { primary: { dimension: "org_name", title: "组织归属" } },
  org_directory: { organizations: [], departments: [] },
  as_of_month: "2026-11",
  time_context: { cal: { actualThrough: "2026-11", availableThrough: "2026-11" } },
  business_terms: [],
};

const RESULT: QueryResult = {
  structure_title: "在职人数 · 按组织归属",
  columns: [
    { key: "bucket_idx", title: "期间", role: "time" },
    { key: "org_name", title: "组织归属", role: "dimension" },
    {
      key: "headcount",
      metric: "headcount",
      title: "在职人数",
      role: "measure",
      format: "integer",
      additive: true,
      drilldown_available: true,
    },
  ],
  rows: [
    { bucket_idx: 0, org_name: "研发中心", headcount: 100 },
    { bucket_idx: 0, org_name: "运营中心", headcount: 80 },
  ],
  summary_rows: [],
  metadata: {
    as_of_month: "2026-11",
    time_context: {},
    observation_scopes: [],
    org_scope_summary: { kind: "all" },
    suppressed_count: 0,
    selection_scope: { anchor_bucket: 0 },
    duration_ms: 5,
    snapshot_fingerprint: "snap_stage",
    buckets: [{ from: "2026-11", to: "2026-11", kind: "primary" }],
  },
};

function renderStage(stale: boolean): string {
  const draft = setDraftPresentation(
    createEmptyDraft({ metric: "headcount", dim: "org_name", catalog: CATALOG }),
    { type: "table" },
  );
  const run = {
    run_id: "run_1",
    query: draft.query,
    presentation: draft.presentation,
    result: RESULT,
  } as unknown as QueryRunResponseDto;
  const noop = () => {};
  return renderToStaticMarkup(
    <WorkbenchStageContent
      canAuthor
      canEdit
      catalog={CATALOG}
      compiledView={compileView(RESULT, draft.presentation, { title: draft.name })}
      conflictActive={false}
      diagnostics={[]}
      draft={draft}
      inspectorOpen
      isRunning={stale}
      onChangeDraftName={noop}
      onChangePresentation={noop}
      onChangeTime={noop}
      onClearOrgFilter={noop}
      onDrilldown={noop}
      onOpenInspector={noop}
      onOpenNotes={noop}
      onOpenSaveAs={noop}
      onReloadLatest={noop}
      onRetryRun={noop}
      report={undefined}
      run={run}
      runError={null}
      stale={stale}
      timeSummaryText="2026年11月"
      waves={undefined}
    />,
  );
}

describe("WorkbenchStageContent", () => {
  test("offers drill-down only on a current result", () => {
    expect(renderStage(false)).toContain("查看明细：在职人数");
    const faded = renderStage(true);
    expect(faded).toContain('aria-busy="true"');
    expect(faded).not.toContain("查看明细");
  });
});
