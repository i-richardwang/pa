import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  defineCatalog,
  extractPolicy,
  governs,
  isDrillableSource,
  own,
  parsePolicy,
  policyMeet,
  safeSliceDimensions,
  structuralColumns,
} from "@pa/kernel";
import {
  effectiveFieldGrants,
  normalizeAccessPackSources,
  type AccessPack,
  type AccessPackSources,
  type AdminCatalogSource,
} from "@pa/server/console-protocol";
import {
  buildCreateAccessPackInput,
  buildUpdateAccessPackInput,
  configurableCatalogSources,
  createAccessPackForm,
  drilldownPiiColumns,
  formatStaleAccessPackSummary,
  hasAccessPackChanges,
  inspectStaleAccessPackRules,
  selectableBusinessColumns,
  setFieldAccess,
  summarizeAccessPack,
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
    {
      name: "employee_id",
      title: "员工编号",
      identity: true,
      scalar: "string",
      pii: false,
      structural: true,
    },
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
    {
      name: "employee_id",
      title: "员工编号",
      identity: true,
      scalar: "string",
      pii: false,
      structural: true,
    },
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
      "period_month",
      "department_name",
      "gender",
      "fte",
    ]);
    expect(selectableBusinessColumns(PLAN).map((c) => c.name)).toEqual(["planned_headcount"]);
    expect(drilldownPiiColumns(SNAPSHOT).map((c) => c.name)).toEqual(["employee_name"]);
    expect(drilldownPiiColumns(SURVEY)).toEqual([]);
  });

  test("按字段选择授权档位，清空后保留独立勾选的标识与默认汇总能力", () => {
    let sources = togglePackSource({}, SURVIVAL, true);
    expect(sources).toEqual({});
    sources = togglePackSource(sources, SNAPSHOT, true);
    expect(sources).toEqual({ employee_snapshot: { columns: [] } });
    const business = selectableBusinessColumns(SNAPSHOT);
    const fields = (...names: string[]) =>
      SNAPSHOT.columns.filter((column) => names.includes(column.name));
    sources = setFieldAccess(sources, SNAPSHOT, business, "analysis");
    expect(sources.employee_snapshot).toEqual({ columns: ["department_name", "gender", "fte"] });
    sources = setFieldAccess(
      sources,
      SNAPSHOT,
      fields("gender", "employee_id", "employee_name", "period_month"),
      "records",
    );
    expect(sources.employee_snapshot).toEqual({
      columns: ["department_name", "gender", "fte", "period_month", "employee_id"],
      record_columns: ["period_month", "employee_id", "gender"],
      drilldown_pii_columns: ["employee_name"],
    });
    sources = setFieldAccess(sources, SNAPSHOT, business, "none");
    expect(sources.employee_snapshot).toEqual({
      columns: ["employee_id"],
      record_columns: ["employee_id"],
      drilldown_pii_columns: ["employee_name"],
    });
    sources = setFieldAccess(sources, SNAPSHOT, fields("employee_id", "employee_name"), "none");
    expect(sources.employee_snapshot).toEqual({ columns: [] });
    expect(effectiveFieldGrants([{ sources }], CATALOG)[0]?.analysis).toEqual(["月份"]);
    sources = togglePackSource(sources, SURVEY, true);
    sources = setFieldAccess(sources, SURVEY, SURVEY.columns, "records");
    expect(sources.q12_survey).toEqual({ columns: [] });
    sources = togglePackSource(sources, SNAPSHOT, false);
    expect(sources).toEqual({ q12_survey: { columns: [] } });
  });

  test("全选明细只含可见字段，旧包隐藏字段只保留分析授权", () => {
    const source = {
      ...SNAPSHOT,
      columns: [
        ...SNAPSHOT.columns,
        {
          name: "organization",
          title: "所属组织",
          scalar: "string" as const,
          pii: false,
          structural: true,
        },
      ],
    };
    const fields = selectableBusinessColumns(source);
    const old = { employee_snapshot: { columns: ["department_id"], drilldown: true } };
    const sources = setFieldAccess(old, source, fields, "records");
    const pack = buildCreateAccessPackInput({ name: "花名册", description: "", sources }, [source]);
    expect(pack.sources.employee_snapshot?.columns).toContain("department_id");
    expect(pack.sources.employee_snapshot?.record_columns).toEqual([
      "department_name",
      "fte",
      "gender",
      "organization",
      "period_month",
    ]);
    expect(effectiveFieldGrants([pack], [source])[0]?.records).toEqual([
      "月份",
      "部门",
      "性别",
      "全职当量",
      "所属组织",
    ]);
    expect(summarizeAccessPack(pack, [source]).columnCount).toBe(5);
    const downgraded = setFieldAccess(sources, source, fields, "analysis");
    expect(summarizeAccessPack({ sources: downgraded }, [source]).drilldownCount).toBe(0);
    expect(
      normalizeAccessPackSources(downgraded, [source]).employee_snapshot?.record_columns,
    ).toBeUndefined();
    expect(effectiveFieldGrants([{ sources: downgraded }], [source])[0]?.records).toEqual([]);
  });

  test("个人标识被目录隐藏后不再计入明细，旧配置不会被重新授予", () => {
    const catalog = [
      {
        ...SNAPSHOT,
        columns: SNAPSHOT.columns.map((col) =>
          col.pii || col.identity ? { ...col, hidden: true } : col,
        ),
      },
    ];
    const pack = {
      sources: {
        employee_snapshot: {
          columns: ["employee_id"],
          record_columns: ["employee_id"],
          drilldown_pii_columns: ["employee_name"],
        },
      },
    };
    expect(summarizeAccessPack(pack, catalog).drilldownCount).toBe(0);
    expect(effectiveFieldGrants([pack], catalog)[0]?.records).toEqual([]);
    expect(normalizeAccessPackSources(pack.sources, catalog)).toEqual({
      employee_snapshot: { columns: ["employee_id"] },
    });
  });

  test("旧包新增仅汇总字段时保持原有明细范围，失效的明细字段不得自动补授", () => {
    const old = { employee_snapshot: { columns: ["gender"], drilldown: true } };
    const fresh = setFieldAccess(
      old,
      SNAPSHOT,
      SNAPSHOT.columns.filter((field) => field.name === "fte"),
      "analysis",
    );
    expect(fresh.employee_snapshot).toEqual({
      columns: ["gender", "fte"],
      record_columns: ["gender"],
    });
    const stale = { employee_snapshot: { columns: ["fte"], record_columns: ["gender"] } };
    expect(inspectStaleAccessPackRules(stale, CATALOG).sourceIssues[0]?.staleRecordColumns).toEqual(
      ["gender"],
    );
    expect(normalizeAccessPackSources(stale, CATALOG)).toEqual({
      employee_snapshot: { columns: ["fte"] },
    });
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
      "Q12 匿名敬业度：该表不支持查看明细；已失效实名字段（fake_pii）",
    ]);

    expect(normalizeAccessPackSources(raw, CATALOG)).toEqual({
      employee_snapshot: {
        columns: ["department_id", "gender", "internal_flag", "period_month"],
        record_columns: ["gender", "period_month"],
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
      setFieldAccess(
        withStructuralAndStale,
        SNAPSHOT,
        selectableBusinessColumns(SNAPSHOT),
        "analysis",
      ).employee_snapshot?.columns.toSorted(),
    ).toEqual(["department_name", "dropped_col", "fte", "gender", "internal_flag", "period_month"]);
    expect(
      setFieldAccess(withStructuralAndStale, SNAPSHOT, selectableBusinessColumns(SNAPSHOT), "none")
        .employee_snapshot?.columns,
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
        return [
          {
            id: source.id,
            title: source.title,
            role: source.role,
            privacy_tier: p.privacy_tier,
            time_grain: source.time_grain,
            supports_drilldown: isDrillableSource(source, p),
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
                  ...(cp.personal_identity && { identity: true }),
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
    const newPack = demoCatalogSources.reduce<AccessPackSources>((sources, source) => {
      if (!source.supports_drilldown) return sources;
      return setFieldAccess(
        togglePackSource(sources, source, true),
        source,
        selectableBusinessColumns(source),
        "records",
      );
    }, {});
    for (const id of ["employee_snapshot", "hire_events", "leave_events"]) {
      const rule = newPack[id]!;
      expect(rule.record_columns).toContain("organization_name");
      expect(rule.record_columns).toContain("department_name");
      expect(rule.record_columns).toContain(
        id === "employee_snapshot" ? "period_month" : "record_date",
      );
      expect(rule.record_columns).not.toContain("department_id");
      expect(rule.record_columns).not.toContain("department_id_path");
      expect(rule.record_columns).not.toContain("employee_id");
      expect(rule.drilldown_pii_columns).toBeUndefined();
    }
    for (const pack of seed.access_packs) {
      expect(normalizeAccessPackSources(pack.sources, demoCatalogSources)).toEqual(pack.sources);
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

  test("summarizeAccessPack 只根据已核对的目录展示字段与明细授权", () => {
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
      hasPersonalDetails: false,
      scopeText: "2 张表 · 3 个字段",
      drilldownText: "仅汇总",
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
    expect(summarizeAccessPack(withDrilldown, undefined).drilldownCount).toBe(0);
    expect(summarizeAccessPack(withDrilldown, CATALOG).hasPersonalDetails).toBe(true);
    expect(summarizeAccessPack(withDrilldown, CATALOG).drilldownText).toBe("1 张表可查明细");
    expect(summarizeAccessPack({ sources: {} }, CATALOG).scopeText).toBe("未配置数据表");
  });
});
