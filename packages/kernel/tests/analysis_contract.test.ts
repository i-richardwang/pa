import assert from "node:assert/strict";
import { test } from "node:test";
import { extractPolicy } from "../src/engine/policy.ts";
import { analysisControls, commonClosedDomain, filterSourceIds } from "../src/engine/controls.ts";
import { composeView } from "../src/engine/view.ts";
import { regroupable, type CardSourceMeta } from "../src/protocol/card.ts";
import { KernelError } from "../src/protocol/types.ts";
import type { ViewSpec } from "../src/protocol/view_spec.ts";
import { demo, demoViews, demoSources as sources } from "./demo.ts";

function accepts(view: ViewSpec) {
  try {
    return composeView({ ...demo, view });
  } catch (e) {
    if (!(e instanceof KernelError)) throw e;
    return undefined;
  }
}

test("demo grouping and filter choices agree with composing each candidate, including omitted fields", () => {
  const metrics = demo.registry.listCertified().map(({ id: unit_id, title }) => ({
    id: "probe",
    title,
    space: "personal" as const,
    metrics: [{ unit_id }],
  }));
  for (const view of [...metrics, ...demoViews]) {
    const base = composeView({ ...demo, view });
    const graphs = base.parts.map(({ checked }) => checked);
    const choices = analysisControls(graphs, sources, base.columns).dimensions;
    const offered = new Map(choices.map((d) => [d.key, d]));
    const ids = new Set(
      graphs.flatMap((graph) => {
        const reads = new Set(graph.output.population.flatMap((p) => p.reads));
        return graph.nodes.filter((n) => reads.has(n.node.id)).map((n) => n.scan!.source.id);
      }),
    );
    const active = sources.filter((s) => ids.has(s.id));
    // Start with the union of source fields so the menu cannot hide a missing candidate.
    const fields = new Map(active.flatMap((s) => s.columns.map((c) => [c.name, c] as const)));
    for (const [key, field] of fields) {
      if (field.hidden || field.identity || active.some((s) => s.time_column === key)) continue;
      const label = `${view.title}.${key}`;
      const choice = offered.get(key);
      const value =
        field.ordered_values?.[0] ??
        {
          string: "test",
          boolean: true,
          number: 1,
          date: "2026-11-01",
          timestamp: "2026-11-01T00:00:00Z",
        }[field.scalar];
      const filtered = accepts({ ...base.view_spec, filters: [{ column: key, op: "eq", value }] });
      assert.equal(!!choice, !!filtered, `${label} filter`);
      if (!regroupable(base)) continue;
      const grouped = accepts({ ...base.view_spec, group_by: [key] });
      const kept =
        grouped?.view_spec.group_by?.includes(key) &&
        grouped.columns.some((c) => c.role === "dimension" && c.key === key);
      assert.equal(!!choice?.groupable, !!kept, `${label} group`);
    }
  }
});

test("a newly visible categorical field needs no change to the metric or its grouping", () => {
  const catalog = structuredClone(demo.catalog);
  const source = catalog.sources.employee_snapshot!;
  const field = { name: "office_mode", title: "办公方式", scalar: "string" } as const;
  source.columns[field.name] = { title: field.title, scalar: field.scalar };
  const view = composeView({
    ...demo,
    catalog,
    policy: extractPolicy(catalog),
    view: {
      id: "offices",
      title: "分组",
      space: "personal",
      metrics: [{ unit_id: "active_headcount" }],
    },
  });
  const graph = view.parts[0]!.checked;
  const hasField = (offered: CardSourceMeta[]) =>
    analysisControls([graph], offered, view.columns).dimensions.some(
      (d) => d.key === field.name && d.groupable,
    );
  const visible = sources.map((s) =>
    s.id === source.id ? { ...s, columns: [...s.columns, field] } : s,
  );
  assert.deepEqual(view.view_spec.group_by, []);
  const restricted = visible.map((s) => ({
    ...s,
    columns: s.columns.map((c) => (c.name === field.name ? { ...c, groupable: false } : c)),
  }));
  assert.equal(
    analysisControls([graph], restricted, view.columns).dimensions.find((d) => d.key === field.name)
      ?.groupable,
    false,
  );
  assert.equal(hasField(visible), true);
  assert.equal(hasField(sources), false);
});

test("a shared filter with inconsistent category order cannot be a full-join key", () => {
  const catalog = structuredClone(demo.catalog);
  const key = "job_level_band";
  const left = catalog.sources.employee_snapshot!.columns[key]!;
  const right = catalog.sources.leave_events!.columns[key]!;
  left.ordered_values = ["初级", "中级", "高级"];
  right.ordered_values = left.ordered_values.toReversed();
  const view: ViewSpec = {
    id: "overlap",
    title: "共同维度",
    space: "personal",
    group_by: [],
    metrics: [{ unit_id: "active_headcount" }, { unit_id: "ytd_leavers" }],
  };
  const context = { ...demo, catalog, policy: extractPolicy(catalog) };
  const base = composeView({ ...context, view });
  const visible = sources.map((s) => ({
    ...s,
    columns: s.columns.map((c) => ({
      ...c,
      ordered_values: catalog.sources[s.id]!.columns[c.name]?.ordered_values,
    })),
  }));
  const { dimensions } = analysisControls(
    base.parts.map((p) => p.checked),
    visible,
    base.columns,
  );
  const option = dimensions.find((d) => d.key === key);
  assert.equal(option?.groupable, false);
  assert.equal(option?.ordered_values, undefined);
  for (const value of left.ordered_values) {
    assert.ok(
      composeView({ ...context, view: { ...view, filters: [{ column: key, op: "eq", value }] } }),
      value,
    );
  }
  assert.throws(
    () => composeView({ ...context, view: { ...view, group_by: [key] } }),
    /有序取值域/,
  );
});

test("commonClosedDomain intersects closed domains in first-domain order and leaves open domains open", () => {
  assert.equal(commonClosedDomain([]), undefined);
  assert.equal(commonClosedDomain([undefined, undefined]), undefined);
  assert.deepEqual(commonClosedDomain([["初级", "中级", "高级"]]), ["初级", "中级", "高级"]);
  assert.deepEqual(commonClosedDomain([["初级", "中级", "高级"], undefined]), [
    "初级",
    "中级",
    "高级",
  ]);
  assert.deepEqual(commonClosedDomain([undefined, ["初级", "中级", "高级"]]), [
    "初级",
    "中级",
    "高级",
  ]);
  assert.deepEqual(
    commonClosedDomain([
      ["初级", "中级", "高级"],
      ["中级", "高级", "特级"],
    ]),
    ["中级", "高级"],
  );
  assert.deepEqual(
    commonClosedDomain([
      ["初级", "中级", "高级"],
      ["高级", "中级", "初级"],
    ]),
    ["初级", "中级", "高级"],
  );
  assert.deepEqual(
    commonClosedDomain([
      ["初级", "中级"],
      ["高级", "特级"],
    ]),
    [],
  );
});

test("shared closed-domain menu and source resolution agree with execution across overlap, disjoint and mixed-open cases", () => {
  const key = "job_level_band";
  const view: ViewSpec = {
    id: "domain_contract",
    title: "闭域一致",
    space: "personal",
    group_by: [],
    metrics: [{ unit_id: "active_headcount" }, { unit_id: "ytd_leavers" }],
  };
  const probe = (leftValues?: string[], rightValues?: string[]) => {
    const catalog = structuredClone(demo.catalog);
    catalog.sources.employee_snapshot!.columns[key]!.ordered_values = leftValues;
    catalog.sources.leave_events!.columns[key]!.ordered_values = rightValues;
    const context = { ...demo, catalog, policy: extractPolicy(catalog) };
    const base = composeView({ ...context, view });
    const visible = sources.map((s) => ({
      ...s,
      columns: s.columns.map((c) => ({
        ...c,
        ordered_values: catalog.sources[s.id]!.columns[c.name]?.ordered_values,
      })),
    }));
    const graphs = base.parts.map((p) => p.checked);
    const option = analysisControls(graphs, visible, base.columns).dimensions.find(
      (d) => d.key === key,
    );
    const sourceIds = filterSourceIds(graphs, visible, base.columns, key);
    const domain = commonClosedDomain(
      sourceIds.map((id) => catalog.sources[id]!.columns[key]?.ordered_values),
    );
    const canFilter = (value: string) => {
      try {
        composeView({
          ...context,
          view: { ...view, filters: [{ column: key, op: "eq", value }] },
        });
        return true;
      } catch (error) {
        if (error instanceof KernelError && error.diagnostics[0]?.code === "DOMAIN_VIOLATION")
          return false;
        throw error;
      }
    };
    return { context, option, sourceIds, domain, canFilter };
  };

  // Partial overlap: only intersection values execute; out-of-intersection values hit DOMAIN_VIOLATION.
  const overlap = probe(["初级", "中级", "高级"], ["中级", "高级", "特级"]);
  assert.equal(overlap.option?.groupable, false);
  assert.equal(overlap.option?.ordered_values, undefined);
  assert.deepEqual(overlap.sourceIds, ["employee_snapshot", "leave_events"]);
  assert.deepEqual(overlap.domain, ["中级", "高级"]);
  assert.equal(overlap.canFilter("中级"), true);
  assert.equal(overlap.canFilter("高级"), true);
  assert.equal(overlap.canFilter("初级"), false);
  assert.equal(overlap.canFilter("特级"), false);
  assert.throws(
    () => composeView({ ...overlap.context, view: { ...view, group_by: [key] } }),
    /有序取值域/,
  );

  // Disjoint closed domains: omitted from menu and filter sources; no literal passes execution.
  const disjoint = probe(["初级", "中级"], ["高级", "特级"]);
  assert.equal(disjoint.option, undefined);
  assert.deepEqual(disjoint.sourceIds, []);
  for (const value of ["初级", "中级", "高级", "特级"])
    assert.equal(disjoint.canFilter(value), false, value);

  // One closed + one open (both orders): menu offers filter-only, closed domain bounds both.
  for (const [l, r] of [
    [["初级", "中级", "高级"], undefined],
    [undefined, ["初级", "中级", "高级"]],
  ] as const) {
    const mixed = probe(l ? [...l] : undefined, r ? [...r] : undefined);
    assert.equal(mixed.option?.groupable, false);
    assert.equal(mixed.option?.ordered_values, undefined);
    assert.deepEqual(mixed.domain, ["初级", "中级", "高级"]);
    for (const value of ["初级", "中级", "高级"]) assert.equal(mixed.canFilter(value), true, value);
    assert.equal(mixed.canFilter("特级"), false);
    assert.throws(
      () => composeView({ ...mixed.context, view: { ...view, group_by: [key] } }),
      /有序取值域/,
    );
  }
});
