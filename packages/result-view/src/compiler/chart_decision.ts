import {
  type CrystalBoxPayload,
  type PresentationMode,
  semanticDimensions,
} from "@pa/kernel/protocol";

/** Everything the choice of a result's presentation depends on. */
export interface ResultShape {
  rows: number;
  /** Distinct observation points among the rows. */
  clocks: number;
  dimensions: number;
  measures: number;
  numericMeasures: number;
  /** The view keeps only its first N rows. */
  limited: boolean;
}

export type Stage =
  | "empty"
  | "kpi"
  | "trend"
  | "grouped_trend"
  | "categorical"
  | "matrix"
  | "table";

/** The stage decision table: the first matching row decides. */
export const STAGE_RULES: readonly { stage: Stage; when: (shape: ResultShape) => boolean }[] = [
  { stage: "empty", when: (s) => s.rows === 0 },
  { stage: "table", when: (s) => s.measures === 0 },
  {
    stage: "kpi",
    when: (s) =>
      s.rows === 1 &&
      (s.dimensions === 0 || (s.dimensions === 1 && s.measures === 1 && !s.limited)),
  },
  { stage: "table", when: (s) => s.rows === 1 || s.numericMeasures === 0 },
  { stage: "trend", when: (s) => s.clocks > 1 && s.dimensions === 0 },
  { stage: "grouped_trend", when: (s) => s.clocks > 1 && s.dimensions === 1 },
  { stage: "table", when: (s) => s.clocks > 1 },
  { stage: "categorical", when: (s) => s.dimensions === 1 },
  { stage: "matrix", when: (s) => s.dimensions === 2 },
  { stage: "table", when: () => true },
];

export function decideStage(shape: ResultShape): Stage {
  return STAGE_RULES.find((rule) => rule.when(shape))!.stage;
}

export function resultShape(payload: CrystalBoxPayload): ResultShape {
  const clock = payload.columns.find((c) => c.role === "clock");
  const measures = payload.columns.filter((c) => c.role === "measure");
  return {
    rows: payload.rows.length,
    clocks: clock ? new Set(payload.rows.map((row) => row[clock.key]?.value)).size : 1,
    dimensions: semanticDimensions(payload.columns, payload.rows).length,
    measures: measures.length,
    numericMeasures: measures.filter((c) => c.scalar === "number").length,
    limited: payload.view_spec.limit !== undefined,
  };
}

export type ViewMode = PresentationMode;
