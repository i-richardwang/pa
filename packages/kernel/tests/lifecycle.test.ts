import assert from "node:assert/strict";
import { afterAll, describe, test } from "bun:test";
import { derivedDiff } from "../src/engine/diff.ts";
import { certify, unfold, UnitRegistry, type ValidationContext } from "../src/engine/lifecycle.ts";
import { executeUnit, verifyAssertions } from "../src/engine/executor.ts";
import { KernelError } from "../src/protocol/types.ts";
import { formatRowStep } from "../src/protocol/reading.ts";
import { typeCheck } from "../src/engine/type_checker.ts";
import { parseUnit, type AnalysisUnit } from "../src/engine/ir.ts";
import type { ClockSpec } from "../src/protocol/clock.ts";
import {
  buildFixture,
  lit,
  promotedTurnover,
  plain,
  promotedRetentionDraft,
  sealRetention,
  unit,
  VIEWERS,
  ytdTurnoverUnit,
} from "./fixture.ts";

const fx = await buildFixture();
afterAll(() => fx.cleanup());
const NOV: ClockSpec = { kind: "point", at: "2026-11" };

function validation(registry: UnitRegistry): ValidationContext & { clock: ClockSpec } {
  return { catalog: fx.catalog, registry, viewer: VIEWERS.all, clock: NOV, manifest: fx.manifest };
}

async function rows(unit: AnalysisUnit, registry: UnitRegistry, params?: Record<string, unknown>) {
  const run = await executeUnit({ ...validation(registry), instance: fx.instance, unit, params });
  if (!run.ok) assert.fail(JSON.stringify(run.diagnostics));
  return plain(run.result.rows);
}

const errorCodes = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    if (error instanceof KernelError) return error.diagnostics.map((d) => d.code);
    throw error;
  }
  return [];
};

describe("UnitRegistry", () => {
  test("an overlay resolves one or many local units without listing them or touching its base", () => {
    const base = new UnitRegistry();
    base.register(ytdTurnoverUnit());
    const localA = { ...promotedRetentionDraft(), id: "local_a", version: "draft" };
    const localB = {
      ...promotedRetentionDraft(),
      id: "local_b",
      title: "局部留存 B",
      version: "1",
    };
    const localAUpdated = { ...localA, title: "局部留存 A（更新）" };

    const single = base.overlay(localA);
    for (const registry of [single, single.clone()]) {
      assert.equal(registry.resolve(localA.id), localA);
      assert.equal(registry.resolve(localA.id, "draft"), localA);
      assert.equal(registry.resolve(localA.id, "1"), undefined);
      assert.ok(registry.resolve("ytd_voluntary_turnover_rate"));
      assert.deepEqual(registry.listSpace("personal"), []);
      assert.deepEqual(registry.versions(localA.id), []);
    }
    assert.equal(base.resolve(localA.id), undefined);

    // Multiple local definitions via array or chained overlay, with idempotent overwrite by id.
    const batch = base.overlay([localA, localB]);
    const chained = base.overlay(localA).overlay(localB);
    for (const registry of [batch, chained, batch.clone()]) {
      assert.equal(registry.resolve(localA.id), localA);
      assert.equal(registry.resolve(localB.id), localB);
      assert.equal(registry.resolve(localB.id, "1"), localB);
      assert.equal(registry.resolve(localB.id, "2"), undefined);
      assert.deepEqual(
        registry.listCertified().map((u) => u.id),
        ["ytd_voluntary_turnover_rate"],
      );
      assert.deepEqual(registry.listSpace("personal"), []);
      assert.deepEqual(
        registry.listSpace("certified").map((u) => u.id),
        ["ytd_voluntary_turnover_rate"],
      );
      assert.deepEqual(registry.versions(localA.id), []);
      assert.deepEqual(registry.versions(localB.id), []);
    }

    const overwritten = batch.overlay(localAUpdated);
    assert.equal(overwritten.resolve(localA.id), localAUpdated);
    assert.equal(overwritten.resolve(localB.id), localB);
    assert.equal(batch.resolve(localA.id), localA);

    const emptyOverlay = batch.overlay([]);
    assert.equal(emptyOverlay.resolve(localA.id), localA);
    assert.equal(emptyOverlay.resolve(localB.id), localB);
    assert.equal(base.resolve(localB.id), undefined);
  });

  test("register and certify reject reserved metric ids", () => {
    for (const id of ["local", "local_", "local_x", "view_1234abcd"]) {
      const registry = new UnitRegistry();
      const localDraft = { ...promotedRetentionDraft(), id };
      assert.deepEqual(
        errorCodes(() => registry.register(localDraft)),
        ["LIFECYCLE_INVALID"],
      );
      const certifiedDefault = certify(localDraft, {
        version: "1",
        validation: validation(registry),
      });
      assert.ok(
        !certifiedDefault.ok && certifiedDefault.diagnostics[0]?.code === "LIFECYCLE_INVALID",
      );
      const certifiedRenamed = certify(promotedRetentionDraft(), {
        id,
        version: "1",
        validation: validation(registry),
      });
      assert.ok(
        !certifiedRenamed.ok && certifiedRenamed.diagnostics[0]?.code === "LIFECYCLE_INVALID",
      );
    }
  });

  test("separates certified discovery from personal space", () => {
    const registry = new UnitRegistry();
    registry.register(ytdTurnoverUnit());
    registry.register(promotedRetentionDraft());
    assert.deepEqual(
      registry.listCertified().map((u) => u.id),
      ["ytd_voluntary_turnover_rate"],
    );
    assert.deepEqual(
      registry.listSpace("personal").map((u) => u.id),
      ["promoted_retention"],
    );
    assert.deepEqual(
      errorCodes(() => registry.register({ ...ytdTurnoverUnit("3"), space: "personal" })),
      ["LIFECYCLE_INVALID"],
    );
  });

  test("resolves the latest version unless a version is pinned", () => {
    const registry = new UnitRegistry();
    registry.register(ytdTurnoverUnit("1"));
    registry.register(ytdTurnoverUnit("2", ["voluntary", "mutual"]));
    assert.equal(registry.resolve("ytd_voluntary_turnover_rate")?.version, "2");
    assert.equal(registry.resolve("ytd_voluntary_turnover_rate", "1")?.version, "1");
    assert.deepEqual(registry.versions("ytd_voluntary_turnover_rate"), ["1", "2"]);
  });
});

describe("certify", () => {
  test("探索中的比值默认显示原值，只有声明了单位才能发布", () => {
    const draft = promotedRetentionDraft();
    const last = draft.nodes.at(-1)!;
    assert.ok(last.op === "aggregate");
    const rate = last.measures.retention_rate!;
    delete rate.value_unit;
    const context = validation(new UnitRegistry());
    const checked = typeCheck({ ...context, unit: draft });
    assert.ok(checked.ok);
    assert.equal(
      checked.checked.output_columns.find((c) => c.key === "retention_rate")?.value_unit,
      "number",
    );
    const publish = () => certify(draft, { version: "1", validation: context });
    const missing = publish();
    assert.ok(!missing.ok);
    assert.match(missing.diagnostics[0]!.message, /retention_rate.*value_unit/);
    rate.value_unit = "number";
    assert.equal(publish().ok, true);
  });
  test("seals a draft as a certified unit without touching what it computes", async () => {
    const registry = new UnitRegistry();
    const draft = promotedRetentionDraft();
    const sealed = sealRetention(fx, registry);
    assert.deepEqual(sealed, { ...draft, version: "1", status: "certified", space: "certified" });
    assert.equal(registry.listCertified()[0]?.id, draft.id);
    assert.deepEqual(await rows(sealed, registry), await rows(draft, registry));
  });

  test("a call of the sealed unit answers as the unit itself does under the same params", async () => {
    const registry = new UnitRegistry();
    const sealed = sealRetention(fx, registry);
    const args = { promo_year: lit(2024) };
    const caller = unit("caller", [{ id: "c", op: "call", unit_id: sealed.id, args }], "c");
    const called = await rows(caller, registry);
    assert.deepEqual(called, await rows(sealed, registry, { promo_year: 2024 }));
    assert.notDeepEqual(called, await rows(sealed, registry));
  });

  test("pins every call to the certified version it resolves to and rejects any other callee", () => {
    const registry = new UnitRegistry();
    const caller = unit(
      "caller",
      [{ id: "c", op: "call", unit_id: "promoted_retention", args: {} }],
      "c",
    );
    const seal = () => certify(caller, { version: "1", validation: validation(registry) });
    const codes = (result: ReturnType<typeof seal>) =>
      result.ok ? [] : result.diagnostics.map((d) => d.code);
    assert.deepEqual(codes(seal()), ["REFERENCE_UNKNOWN"]);
    const drafted = new UnitRegistry();
    drafted.register(promotedRetentionDraft());
    assert.deepEqual(codes(certify(caller, { version: "1", validation: validation(drafted) })), [
      "LIFECYCLE_INVALID",
    ]);
    sealRetention(fx, registry);
    const sealed = seal();
    assert.ok(sealed.ok);
    assert.partialDeepStrictEqual(sealed.unit.nodes, [{ id: "c", version: "1" }]);
  });

  test("rejects a unit that is already certified or fails type checking", () => {
    const registry = new UnitRegistry();
    const again = certify(sealRetention(fx, registry), {
      version: "2",
      validation: validation(registry),
    });
    assert.ok(!again.ok && again.diagnostics[0]!.code === "LIFECYCLE_INVALID");
    const leaky = promotedRetentionDraft();
    leaky.nodes = leaky.nodes.map((n) =>
      n.id === "agg" ? { ...n, group_by: ["employee_id"] } : n,
    ) as AnalysisUnit["nodes"];
    const rejected = certify(leaky, { version: "1", validation: validation(registry) });
    assert.ok(
      !rejected.ok && rejected.diagnostics.some((d) => d.code === "IDENTITY_LEAK_FORBIDDEN"),
    );
  });

  test("the regression assertions a unit carries are verified against live data", async () => {
    const registry = new UnitRegistry();
    const promoted = Number((await rows(promotedRetentionDraft(), registry))[0]!.promoted);
    const expecting = (id: string, expect: number) => ({
      id,
      description: "2025 年晋升人数",
      clock: NOV,
      column: "promoted",
      expect,
    });
    const sealed = sealRetention(fx, registry, {
      ...promotedRetentionDraft(),
      assertions: [expecting("cohort_2025", promoted), expecting("cohort_wrong", promoted + 1)],
    });
    const verified = await verifyAssertions({
      instance: fx.instance,
      unit: sealed,
      catalog: fx.catalog,
      registry,
      viewer: VIEWERS.all,
      manifest: fx.manifest,
    });
    assert.ok(verified.ok);
    assert.deepEqual(
      verified.outcomes.map((o) => [o.id, o.passed]),
      [
        ["cohort_2025", true],
        ["cohort_wrong", false],
      ],
    );
  });

  test("an assertion without a description is no assertion", () => {
    const { description: _, ...bare } = {
      id: "a",
      description: "",
      clock: NOV,
      column: "promoted",
      expect: 1,
    };
    for (const assertion of [bare, { ...bare, description: "" }])
      assert.throws(
        () => parseUnit({ ...promotedRetentionDraft(), assertions: [assertion] }),
        KernelError,
      );
  });
});

describe("unfold", () => {
  test("recursively expands calls into namespaced white-box nodes", () => {
    const registry = new UnitRegistry();
    sealRetention(fx, registry);
    registry.register({
      ...unit(
        "retention_wrapper",
        [
          {
            id: "inner",
            op: "call",
            unit_id: "promoted_retention",
            version: "1",
            args: { promo_year: { kind: "param", name: "year" } },
          },
        ],
        "inner",
      ),
      params: [{ name: "year", type: "year", title: "年份", default: 2023 }],
      status: "certified",
      space: "certified",
    });
    const outer = unit(
      "outer",
      [{ id: "c24", op: "call", unit_id: "retention_wrapper", args: { year: lit(2024) } }],
      "c24",
    );
    const flat = unfold(outer, registry);
    assert.ok(flat.nodes.every((n) => n.op !== "call"));
    assert.equal(flat.output, "c24");
    assert.deepEqual(
      flat.nodes.map((n) => n.id),
      ["c24__inner__promo", "c24__inner__cohort", "c24__inner__joined", "c24"],
    );
    const promo = flat.nodes[0]!;
    assert.ok(promo.op === "scan" && promo.time.mode === "during");
    assert.deepEqual(promo.op === "scan" && promo.time.mode === "during" && promo.time.from, {
      kind: "start_of_year",
      of: { kind: "literal_year", value: 2024 },
    });
  });

  test("opens only the steps asked for, one level deep", () => {
    const registry = new UnitRegistry();
    const { id } = sealRetention(fx, registry);
    const call = (name: string, unit_id: string) =>
      ({ id: name, op: "call", unit_id, version: "1", args: {} }) as const;
    registry.register({
      ...unit("wrapper", [call("inner", id)], "inner"),
      status: "certified",
      space: "certified",
    });
    const caller = unit("caller", [call("a", "wrapper"), call("b", id)], "a");
    const opened = (only?: string[]) =>
      unfold(caller, registry, only).nodes.map((n) => [n.id, n.op === "call" ? n.unit_id : n.op]);
    assert.deepEqual(opened([]), [
      ["a", "wrapper"],
      ["b", id],
    ]);
    assert.deepEqual(opened(["a"]), [
      ["a", id],
      ["b", id],
    ]);
    assert.deepEqual(opened(["b"]).slice(0, 2), [
      ["a", "wrapper"],
      ["b__promo", "scan"],
    ]);
    assert.ok(opened().every(([, op]) => op !== id && op !== "wrapper"));
    assert.deepEqual(
      errorCodes(() => unfold(caller, registry, ["b", "c"])),
      ["REFERENCE_UNKNOWN"],
    );
  });

  test("a call of an unknown unit is rejected where it stands", () => {
    const registry = new UnitRegistry();
    sealRetention(fx, registry);
    const result = typeCheck({
      ...validation(registry),
      unit: unit(
        "caller",
        [
          { id: "c", op: "call", unit_id: "promoted_retention", args: {} },
          { id: "unknown", op: "call", unit_id: "nope", args: {} },
        ],
        "c",
      ),
    });
    assert.ok(
      !result.ok &&
        result.diagnostics.some((d) => d.code === "REFERENCE_UNKNOWN" && d.node_id === "unknown"),
    );
  });
});

describe("derivedDiff", () => {
  const registry = new UnitRegistry();
  const parent = registry.register(ytdTurnoverUnit());
  const derived = promotedTurnover(parent);

  test("sets a derived unit against the official version it came from", () => {
    const diff = derivedDiff(derived, validation(registry))!;
    assert.deepEqual([diff.base.id, diff.head.id], [parent.id, derived.id]);
    assert.equal(diff.equivalence, "calculation");
    assert.deepEqual(diff.metadata, [
      { field: "title", before: parent.title, after: derived.title },
    ]);
    const { labels } = diff;
    assert.deepEqual(
      diff.changes.map((c) => [
        c.part,
        c.step!.step,
        c.part === "rows" && !c.before && formatRowStep(c.after!, { labels: labels.head }),
      ]),
      [["rows", "promoted_population", "仅保留在「晋升记录」中出现的记录（按员工匹配）"]],
    );
  });

  test("is left out where there is no parent the viewer may read", () => {
    const { lineage: _, ...orphan } = derived;
    assert.equal(derivedDiff({ ...orphan, status: "draft" }, validation(registry)), undefined);
    assert.equal(derivedDiff(derived, validation(new UnitRegistry())), undefined);
    const restricted = structuredClone(parent);
    for (const node of restricted.nodes) if (node.op === "scan") node.source = "no_such_source";
    const hidden = new UnitRegistry();
    hidden.register(restricted);
    assert.equal(derivedDiff(derived, validation(hidden)), undefined);
  });
});
