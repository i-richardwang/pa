type Rgb = { r: number; g: number; b: number };

const HEX = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i;

export function parseHex(color: string): Rgb | null {
  const match = HEX.exec(color);
  if (!match) return null;
  const [r, g, b] = match.slice(1).map((part) => Number.parseInt(part, 16));
  return { r, g, b };
}
