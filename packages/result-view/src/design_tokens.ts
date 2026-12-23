// 序列化图表配置只写入 light 值，暗色主题下由渲染端经 CHART_DARK_COLORS 映射到 dark。
export type TokenPair = { readonly light: string; readonly dark: string };

// 须与 tokens.css 中同名语义变量解析后的值一致（由 design_tokens.test.ts 校验）。
export const UI_TOKENS: Record<string, TokenPair> = {
  // 涨与跌的方向色：系统不知道升高是好是坏，因此不用绿与红。
  "chart-positive": { light: "#2563d9", dark: "#5c9eff" },
  "chart-negative": { light: "#bd5510", dark: "#ea7a40" },
  "chart-reference": { light: "#687789", dark: "#a3b3ca" },
  "chart-benchmark": { light: "#4c4c4c", dark: "#d1d1d1" },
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
  "bg-popover": { light: "#fffffffa", dark: "#272727fa" },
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
  "on-interactive": { light: "#ffffff", dark: "#ffffff" },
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

// 顺序即可区分性：前四色两两可分，八色相邻可分（含红绿色觉异常），且都不低于 3:1。
export const CHART_SERIES: readonly TokenPair[] = [
  { light: "#478df5", dark: "#5c9eff" },
  { light: "#e07238", dark: "#ea7a40" },
  { light: "#16a384", dark: "#37b696" },
  { light: "#8552d3", dark: "#905fe1" },
  { light: "#b58913", dark: "#c3972a" },
  { light: "#e85d95", dark: "#f2669e" },
  { light: "#099acf", dark: "#2eabe1" },
  { light: "#3da454", dark: "#52b766" },
];
export const CHART_CHROME = {
  axisText: UI_TOKENS.secondary,
  labelText: UI_TOKENS.primary,
  reference: UI_TOKENS["chart-reference"],
  gridLine: { light: "#f1f1f1", dark: "#262626" },
  baseLine: { light: "#dadada", dark: "#3d3d3d" },
  zeroLine: UI_TOKENS["gray-weak"],
  surface: UI_TOKENS["surface-primary"],

  pointerBand: { light: "rgba(0, 0, 0, 0.04)", dark: "rgba(255, 255, 255, 0.06)" },
  pointerLine: UI_TOKENS["gray-weak"],

  blurred: { light: "#dedede", dark: "#4c4c4c" },
} as const satisfies Record<string, TokenPair>;

// 须与 tokens.css 的 --font-sans 保持一致。
export const FONT_FAMILY =
  "'Inter Variable', Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif";
