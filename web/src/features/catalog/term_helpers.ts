import type { BusinessTermDto, CatalogDto } from "@pa/semantic";

export type CatalogMeasure = CatalogDto["measures"][number];
export type CatalogDimension = CatalogDto["dimensions"][number];
export type CatalogDomain = CatalogDto["domains"][number];

export const ALL_FILTER = "all";

const ALIAS_SEPARATOR = /[,，、;；\n]+/;

export function parseTermAliases(raw: string): string[] {
  const seen = new Set<string>();
  const aliases: string[] = [];
  for (const part of raw.split(ALIAS_SEPARATOR)) {
    const trimmed = part.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    aliases.push(trimmed);
  }
  return aliases;
}

export function formatTermAliases(aliases: readonly string[]): string {
  return aliases.join("、");
}

export type CatalogMemberKind = "measure" | "dimension" | "domain";

export type ResolvedTermMember = {
  id: string;
  title: string;
  kind: CatalogMemberKind | "unknown";
  status: "active" | "offline";
  href: string | null;
};

function catalogMemberHref(kind: CatalogMemberKind, id: string): string {
  const tab = kind === "dimension" ? "dimensions" : "metrics";
  return `/catalog?tab=${tab}&item=${encodeURIComponent(id)}`;
}

export function resolveTermMembers(
  term: Pick<BusinessTermDto, "members" | "member_status">,
  catalog?: CatalogDto | null,
): ResolvedTermMember[] {
  const measureById = new Map((catalog?.measures ?? []).map((item) => [item.id, item]));
  const dimensionById = new Map((catalog?.dimensions ?? []).map((item) => [item.id, item]));
  const domainById = new Map((catalog?.domains ?? []).map((item) => [item.id, item]));

  return term.members.map((memberId) => {
    const measure = measureById.get(memberId);
    const dimension = dimensionById.get(memberId);
    const domain = domainById.get(memberId);
    const matchedKind: CatalogMemberKind | "unknown" = measure
      ? "measure"
      : dimension
        ? "dimension"
        : domain
          ? "domain"
          : "unknown";
    const matchedTitle = measure?.title ?? dimension?.title ?? domain?.title;

    const declaredStatus = term.member_status[memberId];
    if (declaredStatus === "offline") {
      return {
        id: memberId,
        title: matchedTitle ?? "已下线成员",
        kind: matchedKind,
        status: "offline",
        href: null,
      };
    }

    if (matchedKind !== "unknown" && matchedTitle) {
      return {
        id: memberId,
        title: matchedTitle,
        kind: matchedKind,
        status: "active",
        href: catalogMemberHref(matchedKind, memberId),
      };
    }

    if (declaredStatus === "active") {
      return {
        id: memberId,
        title: "受限成员",
        kind: "unknown",
        status: "active",
        href: null,
      };
    }

    return {
      id: memberId,
      title: "已下线成员",
      kind: "unknown",
      status: "offline",
      href: null,
    };
  });
}

export type FormulaToken =
  | { key: string; kind: "member"; title: string; measureId: string }
  | { key: string; kind: "internal"; title: string }
  | { key: string; kind: "operator"; text: string };

const FORMULA_OPERATOR_PATTERN = /[÷+−×]|大于零时/;
const FORMULA_SPLIT_PATTERN = /([÷+−×（）()]|大于零时)/;

function stripOuterParens(input: string): string {
  let value = input.trim();
  while (
    value.length >= 2 &&
    ((value.startsWith("（") && value.endsWith("）")) ||
      (value.startsWith("(") && value.endsWith(")")))
  ) {
    const open = value[0];
    const close = value[value.length - 1];
    let depth = 0;
    let wrapsEntire = true;
    for (let i = 0; i < value.length; i += 1) {
      if (value[i] === open) depth += 1;
      else if (value[i] === close) depth -= 1;
      if (depth === 0 && i < value.length - 1) {
        wrapsEntire = false;
        break;
      }
    }
    if (!wrapsEntire) break;
    value = value.slice(1, -1).trim();
  }
  return value;
}

export function parseFormulaTokens(
  measure: Pick<CatalogMeasure, "description" | "formula">,
  measures: readonly Pick<CatalogMeasure, "id" | "title">[],
): FormulaToken[] | null {
  const formula = measure.formula.trim();
  if (!formula || formula === measure.description.trim()) return null;
  if (!FORMULA_OPERATOR_PATTERN.test(formula)) return null;

  const byTitle = new Map(measures.map((item) => [item.title, item.id]));
  const normalized = stripOuterParens(formula);
  const tokens: FormulaToken[] = [];
  const seenCounts = new Map<string, number>();

  function nextKey(base: string): string {
    const count = (seenCounts.get(base) ?? 0) + 1;
    seenCounts.set(base, count);
    return `${base}#${count}`;
  }

  for (const rawPart of normalized.split(FORMULA_SPLIT_PATTERN)) {
    const part = rawPart.trim();
    if (!part) continue;
    if (FORMULA_SPLIT_PATTERN.test(part)) {
      tokens.push({ key: nextKey(`op:${part}`), kind: "operator", text: part });
      continue;
    }
    const measureId = byTitle.get(part);
    if (measureId) {
      tokens.push({ key: nextKey(`member:${measureId}`), kind: "member", title: part, measureId });
    } else {
      tokens.push({ key: nextKey(`internal:${part}`), kind: "internal", title: part });
    }
  }

  return tokens.length > 0 ? tokens : null;
}

export type DimensionDisplayValue =
  | string
  | number
  | boolean
  | null
  | { id: string; title: string; date: string };

export function orderDimensionValues(
  values: readonly DimensionDisplayValue[],
  valueOrder?: ReadonlyArray<string | number | boolean>,
): DimensionDisplayValue[] {
  if (!valueOrder?.length) return [...values];
  const rank = new Map<string, number>();
  valueOrder.forEach((item, index) => {
    rank.set(String(item), index);
  });
  return values
    .map((value, index) => ({
      value,
      index,
      order:
        value !== null && typeof value !== "object"
          ? (rank.get(String(value)) ?? Number.MAX_SAFE_INTEGER)
          : Number.MAX_SAFE_INTEGER,
    }))
    .sort((a, b) => a.order - b.order || a.index - b.index)
    .map((entry) => entry.value);
}

function includesKeyword(
  keyword: string,
  fields: ReadonlyArray<string | null | undefined>,
): boolean {
  if (!keyword) return true;
  return fields.some((field) => field?.toLowerCase().includes(keyword));
}

export function filterCatalogMeasures(
  catalog: CatalogDto | null | undefined,
  domainId: string,
  keyword: string,
): CatalogMeasure[] {
  if (!catalog) return [];
  const needle = keyword.trim().toLowerCase();
  const domainById = new Map(catalog.domains.map((domain) => [domain.id, domain]));

  return catalog.measures.filter((measure) => {
    if (domainId !== ALL_FILTER && measure.domain !== domainId) return false;
    const domain = domainById.get(measure.domain);
    return includesKeyword(needle, [
      measure.title,
      measure.description,
      measure.formula,
      measure.ai_context,
      domain?.title,
      ...(domain?.synonyms ?? []),
    ]);
  });
}

export function filterCatalogDimensions(
  catalog: CatalogDto | null | undefined,
  groupId: string,
  keyword: string,
): CatalogDimension[] {
  if (!catalog) return [];
  const needle = keyword.trim().toLowerCase();
  const groupById = new Map(catalog.dimension_groups.map((group) => [group.id, group]));

  return catalog.dimensions.filter((dimension) => {
    if (groupId !== ALL_FILTER && dimension.dimension_group !== groupId) return false;
    const group = groupById.get(dimension.dimension_group);
    return includesKeyword(needle, [
      dimension.title,
      dimension.description,
      typeof dimension.user_note === "string" ? dimension.user_note : undefined,
      dimension.ai_context,
      group?.title,
    ]);
  });
}

export function filterBusinessTerms(
  terms: readonly BusinessTermDto[],
  catalog: CatalogDto | null | undefined,
  keyword: string,
): BusinessTermDto[] {
  const needle = keyword.trim().toLowerCase();
  if (!needle) return [...terms];
  return terms.filter((term) => {
    const resolved = resolveTermMembers(term, catalog);
    return includesKeyword(needle, [
      term.name,
      term.definition,
      term.context,
      ...term.aliases,
      ...resolved.map((member) => member.title),
    ]);
  });
}
