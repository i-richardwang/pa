import type { DrilldownPage } from "@pa/kernel/protocol";
import { queryOptions, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  archiveArtifactFn,
  archivePersonalMetricFn,
  changeArtifactFn,
  compareArtifactDriftFn,
  upgradeArtifactFn,
  compareBaselineFn,
  crystallizeFn,
  deleteAgentSessionFn,
  exportCsvFn,
  getAgentSessionFn,
  getCardFn,
  getOrgDirectoryFn,
  getStudioContextFn,
  listSourcesFn,
  listVisibleTermsFn,
  inspectRecordsFn,
  listAgentSessionsFn,
  listArtifactsFn,
  listCertifiedUnitsFn,
  listDimensionValuesFn,
  listOfficialViewsFn,
  rerunCardFn,
  runArtifactFn,
  runQueryFn,
  inspectMetricFn,
  certifyMetricFn,
  listPersonalMetricsFn,
  saveArtifactFn,
} from "#/functions";
import { queryKeys } from "./keys_factory";

export type SaveArtifactInput = Parameters<typeof saveArtifactFn>[0]["data"];
export type CrystallizeInput = Parameters<typeof crystallizeFn>[0]["data"];
export type RunQueryInput = Parameters<typeof runQueryFn>[0]["data"];
export type RerunCardInput = Parameters<typeof rerunCardFn>[0]["data"];
export type InspectRecordsInput = Parameters<typeof inspectRecordsFn>[0]["data"];
export type ArtifactRunInput = Parameters<typeof runArtifactFn>[0]["data"];
export type DimensionValuesInput = Parameters<typeof listDimensionValuesFn>[0]["data"];

export const studioContextQueryOptions = queryOptions({
  queryKey: queryKeys.studio,
  queryFn: ({ signal }) => getStudioContextFn({ signal }),
  staleTime: 5 * 60_000,
});

export const visibleTermsQueryOptions = queryOptions({
  queryKey: ["terms", "visible"],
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

export function dimensionValuesQueryOptions(input: DimensionValuesInput) {
  const orgKey = input.org_override ? JSON.stringify(input.org_override) : "";
  return queryOptions({
    queryKey: queryKeys.dimensionValues(input.source_ids, input.column, orgKey),
    queryFn: ({ signal }) => listDimensionValuesFn({ data: input, signal }),
    staleTime: 5 * 60_000,
  });
}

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

export function cardQueryOptions(runId: string) {
  return queryOptions({
    queryKey: queryKeys.card(runId),
    queryFn: ({ signal }) => getCardFn({ data: { run_id: runId }, signal }),
    staleTime: 0,
    gcTime: 0,
  });
}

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

export function useSaveArtifactMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: SaveArtifactInput) => saveArtifactFn({ data: input }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.artifacts.all });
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

export function useCrystallizeMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CrystallizeInput) => crystallizeFn({ data: input }),
    onSuccess: (result) => {
      if (!result.ok) return;
      void queryClient.invalidateQueries({ queryKey: queryKeys.units });
      void queryClient.invalidateQueries({ queryKey: queryKeys.workspace });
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
export function useCertifyMetricMutation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (data: Parameters<typeof certifyMetricFn>[0]["data"]) => certifyMetricFn({ data }),
    onSuccess: () =>
      Promise.all(
        [queryKeys.units, queryKeys.personalMetrics, queryKeys.artifacts.all].map((queryKey) =>
          client.invalidateQueries({ queryKey }),
        ),
      ),
  });
}
export function useRunArtifactMutation() {
  return useMutation({ mutationFn: (input: ArtifactRunInput) => runArtifactFn({ data: input }) });
}

export function useRerunCardMutation() {
  return useMutation({ mutationFn: (input: RerunCardInput) => rerunCardFn({ data: input }) });
}

export function useCompareBaselineMutation() {
  return useMutation({
    mutationFn: (runId: string) => compareBaselineFn({ data: { run_id: runId } }),
  });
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

export function useAssetMutation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (
      input:
        | { id: string; action: "upgrade" | "archivePersonal" }
        | Parameters<typeof changeArtifactFn>[0]["data"],
    ) => {
      if ("patch" in input) await changeArtifactFn({ data: input });
      else if (input.action === "archivePersonal")
        await archivePersonalMetricFn({ data: { id: input.id } });
      else await upgradeArtifactFn({ data: { id: input.id } });
    },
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
export const artifactDriftOptions = (id: string) =>
  queryOptions({
    queryKey: [...queryKeys.artifacts.all, "drift", id],
    gcTime: 0,
    queryFn: ({ signal }) => compareArtifactDriftFn({ data: { id }, signal }),
  });
