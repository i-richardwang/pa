import type { ArtifactView, BoardSummary, CertifiedUnitView } from "@pa/kernel/protocol";
import type { PaletteSources } from "./palette_item";

/** Palette entries from loaded lists; `undefined` means still loading and renders a placeholder. */
export function buildPaletteSources({
  units,
  boards,
  artifacts,
  isLoading,
}: {
  units?: readonly CertifiedUnitView[];
  boards?: readonly BoardSummary[];
  artifacts?: readonly ArtifactView[];
  isLoading: boolean;
}): PaletteSources {
  return {
    units:
      units?.map((unit) => ({
        id: unit.id,
        title: unit.title,
        description: unit.description ?? "",
      })) ?? null,
    boards:
      boards?.map((board) => ({ id: board.id, title: board.title, preset: board.preset })) ?? null,
    artifacts: artifacts?.map((artifact) => ({ id: artifact.id, title: artifact.title })) ?? null,
    isLoading,
  };
}
