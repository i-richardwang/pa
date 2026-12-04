import type { AnalysisDefinition } from "../semantic_core/semantic_analysis.js";
import type { TimeIntent } from "../semantic_core/time_contract.js";

export type BoardTimeOverrideStatus = "applied" | "unsupported";

export function applyBoardTimeOverride(
  definition: AnalysisDefinition,
  time: TimeIntent,
): { definition: AnalysisDefinition; status: BoardTimeOverrideStatus } {
  if ("composition" in definition || definition.derived)
    return { definition, status: "unsupported" };
  return {
    status: "applied",
    definition: { ...definition, query: { ...definition.query, time } },
  };
}
