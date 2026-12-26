import type {
  AdminCatalogMetric,
  AdminCatalogSource,
  BusinessTerm,
  WorkspaceSource,
} from "@pa/server/console-protocol";

export type TermMemberKind = "source" | "column" | "unit";

/** A published non-PII catalog member a business term may explain; visibility is filtered per viewer. */
export type TermMemberOption = {
  id: string;
  title: string;
  kind: TermMemberKind;
  group: string;
};

export const TERM_MEMBER_KIND_LABELS: Record<TermMemberKind, string> = {
  source: "数据源",
  column: "字段",
  unit: "官方指标",
};

type TermMemberSource = WorkspaceSource | AdminCatalogSource;
type TermMemberUnit = Pick<AdminCatalogMetric, "id" | "title" | "version">;

/**
 * Sources, their non-PII columns and certified units, deduplicated by id: a term links a column
 * by its bare name, so a column shared by several sources is offered once.
 */
export function buildTermMemberOptions(
  sources: readonly TermMemberSource[],
  units: readonly TermMemberUnit[],
): TermMemberOption[] {
  const options = new Map<string, TermMemberOption>();
  for (const source of sources) {
    options.set(source.id, {
      id: source.id,
      title: source.title,
      kind: "source",
      group: source.id,
    });
  }
  for (const source of sources) {
    for (const column of source.columns) {
      if (("pii" in column && column.pii) || options.has(column.name)) continue;
      options.set(column.name, {
        id: column.name,
        title: column.title,
        kind: "column",
        group: source.title,
      });
    }
  }
  for (const unit of units) {
    if (!options.has(unit.id)) {
      options.set(unit.id, { id: unit.id, title: unit.title, kind: "unit", group: unit.version });
    }
  }
  return [...options.values()];
}

export function filterBusinessTerms<
  Term extends Pick<BusinessTerm, "name" | "definition" | "context" | "aliases" | "members">,
>(terms: readonly Term[], keyword: string): Term[] {
  const needle = keyword.trim().toLowerCase();
  if (!needle) return [...terms];
  return terms.filter((term) =>
    [term.name, term.definition, term.context ?? "", ...term.aliases, ...term.members]
      .join(" ")
      .toLowerCase()
      .includes(needle),
  );
}
