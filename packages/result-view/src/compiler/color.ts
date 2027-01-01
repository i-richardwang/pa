import { CHART_SERIES, MINERAL_SERIES } from "../design_tokens.ts";

type Rgb = { r: number; g: number; b: number };

const HEX = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i;

export function parseHex(color: string): Rgb | null {
  const match = HEX.exec(color);
  if (!match) return null;
  const [r, g, b] = match.slice(1).map((part) => Number.parseInt(part, 16));
  return { r, g, b };
}

function asHex(channels: number[]) {
  return `#${channels.map((c) => Math.round(c).toString(16).padStart(2, "0")).join("")}`;
}

function luminance(channels: number[]) {
  return channels.reduce((sum, channel, i) => {
    const v = channel / 255;
    return (
      sum + [0.2126, 0.7152, 0.0722][i]! * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
    );
  }, 0);
}

/** A series that is clear as a stroke can still be too pale for small type. */
export function textInk(color: string, dark: boolean) {
  const rgb = parseHex(color);
  if (!rgb) return color;
  const channels = [rgb.r, rgb.g, rgb.b];
  const lightness = luminance(channels);
  if (dark ? lightness >= 0.28 : lightness <= 0.17) return color;
  return asHex(channels.map((c) => (dark ? c + (255 - c) * 0.4 : c * 0.75)));
}

const calibrated = [...CHART_SERIES, ...MINERAL_SERIES];

/** Author on light paper. Re-entering a calibrated colour restores its exact night ink. */
export function customInk(hex: string) {
  const light = hex.toLowerCase();
  const preset = calibrated.find((pair) => pair.light === light);
  if (preset) return preset;
  const rgb = parseHex(light);
  if (!rgb) return null;
  const channels = [rgb.r, rgb.g, rgb.b];
  // Lift the neutral component and scale all channel differences together.
  // Preserve hue without pushing dark greens and cyans to the edge of the gamut.
  const gray = rgb.g + 0.2126 * (rgb.r - rgb.g) + 0.0722 * (rgb.b - rgb.g);
  const target = 160 + gray * 0.2;
  const pressure = Math.max(
    (Math.max(...channels) - gray) / (250 - target),
    (gray - Math.min(...channels)) / (target - 36),
  );
  // Approach the gamut boundary smoothly, so neighbouring shades keep their order.
  const scale = 1 / Math.hypot(1, pressure);
  return { light, dark: asHex(channels.map((c) => target + (c - gray) * scale)) };
}

// The tightest pair in the two calibrated night palettes is 31 RGB units apart.
const SERIES_GAP = 30;

function rgbChannels(hex: string) {
  const { r, g, b } = parseHex(hex)!;
  return [r, g, b];
}

function gap(a: number[], b: number[]) {
  return Math.hypot(...a.map((value, i) => value - b[i]!));
}

export function similarSwatch(colors: string[], slot: number) {
  const selected = rgbChannels(colors[slot]!);
  return colors.findIndex((hex, i) => i !== slot && gap(rgbChannels(hex), selected) < SERIES_GAP);
}

/** Vary brightness and chroma along the original hue. Prefer the closest usable shade. */
function nightVariant(base: number[], used: number[][]) {
  const distance = (rgb: number[]) => Math.min(...used.map((other) => gap(rgb, other)));
  let best = base;
  let widest = distance(base);
  if (widest >= SERIES_GAP) return base;

  const gray = (Math.max(...base) + Math.min(...base)) / 2;
  let shift = Infinity;
  for (let scale = 0.5; scale <= 2; scale += 0.25) {
    const chroma = base.map((c) => (c - gray) * scale);
    for (let level = 80; level <= 248; level += 4) {
      const candidate = chroma.map((c) => Math.round(c + level));
      // 0.25 keeps a contrast of at least 4.5:1 against the dark surface.
      if (candidate.some((c) => c < 0 || c > 255) || luminance(candidate) < 0.25) continue;
      // Stop trading fidelity for distance at the classic palette's closest pair.
      const separation = Math.min(45, distance(candidate));
      const move = gap(candidate, base);
      if (separation > widest || (separation === widest && move < shift)) {
        widest = separation;
        shift = move;
        best = candidate;
      }
    }
  }
  return best;
}

export function customPalette(colors: string[]) {
  const pairs = colors.map((hex, i) => customInk(hex) ?? CHART_SERIES[i]!);
  const used: number[][] = [];
  // Reserve the untouched preset swatches before fitting author-selected colours.
  const order = pairs
    .map((pair, i) => ({
      i,
      priority: calibrated.includes(pair) ? 1 : luminance(rgbChannels(pair.light)),
    }))
    .sort((a, b) => b.priority - a.priority);
  for (const { i } of order) {
    const pair = pairs[i]!;
    const night = nightVariant(rgbChannels(pair.dark), used);
    used.push(night);
    pairs[i] = { light: pair.light, dark: asHex(night) };
  }
  return pairs;
}
