import { requireReference, type Formula, type Metric, type SemanticCatalog } from "@pa/semantic";
export function metricDefinition(catalog: Pick<SemanticCatalog, "metrics">, metric: Metric) {
  if ("dataset" in metric) return metric.description;
  function render(f: Formula): string {
    if ("metric" in f) return requireReference(catalog.metrics, f.metric).title;
    if (f.op === "availability_guard")
      return `${render(f.value)}（${render(f.availability)}大于零时）`;
    const symbol = { ratio: "÷", add: "+", sub: "−", mul: "×" }[f.op];
    return `（${render(f.left)} ${symbol} ${render(f.right)}）`;
  }
  return render(metric.formula);
}
