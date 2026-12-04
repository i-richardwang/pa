import type { AnalysisDefinition, SemanticViewIntent } from "../semantic_core/semantic_analysis.js";
import type { ViewPreferences } from "../presentation_core/view_preferences.js";

export const ANALYSIS_RETENTION_DAYS = 180;

export type AnalysisRecord = {
  id: string;
  owner: string;
  definition: AnalysisDefinition;
  created_at: string;
};

export type AnalysisViewRecord = {
  id: string;
  analysis_id: string;
  intent: SemanticViewIntent;
  preferences: ViewPreferences;
  created_at: string;
};

export type OwnedAnalysisView = {
  analysis: AnalysisRecord;
  view: AnalysisViewRecord;
};

export class AnalysisNotFoundError extends Error {}
export class AnalysisViewNotFoundError extends Error {}

export type AnalysisRepository = {
  create(
    owner: string,
    definition: AnalysisDefinition,
    intent: SemanticViewIntent,
    preferences?: ViewPreferences,
  ): Promise<OwnedAnalysisView>;
  createView(
    owner: string,
    analysisId: string,
    intent: SemanticViewIntent,
    preferences?: ViewPreferences,
  ): Promise<OwnedAnalysisView>;
  getAnalysis(id: string): Promise<AnalysisRecord | null>;
  getView(id: string): Promise<AnalysisViewRecord | null>;
  resolveOwnedAnalysis(id: string, owner: string): Promise<AnalysisRecord>;
  resolveOwnedView(id: string, owner: string): Promise<OwnedAnalysisView>;
  removeExpired(): Promise<number>;
};
