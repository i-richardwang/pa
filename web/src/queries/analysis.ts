import type {
  AttributionPayload,
  BaselineComparison,
  CrystalBoxPayload,
  DimensionValues,
  MetricDefinitionDoc,
} from "@pa/kernel/protocol";
import type { DrilldownPage, ResolvedPins } from "@pa/server/console-protocol";
import { queryOptions, skipToken, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  archiveArtifactFn,
  archivePersonalMetricFn,
  changeArtifactFn,
  compareArtifactDriftFn,
  upgradeArtifactFn,
  compareBaselineFn,
  defineMetricFn,
  deleteAgentSessionFn,
  dismissAgentProposalFn,
  executeAgentProposalFn,
  explainCardFn,
  exportCsvFn,
  getAgentSessionFn,
  getCardFn,
  getShownCardFn,
  getOrgDirectoryFn,
  getAgentConfigFn,
  listSourcesFn,
  listVisibleTermsFn,
  inspectRecordsFn,
  listAgentSessionsFn,
  listArtifactsFn,
  listCertifiedUnitsFn,
  listCardDimensionValuesFn,
  listOfficialViewsFn,
  rerunCardFn,
  runArtifactFn,
  runQueryFn,
  inspectMetricFn,
  metricRecipeFn,
  certifyMetricFn,
  getCertificationRecordFn,
  planCertificationFn,
  listPersonalMetricsFn,
  saveArtifactFn,
} from "#/functions";
import { queryKeys } from "./keys_factory";

type SaveArtifactInput = Parameters<typeof saveArtifactFn>[0]["data"];
type RunQueryInput = Parameters<typeof runQueryFn>[0]["data"];
type RerunCardInput = Parameters<typeof rerunCardFn>[0]["data"];
export type InspectRecordsInput = Parameters<typeof inspectRecordsFn>[0]["data"];
type ArtifactRunInput = Parameters<typeof runArtifactFn>[0]["data"];

export const agentConfigQueryOptions = queryOptions({
  queryKey: queryKeys.agentConfig,
  queryFn: ({ signal }) => getAgentConfigFn({ signal }),
  staleTime: 5 * 60_000,
});

export const visibleTermsQueryOptions = queryOptions({
  queryKey: queryKeys.visibleTerms,
  queryFn: ({ signal }) => listVisibleTermsFn({ signal }),
});
export const certifiedUnitsQueryOptions = queryOptions({
  queryKey: queryKeys.units,
  queryFn: ({ signal }) => listCertifiedUnitsFn({ signal }),
});

export const officialViewsQueryOptions = queryOptions({
  queryKey: queryKeys.officialViews,
  queryFn: ({ signal }) => listOfficialViewsFn({ signal }),
});

export const workspaceQueryOptions = queryOptions({
  queryKey: queryKeys.workspace,
  queryFn: ({ signal }) => listSourcesFn({ signal }),
});

export const orgDirectoryQueryOptions = queryOptions({
  queryKey: queryKeys.orgDirectory,
  queryFn: ({ signal }) => getOrgDirectoryFn({ signal }),
  staleTime: 5 * 60_000,
});

export const artifactsQueryOptions = queryOptions({
  queryKey: queryKeys.artifacts.list,
  queryFn: ({ signal }) => listArtifactsFn({ signal }),
});

export const agentSessionsQueryOptions = queryOptions({
  queryKey: queryKeys.agentSessions.list,
  queryFn: ({ signal }) => listAgentSessionsFn({ signal }),
});

export function agentSessionQueryOptions(id: string) {
  return queryOptions({
    queryKey: queryKeys.agentSessions.detail(id),
    queryFn: ({ signal }) => getAgentSessionFn({ data: { id }, signal }),
    staleTime: 0,
    gcTime: 0,
  });
}

/** A card a conversation names, opened under the reader's own permissions. */
export function shownCardQueryOptions(runId: string) {
  return queryOptions({
    queryKey: queryKeys.shownCards.detail(runId),
    queryFn: ({ signal }) => getShownCardFn({ data: { run_id: runId }, signal }),
  });
}

export function useSaveArtifactMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: SaveArtifactInput) => saveArtifactFn({ data: input }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.artifacts.all });
      // Saving another owner's shared view may copy private dependencies into My Metrics.
      void queryClient.invalidateQueries({ queryKey: queryKeys.personalMetrics });
    },
  });
}

export function useArchiveArtifactMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => archiveArtifactFn({ data: { id } }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.artifacts.all });
      // Boards holding the card show it as unavailable; their other tiles keep their results.
      void queryClient.invalidateQueries({ queryKey: queryKeys.boards.lists });
      void queryClient.invalidateQueries({ queryKey: queryKeys.boards.details });
    },
  });
}

export function useDeleteAgentSessionMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => deleteAgentSessionFn({ data: { id } }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.agentSessions.all });
    },
  });
}

type ExecuteProposalInput = Parameters<typeof executeAgentProposalFn>[0]["data"];

/**
 * Confirms a write the agent proposed. Settles only once the conversation is fresh, which is where
 * its outcome is read from: a write that failed comes back pending, with the reason.
 */
export function useExecuteProposalMutation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (data: ExecuteProposalInput) => executeAgentProposalFn({ data }),
    onSuccess: ({ status }) => {
      if (status !== "executed") return;
      for (const queryKey of [
        queryKeys.personalMetrics,
        queryKeys.units,
        queryKeys.artifacts.all,
        queryKeys.boards.all,
      ])
        void client.invalidateQueries({ queryKey });
    },
    onSettled: () => client.invalidateQueries({ queryKey: queryKeys.agentSessions.all }),
  });
}

export function useDismissProposalMutation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => dismissAgentProposalFn({ data: { id } }),
    onSettled: () => client.invalidateQueries({ queryKey: queryKeys.agentSessions.all }),
  });
}

// Card actions: each one runs under the caller's live grant and is audited by the kernel.

export function useRunQueryMutation() {
  return useMutation({ mutationFn: (data: RunQueryInput) => runQueryFn({ data }) });
}
export const personalMetricsQueryOptions = queryOptions({
  queryKey: queryKeys.personalMetrics,
  queryFn: ({ signal }) => listPersonalMetricsFn({ signal }),
});
export function inspectMetricQueryOptions(unit_id: string, version?: string) {
  return queryOptions({
    queryKey: queryKeys.metric(unit_id, version),
    queryFn: ({ signal }) => inspectMetricFn({ data: { unit_id, version }, signal }),
  });
}
export function certificationRecordQueryOptions(unit_id: string, version: string) {
  return queryOptions({
    queryKey: queryKeys.certification(unit_id, version),
    queryFn: ({ signal }) => getCertificationRecordFn({ data: { unit_id, version }, signal }),
  });
}
export type DefineMetricInput = Parameters<typeof defineMetricFn>[0]["data"];

export function useDefineMetricMutation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (data: DefineMetricInput) => defineMetricFn({ data }),
    onSuccess: () => client.invalidateQueries({ queryKey: queryKeys.personalMetrics }),
  });
}

export type CertifyInput = Parameters<typeof certifyMetricFn>[0]["data"];
type CertifyPlanInput = Parameters<typeof planCertificationFn>[0]["data"];
/**
 * What certifying `input` would put on record now; computed afresh whenever it is asked for, and
 * not at all while there is nothing to ask for yet.
 */
export function certificationPlanQueryOptions(input: CertifyPlanInput | undefined) {
  return queryOptions({
    queryKey: queryKeys.certificationPlan(input),
    queryFn: input ? ({ signal }) => planCertificationFn({ data: input, signal }) : skipToken,
    staleTime: 0,
    gcTime: 0,
  });
}
export function useCertifyMetricMutation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (data: CertifyInput) => certifyMetricFn({ data }),
    onSuccess: async (result) => {
      if (!result.ok) return;
      await Promise.all(
        [
          queryKeys.units,
          queryKeys.personalMetrics,
          queryKeys.artifacts.all,
          queryKeys.workspace,
          queryKeys.governance,
        ].map((queryKey) => client.invalidateQueries({ queryKey })),
      );
    },
  });
}
export type CardLaunch =
  | { kind: "run"; run_id: string }
  | { kind: "query"; input: RunQueryInput }
  | { kind: "artifact"; input: ArtifactRunInput };

/** Opens one card however it is addressed: an earlier run, a fresh query or a saved view. */
export function useOpenCardMutation() {
  return useMutation({
    mutationFn: async ({
      launch,
      signal,
    }: {
      launch: CardLaunch;
      signal: AbortSignal;
    }): Promise<{ payload: CrystalBoxPayload; pins: ResolvedPins | null }> => {
      if (launch.kind === "run")
        return {
          payload: await getCardFn({ data: { run_id: launch.run_id }, signal }),
          pins: null,
        };
      if (launch.kind === "query")
        return { payload: await runQueryFn({ data: launch.input, signal }), pins: null };
      const result = await runArtifactFn({ data: launch.input, signal });
      return { payload: result.payload, pins: result.resolved_pins };
    },
  });
}

export function useRerunCardMutation() {
  return useMutation({
    mutationFn: ({ input, signal }: { input: RerunCardInput; signal?: AbortSignal }) =>
      rerunCardFn({ data: input, signal }),
  });
}

export function fetchMetricRecipe(
  run_id: string,
  measure: string,
  signal: AbortSignal,
): Promise<MetricDefinitionDoc> {
  return metricRecipeFn({ data: { run_id, measure }, signal });
}

/** The certified baseline of a derived card, run under the caller's live grant. */
export function fetchBaseline(runId: string, signal?: AbortSignal): Promise<BaselineComparison> {
  return compareBaselineFn({ data: { run_id: runId }, signal });
}

/** The attribution of a card's total or of the change it shows, by the caller's own dimensions. */
export function fetchAttribution(
  input: { run_id: string; measure?: string; dimensions?: string[] },
  signal?: AbortSignal,
): Promise<AttributionPayload> {
  return explainCardFn({ data: input, signal });
}

/** Candidate values of one filter column, limited to what the card's viewer may see. */
export function fetchCardDimensionValues(
  input: { run_id: string; column: string },
  signal?: AbortSignal,
): Promise<DimensionValues> {
  return listCardDimensionValuesFn({ data: input, signal });
}

/**
 * Real-name records behind one cell; bypasses TanStack Query caches so PII never lingers in
 * shared client memory and never enters any agent context.
 */
export function fetchDrilldownRecords(
  input: InspectRecordsInput,
  signal?: AbortSignal,
): Promise<DrilldownPage> {
  return inspectRecordsFn({ data: input, signal });
}

export function useExportCsvMutation() {
  return useMutation({
    mutationFn: (runId: string) => exportCsvFn({ data: { run_id: runId } }),
  });
}

/** Rename, share or archive a personal asset, or change its pins; boards and lists show them all. */
function useAssetWrite<T>(run: (input: T) => Promise<unknown>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: run,
    onSuccess: () =>
      Promise.all(
        [
          queryKeys.personalMetrics,
          queryKeys.units,
          queryKeys.artifacts.all,
          queryKeys.boards.all,
        ].map((queryKey) => client.invalidateQueries({ queryKey })),
      ),
  });
}
export const useAssetMutation = () =>
  useAssetWrite(
    async (
      input:
        | { id: string; action: "archivePersonal" }
        | Parameters<typeof changeArtifactFn>[0]["data"],
    ) => {
      if ("patch" in input) await changeArtifactFn({ data: input });
      else await archivePersonalMetricFn({ data: { id: input.id } });
    },
  );
export const useUpgradeArtifactMutation = () =>
  useAssetWrite((data: Parameters<typeof upgradeArtifactFn>[0]["data"]) =>
    upgradeArtifactFn({ data }),
  );
export const artifactDriftOptions = (id: string) =>
  queryOptions({
    queryKey: queryKeys.artifacts.drift(id),
    gcTime: 0,
    queryFn: ({ signal }) => compareArtifactDriftFn({ data: { id }, signal }),
  });
