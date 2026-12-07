export type ViewScene = "card" | "tile" | "page";

export type SceneTraits = {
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
    countBar: "h-7.5 border-trans-10 border-t px-2 text-secondary",
  },
  tile: {
    emptyPad: "py-4",
    fill: true,
    allRows: true,
    title: false,
    inlineChrome: true,
    scopeBand: false,
    cellPad: "px-2 py-1.5",
    countBar: "h-7 pt-1 text-tertiary leading-4",
  },
  page: {
    emptyPad: "py-6",
    fill: true,
    allRows: true,
    title: false,
    inlineChrome: false,
    scopeBand: false,
    cellPad: "px-2.5 py-2",
    countBar: "h-7.5 border-trans-10 border-t px-2 text-secondary",
  },
};
