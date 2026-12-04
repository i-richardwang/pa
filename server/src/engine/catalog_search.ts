import type { CubeMember } from "../ports/cube_gateway.js";

export type SearchableMember = Pick<CubeMember, "title" | "description"> & {
  ai_context?: string;
};
export type SearchableView = {
  measures: SearchableMember[];
  dimensions: SearchableMember[];
};

function titleHit(token: string, m: SearchableMember): boolean {
  return m.title.toLowerCase().includes(token.toLowerCase());
}

export function memberHit(token: string, m: SearchableMember, withFallback: boolean): boolean {
  const term = token.toLowerCase();
  return (
    titleHit(term, m) ||
    (withFallback &&
      [(m.description ?? "").toLowerCase(), (m.ai_context ?? "").toLowerCase()].some((text) =>
        text.includes(term),
      ))
  );
}

export function memberFallbackTokens(tokens: string[], views: SearchableView[]): Set<string> {
  const members = views.flatMap((v) => [...v.measures, ...v.dimensions]);
  return new Set(tokens.filter((t) => !members.some((m) => titleHit(t, m))));
}

export function hitCount(tokens: string[], haystack: string[]): number {
  return tokens.filter((t) => {
    const term = t.toLowerCase();
    return haystack.some((s) => s.includes(term));
  }).length;
}

export function rankMembers<T extends SearchableMember>(
  tokens: string[],
  members: T[],
  fallbackTokens: Set<string>,
): T[] {
  return members
    .map((m, i) => ({
      m,
      i,
      score: tokens.filter((t) => memberHit(t, m, fallbackTokens.has(t))).length,
    }))
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .map((s) => s.m);
}
