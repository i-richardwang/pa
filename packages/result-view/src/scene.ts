export const VIEW_SCENES = {
  card: { height: 320, rankLimit: 321 },
  tile: { height: 240, rankLimit: 280 },
} as const;
export type ViewScene = keyof typeof VIEW_SCENES;
