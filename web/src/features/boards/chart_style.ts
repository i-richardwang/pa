import { type ChartStyle, STANDARD_STYLE } from "@pa/result-view";

export function sameStyle(a: ChartStyle = STANDARD_STYLE, b: ChartStyle = STANDARD_STYLE) {
  if (a.design !== b.design) return false;
  const { palette: left } = a,
    { palette: right } = b;
  return (
    left === right ||
    (Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((color, i) => color === right[i]))
  );
}
