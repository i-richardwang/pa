import { metricFeasibility } from "@pa/semantic";
import {
  authorizeCatalog,
  metricDatasets,
  scopeIncludes,
  type Principal,
} from "../engine/access_control.ts";
import {
  visibleTimeContext,
  scopedTimeContext,
  type DuckDbEngine,
} from "../engine/snapshot_manager.ts";
import { adminOnly } from "./contracts.ts";
import { normalize, type Governance } from "./governance_service.ts";
export function createCatalogService(engine: DuckDbEngine, terms: Governance["businessTerms"]) {
  function getCatalog(p: Principal) {
    const c = authorizeCatalog(engine.catalog, p),
      snapshot = engine.snapshot;
    const metrics = [...c.metrics.values()].filter((m) => !m.internal);
    const dimensions = [...c.dimensions.values()].map((d) => ({
      id: d.id,
      title: d.title,
      description: d.description,
      type: d.type,
      dimension_group: d.dimension_group,
      entity_label: d.entity_label,
      value_order: d.value_order,
      numeric_filterable: d.numeric_filterable ?? false,
      user_note: d.user_note,
      ai_context: d.ai_context,
    }));
    const measures = metrics.map((m) => ({
      id: m.id,
      feasibility: metricFeasibility(c, m),
      title: m.title,
      description: m.description,
      domain: m.domain,
      format: m.format,
      decimals: m.decimals ?? (m.format === "integer" ? 0 : 1),
      value_basis: c.valueBases.get(m.id),
      time_constraints: m.time_contract.time_constraints,
      capabilities: { percent_of_total: m.capabilities?.percent_of_total },
      drilldown_available: m.canDrilldown,
      incompatible_dimensions:
        m.incompatible_dimensions?.filter((d) => c.dimensions.has(d.dimension)) ?? [],
      ai_context: m.ai_context,
      sensitivity: m.sensitivity ?? "public",
    }));
    const domains = c.manifest.domains.filter((d) => metrics.some((m) => m.domain === d.id));
    const full = snapshot.orgDirectory;
    const departments = full.departments.filter((d) =>
      scopeIncludes(p.orgScope, d.organization, d.department_id_path),
    );
    const org_directory =
      p.role === "admin" || p.orgScope.kind === "all"
        ? full
        : {
            departments,
            organizations: full.organizations.filter(
              (org) =>
                scopeIncludes(p.orgScope, org, null) ||
                departments.some((d) => d.organization === org),
            ),
          };
    return {
      measures,
      dimensions,
      domains,
      dimension_groups: c.manifest.dimension_groups.filter((g) =>
        dimensions.some((d) => d.dimension_group === g.id),
      ),
      ...(p.role === "admin" && { sensitive_domains: c.policies.sensitive_domains }),
      org_directory,
      org_scope: c.manifest.org_scope,
      as_of_month: snapshot.asOfMonth,
      time_context: visibleTimeContext(c, scopedTimeContext(snapshot, p)),
    };
  }
  function searchCatalog(p: Principal, input: string[] = []) {
    const c = getCatalog(p),
      visible = new Set([...c.dimensions, ...c.measures, ...c.domains].map((v) => v.id));
    const active = terms.listActive().filter((t) => t.members.every((id) => visible.has(id)));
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
      measures = members(c.measures),
      dimensions = members(c.dimensions);
    return {
      domains,
      measures,
      dimensions,
      terms: hits,
      matched_terms: input.filter((t) => matched.has(t)),
      ambiguous_terms: resolved.ambiguous,
      unmatched_terms: input.filter((t) => !matched.has(t)),
      as_of_month: c.as_of_month,
      time_context: c.time_context,
      org_scope: c.org_scope,
    };
  }
  function getCapabilityMap(p: Principal) {
    adminOnly(p);
    const c = getCatalog(p);
    const bindings = new Map(
      c.measures.map((m) => [
        m.id,
        metricDatasets(engine.catalog, [engine.catalog.metrics.get(m.id)!]),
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
      datasets: [...engine.catalog.datasets.values()].map((dataset) => {
        const dimensions = dataset.dimensions.filter((d) => !d.internal).map((d) => d.id);
        const measures = c.measures
          .filter((m) => bindings.get(m.id)!.has(dataset.id))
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
    getCatalog,
    searchCatalog,
    getCapabilityMap,
    listDimensionValues: engine.listDimensionValues,
  };
}
