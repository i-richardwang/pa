// 序列化图表配置只写入 light 值，暗色主题下由渲染端经 CHART_DARK_COLORS 映射到 dark。
export type TokenPair = { readonly light: string; readonly dark: string };

// 须与 tokens.css 中同名语义变量解析后的值一致（由 design_tokens.test.ts 校验）。
export const UI_TOKENS: Record<string, TokenPair> = {
  primary: { light: "#191919", dark: "#fafafb" },
  secondary: { light: "#767676", dark: "#9e9e9e" },
  tertiary: { light: "#aaaaaa", dark: "#767676" },
  inverse: { light: "#fafafb", dark: "#191919" },
  "gray-strong": { light: "#767676", dark: "#9e9e9e" },
  "gray-stronger": { light: "#4c4c4c", dark: "#d1d1d1" },
  "gray-strongest": { light: "#3f3f3f", dark: "#dedede" },
  "gray-weak": { light: "#b8b8b8", dark: "#5a5a5a" },
  "gray-weaker": { light: "#ebebeb", dark: "#313131" },
  "input-placeholder": { light: "#19191973", dark: "#fafafb8c" },
  "app-background": { light: "#f7f7f8", dark: "#121213" },
  "surface-primary": { light: "#ffffff", dark: "#161616" },
  "surface-secondary": { light: "#fafafb", dark: "#232323" },
  "surface-tertiary": { light: "#f7f7f8", dark: "#232323" },
  "surface-inverse": { light: "#191919", dark: "#fafafb" },
  "surface-control": { light: "#ffffffcc", dark: "#ffffff0a" },
  "surface-control-hover": { light: "#00000005", dark: "#ffffff12" },
  "surface-elevated": { light: "#ffffff", dark: "#232323" },
  "bg-popover": { light: "#ffffffbf", dark: "#272727bf" },
  "bg-modal": { light: "#ffffffcc", dark: "#1e1e1ebf" },
  "dimmer-color": { light: "#0a0a0a1a", dark: "#0e0e0e80" },
  "trans-2": { light: "#00000005", dark: "#ffffff08" },
  "trans-5": { light: "#0000000a", dark: "#ffffff0f" },
  "trans-10": { light: "#00000017", dark: "#ffffff1a" },
  "trans-15": { light: "#00000026", dark: "#ffffff29" },
  "trans-20": { light: "#00000033", dark: "#ffffff36" },
  "trans-25": { light: "#00000040", dark: "#ffffff40" },
  "trans-interactive": { light: "#438ae826", dark: "#438ae826" },
  "trans-blue": { light: "#174d801a", dark: "#bdd5fa21" },
  "interactive-weak": { light: "#7eaff7", dark: "#1b66ba" },
  "interactive-base": { light: "#5695f1", dark: "#307edf" },
  "interactive-strong": { light: "#307edf", dark: "#5695f1" },
  "blue-base": { light: "#438ae8", dark: "#438ae8" },
  "blue-weaker": { light: "#e9f1fe", dark: "#1b2936" },
  "blue-strong": { light: "#174d80", dark: "#bdd5fa" },
  "ruby-base": { light: "#d9303b", dark: "#f76972" },
  "ruby-weak": { light: "#eb4c57", dark: "#f25a64" },
  "ruby-strong": { light: "#a1131c", dark: "#f57e86" },
  "ruby-weaker": { light: "#fee7e8", dark: "#450d11" },
  "ruby-surface": { light: "#fdf1f2", dark: "#241517" },
  "jade-base": { light: "#31a66c", dark: "#46c686" },
  "yellow-base": { light: "#d29c0d", dark: "#d29c0d" },
  "yellow-strong": { light: "#6f4e17", dark: "#fcf0b6" },
  "shadow-color": { light: "rgba(25, 25, 25, 0.12)", dark: "rgba(0, 0, 0, 0.4)" },
};

const SERIES_PALETTE = [
  "#5695f1",
  "#f7bfb4",
  "#68c198",
  "#e9c750",
  "#c6a6f0",
  "#ade5b9",
  "#eb8080",
  "#a6cbee",
  "#b2966d",
  "#e3d0fb",
  "#a8bfd0",
  "#e0efa2",
] as const;

// 默认色板在浅色与深色主题下取同一组色值。
export const CHART_SERIES: readonly TokenPair[] = SERIES_PALETTE.map((color) => ({
  light: color,
  dark: color,
}));

export const CHART_CHROME = {
  axisText: UI_TOKENS.tertiary,
  valueText: UI_TOKENS.secondary,
  gridLine: UI_TOKENS["trans-10"],
  gridEdge: UI_TOKENS["trans-15"],
  surface: UI_TOKENS["surface-primary"],

  pointerBand: { light: "rgba(0, 0, 0, 0.04)", dark: "rgba(255, 255, 255, 0.06)" },
  pointerLine: UI_TOKENS.secondary,

  blurred: { light: "#dedede", dark: "#4c4c4c" },
} as const satisfies Record<string, TokenPair>;

// 数值标签底片由渲染端按主题直接取值：浅色底片与绘图面同为白色，不能进入按浅色值查表的暗色映射。
export const VALUE_LABEL_CHIP = {
  fill: { light: UI_TOKENS["surface-primary"].light, dark: UI_TOKENS["surface-secondary"].dark },
  edge: UI_TOKENS["trans-10"],
} as const satisfies Record<string, TokenPair>;

// 须与 tokens.css 的 --font-sans 保持一致。
export const FONT_FAMILY =
  "'Inter Variable', Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif";

export const TABLE_SHADING_TOKENS = {
  surface: UI_TOKENS["surface-primary"],
  palettes: {
    traffic_lights: {
      label: "红黄绿",
      stops: [
        { light: "#f57e86", dark: "#eb4c57" },
        { light: "#f8f5e2", dark: "#fcf0b6" },
        { light: "#4dd28f", dark: "#3eba7c" },
      ],
    },
    red_blue: {
      label: "红蓝",
      stops: [
        { light: "#f25494", dark: "#f25494" },
        { light: "#f7e5ff", dark: "#34004d" },
        { light: "#91a1ff", dark: "#91a1ff" },
      ],
    },
    viridis: {
      label: "翠绿",
      stops: [
        { light: "#fff6a5", dark: "#5b1f6a" },
        { light: "#4da198", dark: "#4da198" },
        { light: "#5b1f6a", dark: "#fff6a5" },
      ],
    },
    magma: {
      label: "熔岩",
      stops: [
        { light: "#fcfdbf", dark: "#1b1b79" },
        { light: "#d65b8f", dark: "#d65b8f" },
        { light: "#1b1b79", dark: "#fcfdbf" },
      ],
    },
  },
} as const;
