import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  defineCatalog,
  extractPolicy,
  governs,
  own,
  parsePolicy,
  policyMeet,
  safeSliceDimensions,
  structuralColumns,
} from "@pa/kernel";
import type {
  AccessPack,
  AccessPackSources,
  AdminCatalogSource,
} from "@pa/server/console-protocol";
import {
  buildCreateAccessPackInput,
  buildUpdateAccessPackInput,
  clearPackColumns,
  configurableCatalogSources,
  createAccessPackForm,
  drilldownPiiColumns,
  formatStaleAccessPackSummary,
  hasAccessPackChanges,
  inspectStaleAccessPackRules,
  normalizeAccessPackSources,
  selectableBusinessColumns,
  selectAllPackColumns,
  summarizeAccessPack,
  summarizePackInline,
  togglePackColumn,
  togglePackDrilldown,
  togglePackPiiColumn,
  togglePackSource,
  validStoredColumns,
} from "./access_packs_helpers";

const SNAPSHOT: AdminCatalogSource = {
  id: "employee_snapshot",
  title: "员工月度快照",
  role: "entity_state",
  privacy_tier: "governed_business",
  time_grain: "month",
  supports_drilldown: true,
  columns: [
    { name: "period_month", title: "月份", scalar: "string", pii: false, structural: true },
    { name: "employee_id", title: "员工编号", scalar: "string", pii: false, structural: true },
    {
      name: "department_id",
      title: "部门编码",
      scalar: "string",
      pii: false,
      structural: true,
      hidden: true,
    },
    { name: "department_name", title: "部门", scalar: "string", pii: false, structural: false },
    { name: "gender", title: "性别", scalar: "string", pii: false, structural: false },
    { name: "fte", title: "全职当量", scalar: "number", pii: false, structural: false },
    {
      name: "internal_flag",
      title: "内部标记",
      scalar: "string",
      pii: false,
      structural: false,
      hidden: true,
    },
    { name: "employee_name", title: "员工姓名", scalar: "string", pii: true, structural: false },
  ],
};

const SURVIVAL: AdminCatalogSource = {
  id: "employment_survival",
  title: "在职存续流",
  role: "entity_survival",
  privacy_tier: "governed_business",
  time_grain: "month",
  supports_drilldown: false,
  columns: [
    { name: "period_month", title: "月份", scalar: "string", pii: false, structural: true },
    { name: "employee_id", title: "员工编号", scalar: "string", pii: false, structural: true },
  ],
};

const PLAN: AdminCatalogSource = {
  id: "headcount_plan",
  title: "编制计划",
  role: "org_aggregate",
  privacy_tier: "governed_business",
  time_grain: "quarter",
  supports_drilldown: false,
  columns: [
    { name: "period_month", title: "月份", scalar: "string", pii: false, structural: true },
    {
      name: "planned_headcount",
      title: "计划编制",
      scalar: "number",
      pii: false,
      structural: false,
    },
  ],
};

const SURVEY: AdminCatalogSource = {
  id: "q12_survey",
  title: "Q12 匿名敬业度",
  role: "anonymous_survey",
  privacy_tier: "strict_anonymous",
  time_grain: "quarter",
  supports_drilldown: false,
  k_anonymity: 5,
  safe_slice_dimensions: ["wave_month"],
  columns: [
    { name: "wave_month", title: "波次", scalar: "string", pii: false, structural: true },
    { name: "q01_score", title: "Q01 得分", scalar: "number", pii: false, structural: false },
  ],
};

const CATALOG = [SNAPSHOT, SURVIVAL, PLAN, SURVEY];

describe("access_packs_helpers", () => {
  test("过滤 entity_survival、区分存储有效非实名列、可选业务列与实名列", () => {
    expect(configurableCatalogSources(CATALOG).map((s) => s.id)).toEqual([
      "employee_snapshot",
      "headcount_plan",
      "q12_survey",
    ]);
    expect(validStoredColumns(SNAPSHOT).map((c) => c.name)).toEqual([
      "period_month",
      "employee_id",
      "department_id",
      "department_name",
      "gender",
      "fte",
      "internal_flag",
    ]);
    expect(selectableBusinessColumns(SNAPSHOT).map((c) => c.name)).toEqual([
      "department_name",
      "gender",
      "fte",
    ]);
    expect(drilldownPiiColumns(SNAPSHOT).map((c) => c.name)).toEqual(["employee_name"]);
    expect(drilldownPiiColumns(SURVEY)).toEqual([]);
  });

  test("切换数据表、全选/清空当前列、切换下钻时同步清理实名列", () => {
    let sources = togglePackSource({}, SURVIVAL, true);
    expect(sources).toEqual({});

    sources = togglePackSource(sources, SNAPSHOT, true);
    expect(sources).toEqual({ employee_snapshot: { columns: [] } });

    sources = selectAllPackColumns(sources, SNAPSHOT);
    expect(sources.employee_snapshot?.columns).toEqual(["department_name", "fte", "gender"]);

    sources = togglePackColumn(sources, "employee_snapshot", "fte", false);
    expect(sources.employee_snapshot?.columns).toEqual(["department_name", "gender"]);

    sources = togglePackDrilldown(sources, SNAPSHOT, true);
    sources = togglePackPiiColumn(sources, "employee_snapshot", "employee_name", true);
    expect(sources.employee_snapshot).toEqual({
      columns: ["department_name", "gender"],
      drilldown: true,
      drilldown_pii_columns: ["employee_name"],
    });

    // 清空业务列不影响下钻与实名列
    sources = clearPackColumns(sources, "employee_snapshot", SNAPSHOT);
    expect(sources.employee_snapshot).toEqual({
      columns: [],
      drilldown: true,
      drilldown_pii_columns: ["employee_name"],
    });

    // 取消下钻时同步清空 drilldown_pii_columns
    sources = togglePackDrilldown(sources, SNAPSHOT, false);
    expect(sources.employee_snapshot).toEqual({ columns: [] });

    // 不支持下钻的表忽略下钻切换
    sources = togglePackSource(sources, SURVEY, true);
    sources = togglePackDrilldown(sources, SURVEY, true);
    expect(sources.q12_survey).toEqual({ columns: [] });

    // 关闭整张表
    sources = togglePackSource(sources, SNAPSHOT, false);
    expect(sources).toEqual({ q12_survey: { columns: [] } });
  });

  test("createAccessPackForm 保留原规则不静默裁剪，合法结构/隐藏列不误报失效，仅真正下线或实名列标记失效", () => {
    const raw = {
      employee_snapshot: {
        columns: [
          "period_month",
          "department_id",
          "internal_flag",
          "gender",
          "dropped_col",
          "employee_name",
          "gender",
        ],
        drilldown: true,
        drilldown_pii_columns: ["employee_name", "dropped_pii", "gender"],
      },
      employment_survival: { columns: ["period_month"] },
      ghost_source: { columns: ["x"] },
      q12_survey: {
        columns: ["q01_score", "wave_month"],
        drilldown: true,
        drilldown_pii_columns: ["fake_pii"],
      },
    };

    const existing: AccessPack = {
      id: "pack_1",
      revision: 3,
      name: "综合包",
      description: "原始说明",
      sources: raw,
      user_count: 2,
      created_at: "2026-12-01T00:00:00Z",
      updated_at: "2026-12-01T00:00:00Z",
    };

    const form = createAccessPackForm(existing);
    expect(form.sources).toEqual(raw);
    expect(form.sources).not.toBe(existing.sources);

    const stale = inspectStaleAccessPackRules(form.sources, CATALOG);
    expect(stale).toEqual({
      hasStaleRules: true,
      unknownSources: ["employment_survival", "ghost_source"],
      sourceIssues: [
        {
          sourceId: "employee_snapshot",
          sourceTitle: "员工月度快照",
          staleColumns: ["dropped_col", "employee_name"],
          unsupportedDrilldown: false,
          stalePiiColumns: ["dropped_pii", "gender"],
        },
        {
          sourceId: "q12_survey",
          sourceTitle: "Q12 匿名敬业度",
          staleColumns: [],
          unsupportedDrilldown: true,
          stalePiiColumns: ["fake_pii"],
        },
      ],
    });
    expect(formatStaleAccessPackSummary(stale)).toEqual([
      "已下线或不可配置的数据表：employment_survival、ghost_source",
      "员工月度快照：已失效业务字段（dropped_col、employee_name）；已失效实名字段（dropped_pii、gender）",
      "Q12 匿名敬业度：该表不再支持实名明细下钻；已失效实名字段（fake_pii）",
    ]);

    expect(normalizeAccessPackSources(raw, CATALOG)).toEqual({
      employee_snapshot: {
        columns: ["department_id", "gender", "internal_flag", "period_month"],
        drilldown: true,
        drilldown_pii_columns: ["employee_name"],
      },
      q12_survey: {
        columns: ["q01_score", "wave_month"],
      },
    });

    // 全选与清空业务列快捷操作仅作用于可选业务列，保留合法结构/隐藏列与失效列
    const withStructuralAndStale = {
      employee_snapshot: { columns: ["period_month", "internal_flag", "gender", "dropped_col"] },
    };
    expect(
      selectAllPackColumns(withStructuralAndStale, SNAPSHOT).employee_snapshot?.columns,
    ).toEqual(["department_name", "dropped_col", "fte", "gender", "internal_flag", "period_month"]);
    expect(
      clearPackColumns(withStructuralAndStale, "employee_snapshot", SNAPSHOT).employee_snapshot
        ?.columns,
    ).toEqual(["period_month", "internal_flag", "dropped_col"]);
  });

  test("Demo 预设的 3 个权限包对照真实 Demo 目录元数据全部无失效规则", () => {
    const repoRoot = resolve(import.meta.dir, "../../../..");
    const catalog = defineCatalog(
      Bun.YAML.parse(readFileSync(resolve(repoRoot, "demo/catalog.yml"), "utf8")),
    );
    const policy = policyMeet(
      extractPolicy(catalog),
      parsePolicy(Bun.YAML.parse(readFileSync(resolve(repoRoot, "demo/policy.yml"), "utf8"))),
    );
    const demoCatalogSources: AdminCatalogSource[] = Object.entries(catalog.sources).flatMap(
      ([id, source]) => {
        const p = own(policy.sources, id);
        if (!p || !governs(source, p)) return [];
        const structural = new Set(structuralColumns(source));
        const slices = safeSliceDimensions(source, p);
        const drillable =
          (source.role === "entity_state" ||
            source.role === "entity_event" ||
            source.role === "process_event") &&
          p.privacy_tier !== "strict_anonymous";
        return [
          {
            id: source.id,
            title: source.title,
            role: source.role,
            privacy_tier: p.privacy_tier,
            time_grain: source.time_grain,
            supports_drilldown: drillable,
            ...(p.k_anonymity > 0 && { k_anonymity: p.k_anonymity }),
            ...(slices.length > 0 && { safe_slice_dimensions: slices }),
            columns: Object.entries(source.columns).flatMap(([name, spec]) => {
              const cp = own(p.columns, name);
              if (!cp) return [];
              return [
                {
                  name,
                  title: spec.title,
                  scalar: spec.scalar,
                  pii: cp.pii,
                  structural: structural.has(name),
                  ...(spec.hidden !== undefined && { hidden: spec.hidden }),
                  ...(spec.description !== undefined && { description: spec.description }),
                },
              ];
            }),
          },
        ];
      },
    );
    const seed = JSON.parse(readFileSync(resolve(repoRoot, "demo/seed.json"), "utf8")) as {
      access_packs: Array<{ id: string; sources: AccessPackSources }>;
    };
    expect(seed.access_packs.map((pack) => pack.id).sort()).toEqual([
      "core_hr",
      "employee_drilldown",
      "headcount_plan",
    ]);
    for (const pack of seed.access_packs) {
      expect(inspectStaleAccessPackRules(pack.sources, demoCatalogSources)).toEqual({
        hasStaleRules: false,
        unknownSources: [],
        sourceIssues: [],
      });
    }
  });

  test("构建新建与更新载荷：仅改名称/说明时省略 sources 并始终携带 revision", () => {
    const base = {
      name: "  基础包  ",
      description: "   ",
      sources: { headcount_plan: { columns: ["planned_headcount"] } },
    };
    expect(buildCreateAccessPackInput(base, CATALOG)).toEqual({
      name: "基础包",
      sources: { headcount_plan: { columns: ["planned_headcount"] } },
    });

    const editing = { revision: 4, name: "基础包", description: "原说明" };
    expect(
      hasAccessPackChanges(
        editing,
        { name: "基础包", description: "原说明", sources: base.sources },
        false,
      ),
    ).toBe(false);

    // 仅清空说明、未改规则：即使未传 catalogSources，也不携带 sources 字段
    const descOnly = buildUpdateAccessPackInput(
      editing,
      { name: "基础包", description: "   ", sources: base.sources },
      { includeSources: false },
    );
    expect(descOnly).toEqual({
      revision: 4,
      description: "",
    });
    expect("sources" in descOnly).toBe(false);

    // 仅改名称
    const nameOnly = buildUpdateAccessPackInput(
      editing,
      { name: "基础包新名", description: "原说明", sources: base.sources },
      { includeSources: false },
    );
    expect(nameOnly).toEqual({
      revision: 4,
      name: "基础包新名",
    });
    expect("sources" in nameOnly).toBe(false);

    // 修改规则时携带规范化后的 sources 与 revision
    expect(
      buildUpdateAccessPackInput(
        editing,
        { name: "基础包", description: "原说明", sources: base.sources },
        { includeSources: true, catalogSources: CATALOG },
      ),
    ).toEqual({
      revision: 4,
      sources: { headcount_plan: { columns: ["planned_headcount"] } },
    });

    // includeSources=true 但目录未就绪时显式拒绝
    expect(() => buildUpdateAccessPackInput(editing, base, { includeSources: true })).toThrow(
      "更新数据表规则需要已加载的目录元数据",
    );
  });

  test("summarizeAccessPack 与 summarizePackInline 格式化表数、字段数与下钻状态", () => {
    const aggOnly = {
      sources: {
        employee_snapshot: { columns: ["period_month", "gender", "fte"] },
        q12_survey: { columns: ["q01_score"] },
      },
    };
    expect(summarizeAccessPack(aggOnly, CATALOG)).toEqual({
      sourceCount: 2,
      columnCount: 3,
      sourceTitles: ["员工月度快照", "Q12 匿名敬业度"],
      drilldownCount: 0,
      drilldownTitles: [],
      scopeText: "2 张表 · 3 个字段",
      drilldownText: "仅聚合",
    });
    expect(summarizePackInline(aggOnly, CATALOG)).toBe("2 张表 · 仅聚合");

    // 目录未加载（undefined）时回退展示原始配置计数
    expect(summarizeAccessPack(aggOnly, undefined)).toEqual({
      sourceCount: 2,
      columnCount: 4,
      sourceTitles: ["employee_snapshot", "q12_survey"],
      drilldownCount: 0,
      drilldownTitles: [],
      scopeText: "2 张表 · 4 个字段",
      drilldownText: "仅聚合",
    });

    const withDrilldown = {
      sources: {
        employee_snapshot: {
          columns: ["gender"],
          drilldown: true,
          drilldown_pii_columns: ["employee_name"],
        },
      },
    };
    expect(summarizeAccessPack(withDrilldown, CATALOG).drilldownText).toBe("可下钻 1 张表");
    expect(summarizePackInline(withDrilldown, CATALOG)).toBe("1 张表 · 可下钻 1 张表");
    expect(summarizeAccessPack({ sources: {} }, CATALOG).scopeText).toBe("未配置数据表");
  });
});
