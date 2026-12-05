import { chmod, mkdir, mkdtemp, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { stringify } from "yaml";
import { z } from "zod";
import { assembleSemanticPackage, dependencies, metricSchema, type Metric } from "@pa/semantic";
import { readYaml, yamlNames, loadSemanticPackage } from "../engine/package_loader.ts";
import { cube, view, v1Manifest, type V1Cube, type V1View } from "./v1_contract.ts";
import { convertDimension, convertFormal, convertMeasure, stripDomain } from "./v1_members.ts";

function merge<T extends { name: string }>(parent: T[], children: T[]) {
  const map = new Map(parent.map((v) => [v.name, v]));
  for (const item of children) map.set(item.name, item);
  return [...map.values()];
}
function expand(cubes: V1Cube[]) {
  const byName = new Map(cubes.map((c) => [c.name, c]));
  if (cubes.length !== byName.size) throw new Error("Duplicate cube name");
  function inherited(c: V1Cube, seen: string[]): V1Cube {
    if (!c.extends) return c;
    const parent = byName.get(c.extends);
    if (!parent || seen.includes(c.extends))
      throw new Error(`Invalid template chain: ${[...seen, c.extends].join(" -> ")}`);
    const p = inherited(parent, [...seen, parent.name]);
    return {
      ...c,
      sql: c.sql ?? p.sql,
      dimensions: merge(p.dimensions, c.dimensions),
      measures: merge(p.measures, c.measures),
      hierarchies: merge(p.hierarchies, c.hierarchies),
    };
  }
  return cubes.filter((c) => c.meta?.model_role !== "template").map((c) => inherited(c, [c.name]));
}
function scopedMember(view: V1View) {
  const filters = new Set<string>();
  for (const p of view.access_policy) {
    const roles = p.groups ?? (p.group ? [p.group] : []);
    if (!roles.length) throw new Error(`Review access groups: ${view.name}`);
    if ("filters" in p.row_level) {
      if (roles.some((r) => r !== "pa_scoped"))
        throw new Error(`Review scoped role mapping: ${view.name}`);
      filters.add(p.row_level.filters[0].member);
    } else if (roles.some((r) => !["pa_full", "pa_service"].includes(r)))
      throw new Error(`Review unrestricted role mapping: ${view.name}`);
  }
  if (filters.size !== 1) throw new Error(`Review organization scope: ${view.name}`);
  return [...filters][0];
}
function visibleMember(view: V1View, name: string) {
  const has = (items: "*" | string[]) => items === "*" || items.includes(name);
  const flags = view.access_policy.map((p) => has(p.member_level.includes));
  if (!flags.every((f) => f === flags[0]))
    throw new Error(`Review role-specific visibility: ${view.name}.${name}`);
  return has(view.cubes[0].includes) && flags[0];
}
async function convert(root: string, ytdSnapshots: Set<string>) {
  const legacy = v1Manifest.parse(await readYaml(root, "semantic_package.yml"));
  const cubes: V1Cube[] = [],
    views: V1View[] = [];
  for (const filename of await yamlNames(root, join(legacy.model_path, "cubes"))) {
    const raw = await readYaml(root, join(legacy.model_path, "cubes", filename));
    cubes.push(...z.strictObject({ cubes: z.array(cube) }).parse(raw).cubes);
  }
  for (const filename of await yamlNames(root, join(legacy.model_path, "views"))) {
    const raw = await readYaml(root, join(legacy.model_path, "views", filename));
    views.push(...z.strictObject({ views: z.array(view) }).parse(raw).views);
  }
  const concrete = expand(cubes);
  const cubeNames = new Set(concrete.map((c) => c.name));
  for (const name of ytdSnapshots)
    if (!cubeNames.has(name)) throw new Error(`Unknown cube for --ytd-snapshot: ${name}`);
  const anchors = new Map<string, string>(),
    mappings = new Map<string, string>();
  const metrics: Metric[] = [];
  const errors: string[] = [];
  const withheld = new Map<string, string>();
  const snapshotMeasures = new Set<string>();
  const datasets = concrete.map((c) => {
    const snapshot = ytdSnapshots.has(c.name) || c.meta?.period_mode === "ytd_snapshot";
    const matches = views.filter((v) => v.cubes[0].join_path === c.name);
    const surfaces = matches.filter((v) => v.meta.query_surface === "metric_source");
    if (surfaces.length !== 1) throw new Error(`${c.name}: expected one metric view`);
    const source = surfaces[0];
    const scoped = scopedMember(source);
    if (matches.some((v) => scopedMember(v) !== scoped))
      throw new Error(`Review detail scope: ${c.name}`);
    mappings.set(c.name, scoped);
    const anchor = source.meta.time_anchor_measure;
    if (anchor) {
      if (anchors.has(source.meta.time_source) || !c.measures.some((m) => m.name === anchor))
        throw new Error(`Invalid time anchor: ${source.name}`);
      anchors.set(source.meta.time_source, c.name);
    }
    const file =
      /^\s*select\s+\*\s+from\s+read_parquet\(\s*'(?:[^']*\/)?([a-z][a-z0-9_]*\.parquet)'\s*\)\s*;?\s*$/i.exec(
        c.sql ?? "",
      );
    if (!file) errors.push(`${c.name}: review dataset SQL: ${c.sql ?? "(missing)"}`);
    const sets = matches
      .filter((v) => v.meta.query_surface === "detail")
      .flatMap((v) =>
        Object.entries(v.meta.record_sets ?? {}).map(([id, r]) => {
          for (const member of [
            r.entity_key,
            r.record_key,
            ...r.fields.map((f) => f.member),
            ...r.entity_order.map((f) => f.member),
          ])
            if (!visibleMember(v, member))
              throw new Error(`Review detail field ${v.name}.${member}`);
          const { entity_order, ...rest } = r;
          return { id, ...rest, default_order: entity_order };
        }),
      );
    if (sets.length > 1) throw new Error(`Review multiple record sets: ${c.name}`);
    const cubeMeasures = new Map(c.measures.map((measure) => [measure.name, measure]));
    for (const m of c.measures) {
      if (snapshot) snapshotMeasures.add(m.name);
      let definition: ReturnType<typeof convertMeasure>;
      try {
        definition = convertMeasure(
          m,
          c.name,
          visibleMember(source, m.name),
          cubeMeasures,
          c.dimensions,
        );
      } catch (e) {
        const reason = `${c.name}.${m.name}: ${e instanceof Error ? e.message : e}`;
        if (snapshot) errors.push(reason);
        else withheld.set(m.name, reason);
        continue;
      }
      const metric = metricSchema.parse(definition);
      const { aggregation, window } = metric.time_contract;
      if (!snapshot && "dataset" in metric && aggregation === "last" && window === "ytd")
        errors.push(
          `${c.name}.${m.name}: review last + ytd storage. Use --ytd-snapshot ${c.name} if each cutoff slice stores cumulative data.`,
        );
      metrics.push(metric);
    }
    const dimensions = c.dimensions.flatMap((m) => {
      try {
        return [convertDimension(m, visibleMember(source, m.name))];
      } catch (e) {
        errors.push(`${c.name}.${m.name}: ${e instanceof Error ? e.message : e}`);
        return [];
      }
    });
    const physical = (name: string) => dimensions.find((d) => d.id === name)?.column;
    return {
      id: c.name,
      title: c.title,
      description: c.description,
      parquet: file?.[1],
      period_mode: snapshot ? "ytd_snapshot" : "monthly",
      time_source: source.meta.time_source,
      observation_scope: source.meta.observation_scope,
      time_columns: {
        period_month: physical("period_month"),
        year: physical("year"),
        month: physical("month"),
      },
      dimensions,
      hierarchies: c.hierarchies.map((h) => ({ id: h.name, title: h.title, levels: h.levels })),
      record_set: sets[0],
    };
  });
  if (errors.length) throw new Error(errors.join("\n"));
  for (const f of legacy.formal_metrics) {
    if (!views.some((v) => v.name === f.host_view))
      throw new Error(`Unknown host view: ${f.host_view}`);
    metrics.push(metricSchema.parse(convertFormal(f)));
  }
  const primary = [...mappings.values()][0];
  const manifest = {
    schema_version: 2,
    id: legacy.id,
    title: legacy.title ?? legacy.id,
    org_scope: { primary: { dimension: primary, title: legacy.access_scope.title } },
    domains: legacy.taxonomy.metric_domains.map((d) => ({ ...d, id: stripDomain(d.id) })),
    dimension_groups: legacy.taxonomy.dimension_groups.map(({ name, ...g }) => ({
      id: name,
      ...g,
    })),
    time_sources: legacy.time_sources.map((s) => ({
      id: s.id,
      title: s.title,
      primary: s.primary,
      comparison_policy: s.comparison_policy,
      reference_source: s.reference_source,
      anchor_dataset: anchors.get(s.id),
      kind: s.observation ? "observation" : "calendar",
      ...(s.observation
        ? {
            observation: {
              id_dimension: s.observation.id_member,
              date_dimension: s.observation.date_member,
              ...(s.observation.title_member
                ? { title_dimension: s.observation.title_member }
                : {}),
            },
          }
        : {}),
    })),
  };
  const policies = {
    row_level: {
      default_mapping: { org_scope: primary },
      datasets: Object.fromEntries(
        [...mappings]
          .filter(([, key]) => key !== primary)
          .map(([key, dimension]) => [key, { org_scope: dimension }]),
      ),
    },
    sensitive_domains: [
      { id: "restricted_metrics", title: "受限指标" },
      { id: "restricted_detail", title: "人员明细" },
    ],
  };
  for (let changed = true; changed; ) {
    changed = false;
    for (const metric of metrics) {
      if (withheld.has(metric.id)) continue;
      const missing = dependencies(metric).find((key) => withheld.has(key));
      if (missing) {
        withheld.set(metric.id, `${metric.id}: depends on withheld metric ${missing}`);
        changed = true;
      }
    }
  }
  const unresolvedSnapshots = [...withheld].filter(([id]) => snapshotMeasures.has(id));
  if (unresolvedSnapshots.length)
    throw new Error(unresolvedSnapshots.map(([, reason]) => reason).join("\n"));
  return {
    catalog: assembleSemanticPackage({
      manifest,
      datasets,
      metrics: metrics.filter((m) => !withheld.has(m.id)),
      policies,
    }),
    review: [...withheld.values()],
  };
}

export async function migratePackage(
  from: string,
  to: string,
  { ytdSnapshots }: { ytdSnapshots?: Iterable<string> } = {},
) {
  const target = resolve(to);
  await mkdir(dirname(target), { recursive: true });
  const entries = await readdir(target).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== "ENOENT") throw e;
    return [];
  });
  if (entries.length) throw new Error("Migration destination must be new or empty");
  const stage = await mkdtemp(join(dirname(target), ".pa-migrate-"));
  async function publish() {
    await chmod(stage, 0o755);
    await rename(stage, target);
  }
  try {
    let conversion: Awaited<ReturnType<typeof convert>>;
    try {
      conversion = await convert(from, new Set(ytdSnapshots));
    } catch (e) {
      const report = e instanceof Error ? e.message : String(e);
      await writeFile(join(stage, "migration_report.txt"), `Manual review required\n${report}\n`);
      await publish();
      throw new Error(
        `Migration requires review. See ${join(to, "migration_report.txt")}:\n${report}`,
      );
    }
    const { catalog, review } = conversion;
    const write = (path: string, doc: unknown) =>
      writeFile(join(stage, path), stringify(doc, { lineWidth: 110 }));
    await mkdir(join(stage, "datasets"));
    await mkdir(join(stage, "metrics"));
    await write("package.yml", catalog.manifest);
    await write("policies.yml", catalog.policies);
    for (const d of catalog.datasets.values()) await write(`datasets/${d.id}.yml`, d);
    const groups = Map.groupBy(catalog.metrics.values(), (m) => m.domain ?? "_internal");
    for (const [key, metrics] of groups) await write(`metrics/${key}.yml`, { metrics });
    await loadSemanticPackage(stage);
    await writeFile(
      join(stage, "migration_report.txt"),
      `Converted ${catalog.datasets.size} datasets and ${catalog.metrics.size} metrics.\n` +
        (review.length
          ? `Manual review required for withheld metrics:\n${review.join("\n")}\n`
          : "No unresolved expressions.\n"),
    );
    await publish();
    if (review.length)
      throw new Error(
        `Migrated supported definitions. Review ${join(to, "migration_report.txt")}:\n${review.join("\n")}`,
      );
    return catalog;
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
