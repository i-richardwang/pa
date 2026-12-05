import { describe, expect, test } from "bun:test";
import type { Presentation, QueryResult, RecordsPage } from "@pa/semantic";
import {
  buildInspectRecordsArgs,
  deliverRecordsPage,
  deliverResultCard,
  extractRecordQueryBase,
  extractRecordQueryBaseFromToolResult,
  extractRecordQueryInitialOptions,
  extractToolError,
  runIdFrom,
} from "./result_delivery.ts";

const sampleResult: QueryResult = {
  structure_title: "在职人数 · 按部门",
  columns: [
    { key: "bucket_idx", title: "期间", role: "time" },
    { key: "dept", title: "部门", role: "dimension" },
    {
      key: "headcount",
      metric: "active_headcount",
      title: "在职人数",
      role: "measure",
      format: "integer",
      additive: true,
      drilldown_available: true,
    },
  ],
  rows: [{ bucket_idx: 0, dept: "研发", headcount: 42 }],
  summary_rows: [],
  metadata: {
    as_of_month: "2026-07",
    time_context: {},
    observation_scopes: ["在职含试用期"],
    org_scope_summary: { kind: "all" },
    suppressed_count: 0,
    selection_scope: { anchor_bucket: 0 },
    duration_ms: 12,
    snapshot_fingerprint: "snap_1",
    buckets: [{ from: "2026-07", to: "2026-07", kind: "primary" }],
  },
};

const samplePresentation: Presentation = { type: "table" };

const sampleRecords: RecordsPage = {
  record_set_id: "rs_active",
  title: "在职人员名单",
  period_label: "2026-07",
  description: "构成在职人数的员工记录",
  fields: [
    { member: "employee_id", title: "员工编号" },
    { member: "employee_name", title: "姓名" },
  ],
  rows: [{ employee_id: "e_001", employee_name: "张三" }],
  total_matched: 25,
  offset: 0,
  limit: 20,
  has_more: true,
  data_as_of: "2026-07",
  data_changed: false,
};

describe("result_delivery", () => {
  test("从 _meta.payload 解析结果卡片并合并 structuredContent 元数据", () => {
    const delivered = deliverResultCard({
      content: [{ type: "text", text: "卡片已就绪。" }],
      structuredContent: {
        run_id: "run_1",
        explore_url: "https://pa.example.com/explore?from_run=run_1",
      },
      _meta: {
        payload: {
          result: sampleResult,
          presentation: samplePresentation,
          structure_title: "在职人数 · 按部门",
        },
      },
    });

    expect(delivered.ok).toBe(true);
    if (delivered.ok) {
      expect(delivered.payload.run_id).toBe("run_1");
      expect(delivered.payload.explore_url).toBe("https://pa.example.com/explore?from_run=run_1");
      expect(delivered.payload.result.rows).toHaveLength(1);
    }
  });

  test("结果缺失时不解析 content 文本 JSON", () => {
    expect(
      deliverResultCard({
        content: [
          {
            type: "text",
            text: JSON.stringify({
              run_id: "run_1",
              explore_url: "https://pa.example.com/explore?from_run=run_1",
              result: sampleResult,
              presentation: samplePresentation,
            }),
          },
        ],
      }),
    ).toEqual({ ok: false, error: "查询结果缺少结果数据。" });
  });

  test("工具错误保留服务端 JSON message 或原文文本，格式错误返回稳定提示", () => {
    expect(
      deliverResultCard({
        isError: true,
        content: [
          {
            type: "text",
            text: JSON.stringify({ code: "NOT_FOUND", message: "Run unavailable" }),
          },
        ],
      }),
    ).toEqual({ ok: false, error: "Run unavailable" });

    expect(
      extractToolError(
        { isError: true, content: [{ type: "text", text: "分析不存在、已过期或无权访问" }] },
        "默认错误",
      ),
    ).toBe("分析不存在、已过期或无权访问");

    expect(
      deliverResultCard({
        _meta: { payload: { run_id: "run_1" } },
      }),
    ).toEqual({ ok: false, error: "查询结果的数据格式无效。" });
  });

  test("逐人记录只从私有 _meta.payload 读取，不回退到 structuredContent", () => {
    expect(
      deliverRecordsPage({
        content: [{ type: "text", text: "卡片已就绪。" }],
        structuredContent: {
          record_set_id: "rs_active",
          title: "在职人员名单",
          total_matched: 25,
          data_as_of: "2026-07",
          rows: [{ employee_name: "伪造姓名" }],
        },
        _meta: { payload: sampleRecords },
      }),
    ).toEqual({ ok: true, payload: sampleRecords });

    expect(
      deliverRecordsPage({
        structuredContent: sampleRecords as unknown as Record<string, unknown>,
      }),
    ).toEqual({ ok: false, error: "构成记录缺少结果数据。" });

    expect(
      deliverRecordsPage({
        _meta: { payload: { title: "缺少字段" } },
      }),
    ).toEqual({ ok: false, error: "构成记录的数据格式无效。" });
  });

  test("extractRecordQueryBase 仅保留服务端严格契约白名单键，并支持无 toolinput 回退提取", () => {
    const base = extractRecordQueryBase({
      run_id: "run_1",
      metric: "active_headcount",
      cell_coordinates: { dept: "研发" },
      bucket_idx: 0,
      time_override: { kind: "latest" },
      org_filter: { kind: "all" },
      record_set_id: "rs_active",
      title: "在职人员名单",
      extra_unknown: true,
    });
    expect(base).toEqual({
      run_id: "run_1",
      metric: "active_headcount",
      cell_coordinates: { dept: "研发" },
      bucket_idx: 0,
    });

    // 未收到 toolinput 时，从 toolresult 的 structuredContent 或 _meta.arguments 提取翻页参数
    const fromStructured = extractRecordQueryBaseFromToolResult({
      structuredContent: {
        record_set_id: "rs_active",
        title: "在职人员名单",
        total_matched: 25,
        data_as_of: "2026-07",
        run_id: "run_2",
        column: "headcount",
        cell_coordinates: { dept: "市场" },
      },
      _meta: { payload: sampleRecords },
    });
    expect(fromStructured).toEqual({
      run_id: "run_2",
      column: "headcount",
      cell_coordinates: { dept: "市场" },
    });

    const fromSummary = extractRecordQueryBase({
      run_id: "run_3",
      column: "headcount",
      summary: true,
    });
    expect(fromSummary).toEqual({
      run_id: "run_3",
      column: "headcount",
      summary: true,
      cell_coordinates: {},
    });

    // run_id 与 report_id 同时存在时视为非法来源
    expect(
      extractRecordQueryBase({
        run_id: "run_1",
        report_id: "rep_1",
        cell_coordinates: {},
      }),
    ).toBeNull();
  });

  test("buildInspectRecordsArgs 组装翻页/搜索/排序并固定 expected_as_of", () => {
    const base = extractRecordQueryBase({
      run_id: "run_1",
      column: "headcount",
      cell_coordinates: { dept: "研发" },
      bucket_idx: 0,
    });
    expect(base).not.toBeNull();
    if (!base) return;

    expect(
      buildInspectRecordsArgs(base, {
        search: "  张三 ",
        sort: { member: "employee_name", direction: "asc" },
        offset: 20,
        limit: 20,
        expectedAsOf: "2026-07",
      }),
    ).toEqual({
      run_id: "run_1",
      column: "headcount",
      cell_coordinates: { dept: "研发" },
      bucket_idx: 0,
      expected_as_of: "2026-07",
      search: "张三",
      sort: { member: "employee_name", direction: "asc" },
      offset: 20,
      limit: 20,
    });

    // 空搜索不传 search 字段，offset/limit 落在合法边界内
    expect(
      buildInspectRecordsArgs(base, {
        search: "   ",
        offset: -10,
        limit: 500,
      }),
    ).toEqual({
      run_id: "run_1",
      column: "headcount",
      cell_coordinates: { dept: "研发" },
      bucket_idx: 0,
      offset: 0,
      limit: 100,
    });
  });

  test("extractRecordQueryInitialOptions 与 runIdFrom 解析初始选项", () => {
    expect(
      extractRecordQueryInitialOptions({
        search: "李四",
        sort: { member: "employee_id", direction: "desc" },
        offset: 50,
        limit: 25,
      }),
    ).toEqual({
      search: "李四",
      sort: { member: "employee_id", direction: "desc" },
      offset: 50,
      limit: 25,
    });
    expect(runIdFrom({ run_id: " run_9 " })).toBe("run_9");
    expect(runIdFrom({ run_id: "" })).toBeUndefined();
  });
});
