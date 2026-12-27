import assert from "node:assert/strict";
import type { CompiledCrystalChart } from "../src/compiler/crystal_chart.ts";

export function drawn(compiled: CompiledCrystalChart | null) {
  assert.ok(compiled);
  const { plot } = compiled;
  return plot.kind === "series" ? plot.layers.map((layer) => layer.measure) : [plot.measure];
}
