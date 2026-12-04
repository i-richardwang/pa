import type { ViewScene } from "../../src/presentation_core/chart_config.js";

export type { ViewScene };

type SceneTraits = {
  emptyPad: string;
  fill: boolean;
  allRows: boolean;
  title: boolean;
  inlineChrome: boolean;
  scopeBand: boolean;
  cellPad: string;
  countBar: string;
};

export const VIEW_SCENES: Record<ViewScene, SceneTraits> = {
  card: {
    emptyPad: "py-6",
    fill: false,
    allRows: false,
    title: true,
    inlineChrome: true,
    scopeBand: true,
    cellPad: "px-2.5 py-2",
    countBar: "h-7.5 border-pa-line border-t px-2 text-pa-muted",
  },
  tile: {
    emptyPad: "py-4",
    fill: true,
    allRows: true,
    title: false,
    inlineChrome: true,
    scopeBand: false,
    cellPad: "px-2 py-1.5",
    countBar: "h-7 pt-1 text-pa-faint leading-4",
  },
  page: {
    emptyPad: "py-6",
    fill: true,
    allRows: true,
    title: false,
    inlineChrome: false,
    scopeBand: false,
    cellPad: "px-2.5 py-2",
    countBar: "h-7.5 border-pa-line border-t px-2 text-pa-muted",
  },
};
