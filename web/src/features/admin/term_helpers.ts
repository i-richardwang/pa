import type { BusinessTerm } from "@pa/server/console-protocol";
import type { TermMemberKind, TermMemberOption } from "#/shared/terms";

const ALIAS_SEPARATOR = /[,，、;；\n]+/;

export function parseTermAliases(raw: string): string[] {
  return [...new Set(raw.split(ALIAS_SEPARATOR).map((part) => part.trim()))].filter(Boolean);
}

export function formatTermAliases(aliases: readonly string[]): string {
  return aliases.join("、");
}

/** Offers what a term already links before everything else, so that editing starts from it. */
export function linkedFirst(
  options: readonly TermMemberOption[],
  linked: readonly string[],
): TermMemberOption[] {
  const isLinked = new Set(linked);
  return [
    ...options.filter((option) => isLinked.has(option.id)),
    ...options.filter((option) => !isLinked.has(option.id)),
  ];
}

export function filterTermMemberOptions(
  options: readonly TermMemberOption[],
  keyword: string,
): TermMemberOption[] {
  const needle = keyword.trim().toLowerCase();
  if (!needle) return [...options];
  return options.filter((option) =>
    `${option.title} ${option.id} ${option.group}`.toLowerCase().includes(needle),
  );
}

type ResolvedTermMember = {
  id: string;
  title: string;
  kind: TermMemberKind | null;
  offline: boolean;
};

export function resolveTermMembers(
  term: Pick<BusinessTerm, "members" | "member_status">,
  optionById: ReadonlyMap<string, TermMemberOption>,
): ResolvedTermMember[] {
  return term.members.map((id) => {
    const option = optionById.get(id);
    return {
      id,
      title: option?.title ?? id,
      kind: option?.kind ?? null,
      offline: term.member_status[id] === "offline",
    };
  });
}
