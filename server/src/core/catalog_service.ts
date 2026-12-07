import {
  catalogOverviewMeasure,
  catalogDimension,
  requireReference,
  metricFeasibility,
  metricDatasets,
  metricIsAdditive,
  resolveDecimals,
} from "@pa/semantic";
import { metricDefinition } from "../engine/metric_description.ts";
import {
  authorizeCatalog,
  type AuthorizedCatalog,
  type Principal,
} from "../engine/access_control.ts";
import { resolveOrgDirectory } from "../engine/org_directory.ts";
import { authorizedTimeContext, type DuckDbEngine } from "../engine/snapshot_manager.ts";
import { adminOnly } from "./contracts.ts";
import { normalize, type createTermsService } from "./terms_service.ts";

const catalogOverviewDimension = catalogDimension.omit({ ai_context: true });

export function createCatalogService(
  engine: DuckDbEngine,
  terms: ReturnType<typeof createTermsService>,
) {
  function getOrgDirectory(p: Principal) {
    const c = authorizeCatalog(engine.catalog, p);
    return resolveOrgDirectory(engine.snapshot.orgDirectoryIndex, c, p);
  }

  function getCatalog(p: Principal, c = authorizeCatalog(engine.catalog, p)) {
    const snapshot = engine.snapshot;
    const metrics = [...c.metrics.values()].filter((m) => !m.internal);
    const hierarchies = [
      ...new Map(
        [...c.visibleDatasets]
          .flatMap((id) => requireReference(c.datasets, id).hierarchies)
          .filter((h) => h.levels.every((k) => c.dimensions.has(k)))
          .map((h) => [JSON.stringify(h), h]),
      ).values(),
    ];
    const dimensions = [...c.dimensions.values()].map((d) => {
      if (!d.title || !d.description || !d.dimension_group)
        throw new Error(`Incomplete public dimension: ${d.id}`);
      return {
        id: d.id,
        title: d.title,
        hierarchies: hierarchies.filter((h) => h.levels.includes(d.id)).map((h) => h.id),
        description: d.description,
        type: d.type,
        dimension_kind: d.dimension_kind,
        dimension_group: d.dimension_group,
        entity_label: d.entity_label,
        value_order: d.value_order,
        numeric_filterable: d.numeric_filterable ?? false,
        user_note: d.user_note,
        ai_context: d.ai_context,
      };
    });
    const measures = metrics.map((m) => {
      if (!m.domain) throw new Error(`Missing domain for public metric: ${m.id}`);
      return {
        id: m.id,
        feasibility: metricFeasibility(c, m),
        title: m.title,
        description: m.description,
        domain: m.domain,
        formula: metricDefinition(c, m),
        guards: (m.guards ?? []).map(({ kind, threshold, support_metric }) => ({
          kind,
          threshold,
          ...(!c.metrics.get(support_metric)?.internal && { support_metric }),
        })),
        format: m.format,
        additive: metricIsAdditive(m),
        decimals: resolveDecimals(m.format, m.decimals),
        value_basis: requireReference(c.valueBases, m.id),
        time_constraints: m.time_contract.time_constraints,
        capabilities: { percent_of_total: m.capabilities?.percent_of_total },
        drilldown_available: m.canDrilldown,
        incompatible_dimensions:
          m.incompatible_dimensions?.filter((d) => c.dimensions.has(d.dimension)) ?? [],
        ai_context: m.ai_context,
        sensitivity: m.sensitivity ?? "public",
      };
    });
    const domains = c.manifest.domains.filter((d) => metrics.some((m) => m.domain === d.id));
    const visible = new Set([...metrics, ...dimensions, ...domains].map((m) => m.id));
    const business_terms = terms.listActive().filter((t) => t.members.every((k) => visible.has(k)));
    return {
      hierarchies,
      business_terms,
      measures,
      dimensions,
      domains,
      dimension_groups: c.manifest.dimension_groups.filter((g) =>
        dimensions.some((d) => d.dimension_group === g.id),
      ),
      ...(p.role === "admin" && { sensitive_domains: c.policies.sensitive_domains }),
      org_directory: resolveOrgDirectory(snapshot.orgDirectoryIndex, c, p),
      org_scope: c.manifest.org_scope,
      as_of_month: snapshot.asOfMonth,
      time_context: authorizedTimeContext(c, snapshot, p),
    };
  }
  function searchCatalog(p: Principal, input: string[] = []) {
    const c = getCatalog(p),
      active = c.business_terms;
    const resolved = terms.resolve(input, active);
    const matched = new Set<string>();
    function select<
      T extends {
        id: string;
        title?: string;
        description?: string;
        synonyms?: string[];
        aliases?: string[];
        name?: string;
        definition?: string;
      },
    >(rows: T[]) {
      return rows.filter((row) => {
        const words = [
          row.id,
          row.name,
          row.title,
          row.description,
          row.definition,
          ...(row.synonyms ?? []),
          ...(row.aliases ?? []),
        ]
          .filter((s): s is string => !!s)
          .map(normalize);
        let found = false;
        for (const term of input)
          if (words.some((w) => w.includes(normalize(term)))) {
            matched.add(term);
            found = true;
          }
        return !input.length || found;
      });
    }
    const hits = select(active),
      linked = new Set(hits.flatMap((t) => t.members));
    function members<T extends { id: string; title?: string; description?: string }>(rows: T[]) {
      const direct = new Set(select(rows));
      return rows.filter((r) => direct.has(r) || linked.has(r.id));
    }
    const domains = members(c.domains),
      direct = new Set(members(c.measures)),
      measures = c.measures.filter((m) => direct.has(m) || domains.some((d) => d.id === m.domain)),
      dimensions = members(c.dimensions);
    const overview = !input.length;
    return {
      domains: domains.map((d) => ({
        ...d,
        member_count: c.measures.filter((m) => m.domain === d.id).length,
      })),
      measures: overview ? measures.map((m) => catalogOverviewMeasure.parse(m)) : measures,
      dimensions: overview ? dimensions.map((d) => catalogOverviewDimension.parse(d)) : dimensions,
      member_counts: {
        metrics: c.measures.length,
        dimensions: c.dimensions.length,
        terms: active.length,
      },
      terms: overview ? [] : hits,
      matched_terms: input.filter((t) => matched.has(t)),
      ambiguous_terms: resolved.ambiguous,
      unmatched_terms: input.filter((t) => !matched.has(t)),
      as_of_month: c.as_of_month,
      time_context: overview
        ? Object.fromEntries(
            Object.entries(c.time_context).map(([id, { actualThrough, availableThrough }]) => [
              id,
              { actualThrough, availableThrough },
            ]),
          )
        : c.time_context,
      org_scope: c.org_scope,
    };
  }
  function getCapabilityMap(p: Principal) {
    adminOnly(p);
    const authorized = authorizeCatalog(engine.catalog, p);
    return capabilityMap(getCatalog(p, authorized), authorized);
  }
  function capabilityMap(c: ReturnType<typeof getCatalog>, authorized: AuthorizedCatalog) {
    const bindings = new Map(
      c.measures.map((m) => [
        m.id,
        metricDatasets(engine.catalog, [requireReference(engine.catalog.metrics, m.id)]),
      ]),
    );
    return {
      dimension_groups: c.dimension_groups.map((group) => {
        const members = c.dimensions.filter((d) => d.dimension_group === group.id).map((d) => d.id);
        return { ...group, members, member_count: members.length };
      }),
      domains: c.domains.map((domain) => {
        const members = c.measures.filter((m) => m.domain === domain.id).map((m) => m.id);
        return { ...domain, members, member_count: members.length };
      }),
      datasets: [...authorized.datasets.values()].map((dataset) => {
        const dimensions = dataset.dimensions.filter((d) => !d.internal).map((d) => d.id);
        const measures = c.measures
          .filter((m) => requireReference(bindings, m.id).has(dataset.id))
          .map((m) => m.id);
        return {
          id: dataset.id,
          title: dataset.title,
          time_source: dataset.time_source,
          dimensions,
          measures,
          member_count: dimensions.length + measures.length,
        };
      }),
    };
  }
  return {
    getCatalog: (p: Principal) => {
      const authorized = authorizeCatalog(engine.catalog, p);
      const c = getCatalog(p, authorized);
      return { ...c, ...(p.role === "admin" && { capability_map: capabilityMap(c, authorized) }) };
    },
    getOrgDirectory,
    searchCatalog,
    getCapabilityMap,
    listDimensionValues: engine.listDimensionValues,
  };
}
