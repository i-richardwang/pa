import type {
  ArtifactView,
  BoardSummary,
  CertifiedUnitView,
  OfficialViewSummary,
} from "@pa/server/console-protocol";
import type { PaletteSources } from "./palette_item";

/** Palette entries from loaded lists; `undefined` means still loading and renders a placeholder. */
export function buildPaletteSources({
  views,
  units,
  boards,
  artifacts,
  isLoading,
  incomplete = false,
}: {
  views?: readonly OfficialViewSummary[];
  units?: readonly CertifiedUnitView[];
  boards?: readonly BoardSummary[];
  artifacts?: readonly ArtifactView[];
  isLoading: boolean;
  incomplete?: boolean;
}): PaletteSources {
  return {
    views:
      views?.map((view) => ({
        id: view.id,
        title: view.title,
        description: view.description ?? "",
        domain: view.domain,
      })) ?? null,
    units:
      units?.map((unit) => ({
        id: unit.id,
        title: unit.title,
        description: unit.description ?? "",
      })) ?? null,
    boards:
      boards?.map(({ id, title, preset, layout_mode }) => ({ id, title, preset, layout_mode })) ??
      null,
    artifacts: artifacts?.map((artifact) => ({ id: artifact.id, title: artifact.title })) ?? null,
    isLoading,
    incomplete,
  };
}
