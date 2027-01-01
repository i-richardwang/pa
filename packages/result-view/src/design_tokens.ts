export type TokenPair = { readonly light: string; readonly dark: string };

// 须与 tokens.css 中同名语义变量解析后的值一致（由 design_tokens.test.ts 校验）。
export const UI_TOKENS: Record<string, TokenPair> = {
  // 涨与跌的方向色：系统不知道升高是好是坏，因此不用绿与红。
  "chart-positive": { light: "#316cae", dark: "#75aef5" },
  "chart-negative": { light: "#a05417", dark: "#f6b15b" },
  "chart-reference": { light: "#696969", dark: "#a7a7a7" },
  "chart-benchmark": { light: "#424242", dark: "#c4c4c4" },
  primary: { light: "#1a1a1a", dark: "#ececec" },
  secondary: { light: "#5c5c5c", dark: "#919191" },
  tertiary: { light: "#8a8a8a", dark: "#707070" },
  inverse: { light: "#fafafa", dark: "#141414" },
  "gray-strong": { light: "#5c5c5c", dark: "#919191" },
  "gray-stronger": { light: "#424242", dark: "#c4c4c4" },
  "gray-weak": { light: "#a3a3a3", dark: "#737373" },
  "gray-weaker": { light: "#e8e8e8", dark: "#303030" },
  "input-placeholder": { light: "#19191973", dark: "#fafafb8c" },
  "pa-track": { light: "#e4e4e4", dark: "#171717" },
  "pa-thumb": { light: "#ffffff", dark: "#363636" },
  "app-background": { light: "#e1e1e1", dark: "#141414" },
  "surface-primary": { light: "#fafafa", dark: "#222222" },
  "surface-secondary": { light: "#f2f2f2", dark: "#1b1b1b" },
  "surface-tertiary": { light: "#ebebeb", dark: "#323232" },
  "surface-inverse": { light: "#1a1a1a", dark: "#ececec" },
  "surface-control": { light: "#fafafa", dark: "#2b2b2b" },
  "surface-control-hover": { light: "#00000005", dark: "#ffffff12" },
  "surface-elevated": { light: "#fafafa", dark: "#262626" },
  "bg-popover": { light: "#fafafa", dark: "#262626" },
  "bg-modal": { light: "#ffffffcc", dark: "#1e1e1ebf" },
  "dimmer-color": { light: "#0a0a0a1a", dark: "#0e0e0e80" },
  "trans-2": { light: "#00000005", dark: "#ffffff08" },
  "trans-5": { light: "#0000000a", dark: "#ffffff0f" },
  "trans-10": { light: "#1a1a1a14", dark: "#ececec12" },
  "trans-15": { light: "#1a1a1a24", dark: "#ececec1f" },
  "trans-20": { light: "#00000033", dark: "#ffffff36" },
  "trans-25": { light: "#00000040", dark: "#ffffff40" },
  "trans-interactive": { light: "#1a1a1a0d", dark: "#ececec0a" },
  "trans-blue": { light: "#174d801a", dark: "#bdd5fa21" },
  "interactive-weak": { light: "#5c5c5c", dark: "#919191" },
  "interactive-base": { light: "#1a1a1a", dark: "#ececec" },
  "interactive-strong": { light: "#1a1a1a", dark: "#ececec" },
  "on-interactive": { light: "#fafafa", dark: "#141414" },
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

// 前四项沿用 Cromma 图表色。分组趋势扩展到八色，跨主题保持同一序位。
export const CHART_SERIES: readonly TokenPair[] = [
  { light: "#3a75bf", dark: "#75aef5" },
  { light: "#399d57", dark: "#6ccd83" },
  { light: "#ad51a7", dark: "#dc89d5" },
  { light: "#c48225", dark: "#f6b15b" },
  { light: "#168599", dark: "#61cfde" },
  { light: "#ad5041", dark: "#e48572" },
  { light: "#7458b0", dark: "#ad9af2" },
  { light: "#85822b", dark: "#cdcb69" },
];
export const CHART_CHROME = {
  axisText: UI_TOKENS.secondary,
  labelText: UI_TOKENS.primary,
  reference: UI_TOKENS["chart-reference"],
  gridLine: UI_TOKENS["gray-weaker"],
  baseLine: { light: "#dadada", dark: "#3b3b3b" },
  zeroLine: UI_TOKENS["gray-weak"],
  surface: UI_TOKENS["surface-primary"],

  pointerBand: { light: "rgba(0, 0, 0, 0.04)", dark: "rgba(255, 255, 255, 0.06)" },
  pointerLine: UI_TOKENS["gray-weak"],

  blurred: { light: "#d6d6d6", dark: "#4c4c4c" },
} as const satisfies Record<string, TokenPair>;

// Canvas 无法直接读取 CSS 变量，沿用 Cromma 的 --font-sans。
export const FONT_FAMILY =
  "'Google Sans Flex Variable', ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif";

// 深蓝与陶土领衔。各序位在两种阅读环境下保持相同的色相关系。
export const MINERAL_SERIES: readonly TokenPair[] = [
  { light: "#264d6a", dark: "#91bddb" },
  { light: "#b35837", dark: "#ed9871" },
  { light: "#267f78", dark: "#68c9b9" },
  { light: "#80568c", dark: "#c797d4" },
  { light: "#a67a22", dark: "#dfbd70" },
  { light: "#506e9c", dark: "#8ea4ee" },
  { light: "#984864", dark: "#ec8caf" },
  { light: "#697d43", dark: "#b3c683" },
];
