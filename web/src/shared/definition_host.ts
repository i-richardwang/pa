import type { CardHost } from "@pa/result-view";
import { copyText } from "#/lib/clipboard";
import { fetchMetricRecipe } from "#/queries";

export function definitionHost(runId: string): Pick<CardHost, "copyText" | "metricRecipe"> {
  return { copyText, metricRecipe: (measure, signal) => fetchMetricRecipe(runId, measure, signal) };
}
