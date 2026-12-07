export type Rgb = { r: number; g: number; b: number };

const HEX = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i;

export function parseHex(color: string): Rgb | null {
  const match = HEX.exec(color);
  if (!match) return null;
  const [r, g, b] = match.slice(1).map((part) => Number.parseInt(part, 16));
  return { r, g, b };
}

export function toHex({ r, g, b }: Rgb): string {
  return `#${[r, g, b].map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;
}

export function mix(a: Rgb, b: Rgb, t: number): Rgb {
  return {
    r: Math.round(a.r + (b.r - a.r) * t),
    g: Math.round(a.g + (b.g - a.g) * t),
    b: Math.round(a.b + (b.b - a.b) * t),
  };
}

function channel(value: number): number {
  const c = value / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

export function luminance(color: Rgb): number {
  return 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b);
}

export function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const BLACK: Rgb = { r: 0, g: 0, b: 0 };
const WHITE: Rgb = { r: 255, g: 255, b: 255 };

// 3:1 为 WCAG 对图形与大字号文字的最低对比度；数值标签只是辅助读数，按此保留系列色相。
const INK_CONTRAST = 3;

/** 把系列色朝黑或白逐步收敛，直到在给定底色上可读；无法解析的颜色原样返回。 */
export function readableInk(color: string, background: string): string {
  const base = parseHex(color);
  const surface = parseHex(background);
  if (!base || !surface) return color;
  const toward = luminance(surface) > 0.5 ? BLACK : WHITE;
  for (let t = 0; t <= 1; t += 0.05) {
    const candidate = mix(base, toward, t);
    if (contrast(candidate, surface) >= INK_CONTRAST) return toHex(candidate);
  }
  return toHex(toward);
}
