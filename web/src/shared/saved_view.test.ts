import { describe, expect, test } from "bun:test";
import { type ArtifactView, classifyPinIntent } from "@pa/server/console-protocol";
import type { CrystalBoxPayload } from "@pa/kernel/protocol";
import {
  applySaveIntent,
  boardPin,
  artifactHasDrift,
  artifactMetricSummary,
  hasDiagnosticComparison,
  savedViewContexts,
  artifactModeBadge,
  defaultPinForm,
  filterArtifacts,
  saveArtifactInput,
} from "./saved_view";

const payload = {
  run_id: "run_1",
  view_spec: {
    id: "view_00000000",
    title: "在职人数",
    space: "personal",
    metrics: [{ unit_id: "active_headcount", version: "1.0.0" }],
  },
  trust_badge: "derived",
  title: "在职人数",
  clock: { kind: "latest" },
  meta: { clock_points: ["2026-11"] },
  columns: [
    { key: "period_month", title: "月份", scalar: "string", role: "clock", suppressible: false },
    { key: "org_name", title: "组织", scalar: "string", role: "dimension", suppressible: false },
    { key: "headcount", title: "人数", scalar: "number", role: "measure", suppressible: true },
  ],
  rows: [
    {
      period_month: { value: "2026-11" },
      org_name: { value: "Org A" },
      headcount: { value: null, suppressed: true },
    },
    {
      period_month: { value: "2026-11" },
      org_name: { value: "Org B" },
      headcount: { value: 42 },
    },
  ],
} as unknown as CrystalBoxPayload;

const artifact = {
  id: "a1",
  title: "研发在职人数",
  owner: "self",
  visibility: "private",
  archived: false,
  updated_at: "2026-12-01T00:00:00Z",
  logic_pin: {
    mode: "pinned",
    metrics: [{ unit_id: "active_headcount", version: "1.0.0", status: "certified" }],
    logic_digest: "d",
  },
  vintage_pin: { mode: "latest", publication_version: "v2", effective_watermarks: {} },
  clock_pin: { mode: "fixed", clock_spec: { kind: "latest" }, resolved_points: ["2026-11"] },
  drift: {
    artifact_id: "a1",
    logic: {
      status: "current",
      unit_id: "active_headcount",
      resolved_version: "1.0.0",
      latest_version: "1.0.0",
    },
    vintage: { status: "following", resolved_vintage: "v2", current_vintage: "v2" },
    clock: { mode: "fixed", resolved: { kind: "latest" } },
  },
} as unknown as ArtifactView;

describe("saved_view", () => {
  test("同名同说明的已存视图用不同的观察期区分，排除归档项", () => {
    const prior = {
      ...artifact,
      id: "earlier",
      clock_pin: { ...artifact.clock_pin, resolved_points: ["2026-10"] },
    };
    const contexts = savedViewContexts([artifact, prior]);
    expect(contexts.get("a1")).toContain("11月");
    expect(contexts.get("earlier")).toContain("10月");
    expect(savedViewContexts([artifact, { ...prior, archived: true }]).size).toBe(0);
  });
  test("saveArtifactInput 默认随数据更新，仅在相对时点模式下携带 relative_clock", () => {
    const form = defaultPinForm(payload);
    expect(saveArtifactInput("run_1", form)).toEqual({
      run_id: "run_1",
      title: "在职人数",
      visibility: "private",
      logic_mode: "pinned",
      vintage_mode: "latest",
      clock_mode: "relative",
      relative_clock: { kind: "latest" },
    });
    expect(saveArtifactInput("run_1", applySaveIntent(form, "snapshot", payload))).toEqual({
      run_id: "run_1",
      title: "在职人数",
      visibility: "private",
      logic_mode: "pinned",
      vintage_mode: "pinned",
      clock_mode: "fixed",
    });
    expect(
      saveArtifactInput("run_1", {
        ...form,
        clock_mode: "relative",
        relative: { kind: "trailing", count: 12, unit: "month" },
      }).relative_clock,
    ).toEqual({ kind: "trailing", count: 12, unit: "month" });
  });

  test("存为视图时带上作者说明，也能明确清空", () => {
    const form = defaultPinForm({
      ...payload,
      view_spec: { ...payload.view_spec, description: "离职数包含其他离职" },
    });
    expect(form.description).toBe("离职数包含其他离职");
    expect(saveArtifactInput("run_1", { ...form, description: "  " }).description).toBe("");
    expect(saveArtifactInput("run_1", defaultPinForm(payload))).not.toHaveProperty("description");
  });

  test("读者选过的展示方式随存视图与上板一起带上，没选过时不写", () => {
    const presentation = {
      default_view: "chart",
      plot: { kind: "rank", measure: "headcount" },
    } as const;
    const form = defaultPinForm(payload);
    const tile = { title: "上板视图", visibility: "private", intent: "live" } as const;
    expect(saveArtifactInput("run_1", form, presentation).presentation).toEqual(presentation);
    expect(boardPin(payload, { ...tile, presentation }).artifact.presentation).toEqual(
      presentation,
    );
    expect(saveArtifactInput("run_1", form)).not.toHaveProperty("presentation");
    expect(boardPin(payload, tile).artifact).not.toHaveProperty("presentation");
    expect(
      saveArtifactInput("run_1", form, undefined, { dropComparison: true }).drop_comparison,
    ).toBe(true);
    expect(saveArtifactInput("run_1", form)).not.toHaveProperty("drop_comparison");
    expect(hasDiagnosticComparison(payload)).toBe(false);
    expect(
      hasDiagnosticComparison({
        ...payload,
        comparison: { kind: "run" } as CrystalBoxPayload["comparison"],
      }),
    ).toBe(true);
    expect(
      hasDiagnosticComparison({
        ...payload,
        view_spec: { ...payload.view_spec, compare_to: "yoy" },
        comparison: { kind: "yoy" } as CrystalBoxPayload["comparison"],
      }),
    ).toBe(false);
  });

  test("applySaveIntent 与 classifyPinIntent 支持随数据更新与固定不变双意图及自动匹配相对时钟", () => {
    const certifiedPayload = {
      ...payload,
      trust_badge: "certified" as const,
      clock: { kind: "range" as const, from: "2026-06", to: "2026-11", grain: "month" as const },
      meta: { clock_points: ["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"] },
    } as unknown as CrystalBoxPayload;
    const base = defaultPinForm(certifiedPayload);
    const dynamic = applySaveIntent(base, "live", certifiedPayload);
    expect(dynamic.logic_mode).toBe("follow");
    expect(dynamic.vintage_mode).toBe("latest");
    expect(dynamic.clock_mode).toBe("relative");
    expect(dynamic.relative).toEqual({ kind: "trailing", count: 6, unit: "month" });
    expect(classifyPinIntent(dynamic, "certified")).toBe("live");

    const snapshot = applySaveIntent(dynamic, "snapshot", certifiedPayload);
    expect(snapshot.logic_mode).toBe("pinned");
    expect(snapshot.vintage_mode).toBe("pinned");
    expect(snapshot.clock_mode).toBe("fixed");
    expect(classifyPinIntent(snapshot, "certified")).toBe("snapshot");

    expect(classifyPinIntent({ ...snapshot, vintage_mode: "latest" }, "certified")).toBe("custom");

    expect(defaultPinForm({ ...payload, trust_badge: "draft" }).logic_mode).toBe("pinned");
    const derivedDynamic = applySaveIntent(defaultPinForm(payload), "live", payload);
    expect(derivedDynamic.logic_mode).toBe("pinned");
    expect(derivedDynamic.vintage_mode).toBe("latest");
    expect(derivedDynamic.clock_mode).toBe("relative");
    expect(classifyPinIntent(derivedDynamic, "derived")).toBe("live");
    expect(classifyPinIntent(derivedDynamic, "certified")).toBe("custom");
  });

  test("boardPin 按看板匹配锁定与可见范围，并按结果形状给出瓦片尺寸", () => {
    const kpi = {
      ...payload,
      columns: [
        { key: "hc", title: "在职人数", scalar: "number", role: "measure", suppressible: true },
      ],
      rows: [{ hc: { value: 1200 } }],
    } as unknown as CrystalBoxPayload;
    const pin = (card: CrystalBoxPayload, intent: "live" | "snapshot" = "live") =>
      boardPin(card, { title: "上板视图", visibility: "shared", intent });
    expect(pin(kpi).size).toEqual({ w: 4, h: 4 });

    const wide = {
      ...payload,
      columns: [
        { key: "org", title: "组织", scalar: "string", role: "dimension", suppressible: false },
        { key: "m1", title: "人数", scalar: "number", role: "measure", suppressible: true },
        { key: "m2", title: "FTE", scalar: "number", role: "measure", suppressible: true },
        { key: "m3", title: "离职率", scalar: "number", role: "measure", suppressible: true },
        { key: "m4", title: "敬业度", scalar: "number", role: "measure", suppressible: true },
      ],
    } as unknown as CrystalBoxPayload;
    expect(pin(wide).size).toEqual({ w: 12, h: 8 });
    expect(pin(payload).size).toEqual({ w: 6, h: 8 });
    expect(pin(payload, "snapshot").artifact).toEqual({
      run_id: "run_1",
      title: "上板视图",
      visibility: "shared",
      logic_mode: "pinned",
      vintage_mode: "pinned",
      clock_mode: "fixed",
    });
  });

  test("artifactMetricSummary 以业务名称概括视图的指标，不露出合成 ID", () => {
    const showing = (...titles: string[]) =>
      artifactMetricSummary({
        ...artifact,
        logic_pin: {
          ...artifact.logic_pin,
          metrics: titles.map((title) => ({
            unit_id: "u",
            version: "1",
            status: "certified",
            title,
          })),
        },
      });
    expect(artifactMetricSummary(artifact)).toBe("active_headcount");
    expect(showing("在职人数")).toBe("在职人数");
    expect(showing("在职人数", "离职率")).toBe("在职人数 + 离职率");
    expect(showing("在职人数", "离职率", "认同度")).toBe("在职人数 等 3 项指标");
  });

  test("artifactModeBadge 以业务状态概括三个锁定", () => {
    const rolling = {
      ...artifact,
      clock_pin: { ...artifact.clock_pin, mode: "relative" as const },
    };
    expect(artifactModeBadge(rolling).label).toBe("自定义更新");
    expect(
      artifactModeBadge({
        ...rolling,
        logic_pin: {
          ...rolling.logic_pin,
          metrics: [{ unit_id: "active_headcount", version: "1.0.0", status: "derived" }],
        },
      }).label,
    ).toBe("随数据更新");
    expect(artifactModeBadge(artifact)).toEqual({ label: "自定义更新", tone: "neutral" });
    expect(
      artifactModeBadge({
        ...artifact,
        vintage_pin: { ...artifact.vintage_pin, mode: "pinned" },
      }),
    ).toEqual({ label: "固定不变 · 2026年11月", tone: "success" });
    expect(
      artifactModeBadge({
        ...artifact,
        logic_pin: { ...artifact.logic_pin, mode: "follow" },
        vintage_pin: { ...artifact.vintage_pin, mode: "latest" },
        clock_pin: { ...artifact.clock_pin, mode: "relative" },
      }),
    ).toEqual({ label: "随数据更新", tone: "neutral" });
  });

  test("artifactHasDrift 只看逻辑、数据与依赖，不看时点", () => {
    expect(artifactHasDrift(artifact)).toBe(false);
    const drifted = {
      ...artifact,
      drift: {
        ...artifact.drift,
        closure: { status: "drifted", recorded_digest: "a", current_digest: "b" },
      },
    } as ArtifactView;
    expect(artifactHasDrift(drifted)).toBe(true);
    expect(artifactHasDrift({ ...artifact, drift: { status: "unavailable", message: "x" } })).toBe(
      false,
    );
  });

  test("filterArtifacts 按标题、说明与指标匹配，并排除已归档视图", () => {
    const views = [artifact, { ...artifact, id: "a2", archived: true }];
    for (const keyword of ["研发", "ACTIVE_HEAD", ""])
      expect(filterArtifacts(views, keyword).map((view) => view.id)).toEqual(["a1"]);
    expect(filterArtifacts(views, "离职")).toEqual([]);
  });
});
