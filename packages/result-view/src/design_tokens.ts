// 序列化图表配置只写入 light 值，暗色主题下由渲染端经 CHART_DARK_COLORS 映射到 dark。
export type TokenPair = { readonly light: string; readonly dark: string };

// 须与 tokens.css 中同名语义变量解析后的值一致（由 design_tokens.test.ts 校验）。
export const UI_TOKENS: Record<string, TokenPair> = {
  "chart-positive": { light: "#08795c", dark: "#54d5a4" },
  "chart-negative": { light: "#c03850", dark: "#ff8595" },
  "chart-reference": { light: "#687789", dark: "#a3b3ca" },
  "chart-benchmark": { light: "#93600d", dark: "#edbd69" },
  primary: { light: "#191919", dark: "#fafafb" },
  secondary: { light: "#767676", dark: "#9e9e9e" },
  tertiary: { light: "#aaaaaa", dark: "#767676" },
  inverse: { light: "#fafafb", dark: "#191919" },
  "gray-strong": { light: "#767676", dark: "#9e9e9e" },
  "gray-stronger": { light: "#4c4c4c", dark: "#d1d1d1" },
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

export const CHART_SERIES: readonly TokenPair[] = [
  { light: "#3564cf", dark: "#80aaff" },
  { light: "#098477", dark: "#53d0bf" },
  { light: "#ad580c", dark: "#f9b468" },
  { light: "#8252bb", dark: "#c4a3ff" },
  { light: "#bf4167", dark: "#ff96b0" },
  { light: "#127499", dark: "#70c8f2" },
  { light: "#647822", dark: "#c0d574" },
  { light: "#b34231", dark: "#ff9986" },
  { light: "#5560a6", dark: "#a4aafa" },
  { light: "#8e6371", dark: "#e9acc2" },
  { light: "#377745", dark: "#8bd58f" },
  { light: "#925122", dark: "#e4af83" },
];
export const CHART_CHROME = {
  axisText: UI_TOKENS.secondary,
  reference: UI_TOKENS["chart-reference"],
  gridLine: UI_TOKENS["trans-10"],
  gridEdge: UI_TOKENS["trans-15"],
  zeroLine: UI_TOKENS["gray-weak"],
  surface: UI_TOKENS["surface-primary"],

  pointerBand: { light: "rgba(0, 0, 0, 0.04)", dark: "rgba(255, 255, 255, 0.06)" },
  pointerLine: UI_TOKENS.secondary,

  blurred: { light: "#dedede", dark: "#4c4c4c" },
} as const satisfies Record<string, TokenPair>;

// 须与 tokens.css 的 --font-sans 保持一致。
export const FONT_FAMILY =
  "'Inter Variable', Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif";
