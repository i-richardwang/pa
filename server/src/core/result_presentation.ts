import { evaluatePresentationGuard, type Presentation, type QueryResult } from "@pa/semantic";
import { ValidationError } from "../engine/errors.ts";

export function resultPresentation(
  result: QueryResult,
  view: Presentation,
  includeTotals: boolean,
) {
  try {
    return evaluatePresentationGuard(result, view, includeTotals);
  } catch (e) {
    throw new ValidationError(e instanceof Error ? e.message : "展示设置无效");
  }
}
