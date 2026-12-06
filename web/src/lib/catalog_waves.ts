import type { CatalogDto, Wave } from "@pa/semantic";

export function sortWaves(waves: readonly Wave[]): Wave[] {
  return [...waves].sort(
    (left, right) => left.date.localeCompare(right.date) || left.id.localeCompare(right.id),
  );
}

export function collectCatalogWaves(
  catalog: CatalogDto | undefined,
  order: "ascending" | "descending" = "ascending",
): Wave[] {
  if (!catalog) return [];
  const seen = new Map<string, Wave>();
  for (const ctx of Object.values(catalog.time_context)) {
    for (const wave of ctx.occurrences ?? []) {
      if (!seen.has(wave.id)) seen.set(wave.id, wave);
    }
  }
  const waves = sortWaves([...seen.values()]);
  return order === "descending" ? waves.reverse() : waves;
}
