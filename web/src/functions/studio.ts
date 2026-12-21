import { KernelError } from "@pa/kernel";
import {
  type AgentSessionRecord,
  type AgentSessionView,
  type ArtifactView,
  type BaselineComparison,
  type CertifiedUnitView,
  type CrystalBoxPayload,
  type CsvExportResult,
  type DrilldownPage,
  EntityIdSchema,
  type KernelOrgDirectoryView,
  type OfficialViewSummary,
  type OrgScope,
  OrgScopeSchema,
  type ResolvedPins,
  type Scalar,
  type ViewFilter,
  type ViewMetricRef,
  ViewMetricRefSchema,
  ViewFilterSchema,
} from "@pa/kernel/protocol";
import { NotFoundError } from "@pa/server/errors";
import type {
  artifactRunInput,
  crystallizeInput,
  dimensionValuesInput,
  inspectRecordsInput,
  rerunCardInput,
  saveArtifactInput,
} from "@pa/server/kernel";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { access } from "./access";
import { byId, byRunId, kernelInput, validate, type Wire, wire } from "./inputs";

type KernelOutcome<T> = ({ ok: true } & T) | { ok: false; diagnostics: KernelError["diagnostics"] };

/** A kernel diagnostic outcome becomes the console's 422 error with its diagnostics. */
function settled<T>(outcome: KernelOutcome<T>): T {
  if (!outcome.ok) throw new KernelError(outcome.diagnostics);
  return outcome;
}

/** Whether the built-in agent is configured; without it Studio runs as a quick launcher. */
export const getStudioContextFn = createServerFn({ method: "GET" }).handler(async () => {
  const { runtime } = await access();
  return { agent_enabled: !!runtime.agent };
});

export const listCertifiedUnitsFn = createServerFn({ method: "GET" }).handler(
  async (): Promise<Wire<CertifiedUnitView[]>> => {
    const { runtime, principal } = await access();
    return wire(await runtime.kernel.listCertifiedUnits(principal));
  },
);

export const listOfficialViewsFn = createServerFn({ method: "GET" }).handler(
  async (): Promise<Wire<OfficialViewSummary[]>> => {
    const { runtime, principal } = await access();
    return wire(await runtime.kernel.listOfficialViews(principal));
  },
);

export const listDimensionValuesFn = createServerFn({ method: "POST" })
  .validator(kernelInput<z.input<typeof dimensionValuesInput>>())
  .handler(async ({ data }): Promise<Wire<Scalar[]>> => {
    const { runtime, principal } = await access();
    return wire(await runtime.kernel.listDimensionValues(principal, data));
  });

export const getWorkspaceFn = createServerFn({ method: "GET" }).handler(async () => {
  const { runtime, principal } = await access();
  const { sources, publication_version } = await runtime.kernel.discoverWorkspace(principal, {
    include_instructions: false,
  });
  return { sources, publication_version };
});

export const getOrgDirectoryFn = createServerFn({ method: "GET" }).handler(
  async (): Promise<Wire<KernelOrgDirectoryView>> => {
    const { runtime, principal } = await access();
    return wire(await runtime.kernel.getOrgDirectory(principal));
  },
);

/** Runs a certified unit at the latest clock unless one is given, and renders its card. */
export const runUnitFn = createServerFn({ method: "POST" })
  .validator(
    validate(
      z.strictObject({
        unit_id: EntityIdSchema,
        clock: z.unknown().optional(),
        params: z.record(z.string(), z.unknown()).optional(),
        org_override: OrgScopeSchema.optional(),
      }),
    ),
  )
  .handler(async ({ data }): Promise<Wire<CrystalBoxPayload>> => {
    const { runtime, principal } = await access();
    const result = settled(
      await runtime.kernel.runAlgebraicQuery(
        principal,
        {
          metrics: [data.unit_id],
          clock: data.clock ?? "latest",
          org_scope: data.org_override,
        },
        { params: data.params, certifiedOnly: true },
      ),
    );
    return wire(result.payload);
  });

export type RunViewRequest = {
  view_id?: string;
  metrics?: ViewMetricRef[];
  title?: string;
  group_by?: string[];
  filters?: ViewFilter[];
  clock?: unknown;
  params?: Record<string, unknown>;
  org_override?: OrgScope;
};

/** Runs an official/saved view or composes 1..N certified metrics into a certified View card. */
export const runViewFn = createServerFn({ method: "POST" })
  .validator(
    validate(
      z
        .strictObject({
          view_id: z.string().min(1).max(200).optional(),
          metrics: z.array(ViewMetricRefSchema).min(1).max(20).optional(),
          title: z.string().min(1).max(200).optional(),
          group_by: z.array(EntityIdSchema).max(16).optional(),
          filters: z.array(ViewFilterSchema).max(32).optional(),
          clock: z.unknown().optional(),
          params: z.record(z.string(), z.unknown()).optional(),
          org_override: OrgScopeSchema.optional(),
        })
        .refine(
          ({ view_id, metrics }) => !!view_id !== !!metrics,
          "视图须指定 view_id 或 metrics，两者只填一个",
        ),
    ),
  )
  .handler(async ({ data }): Promise<Wire<CrystalBoxPayload>> => {
    const { runtime, principal } = await access();
    const { org_override, view_id, title, params, ...query } = data;
    const result = settled(
      await runtime.kernel.runAlgebraicQuery(
        principal,
        {
          ...query,
          from: view_id,
          org_scope: org_override,
        },
        { title, params },
      ),
    );
    return wire(result.payload);
  });

export const getCardFn = createServerFn({ method: "GET" })
  .validator(validate(byRunId))
  .handler(async ({ data }): Promise<Wire<CrystalBoxPayload>> => {
    const { runtime, principal } = await access();
    return wire(await runtime.kernel.getCrystalPayload(principal, data.run_id));
  });

export type RerunCardRequest = z.input<typeof rerunCardInput> & { org_override?: OrgScope };

export const rerunCardFn = createServerFn({ method: "POST" })
  .validator(kernelInput<RerunCardRequest>())
  .handler(async ({ data }): Promise<Wire<CrystalBoxPayload>> => {
    const { runtime, principal } = await access();
    const { org_override, ...rerunInput } = data;
    return wire(
      settled(
        await runtime.kernel.rerunCard(
          principal,
          rerunInput,
          org_override !== undefined ? { org_override } : undefined,
        ),
      ).payload,
    );
  });

export const compareBaselineFn = createServerFn({ method: "POST" })
  .validator(validate(byRunId))
  .handler(async ({ data }): Promise<Wire<BaselineComparison>> => {
    const { runtime, principal } = await access();
    return wire(await runtime.kernel.compareBaseline(principal, data));
  });

/** Real-name records behind one cell: served to the authorized console only, never to an agent. */
export const inspectRecordsFn = createServerFn({ method: "POST" })
  .validator(kernelInput<z.input<typeof inspectRecordsInput>>())
  .handler(async ({ data }): Promise<Wire<DrilldownPage>> => {
    const { runtime, principal } = await access();
    return wire(await runtime.kernel.inspectRecords(principal, data));
  });

export const exportCsvFn = createServerFn({ method: "POST" })
  .validator(validate(byRunId))
  .handler(async ({ data }): Promise<Wire<CsvExportResult>> => {
    const { runtime, principal } = await access();
    return wire(await runtime.kernel.exportCsv(principal, data));
  });

export const saveArtifactFn = createServerFn({ method: "POST" })
  .validator(kernelInput<z.input<typeof saveArtifactInput>>())
  .handler(async ({ data }): Promise<Wire<ArtifactView>> => {
    const { runtime, principal } = await access();
    return wire(await runtime.kernel.saveArtifact(principal, data));
  });

export const listArtifactsFn = createServerFn({ method: "GET" }).handler(
  async (): Promise<Wire<ArtifactView[]>> => {
    const { runtime, principal } = await access();
    return wire(await runtime.kernel.listArtifacts(principal));
  },
);

export const archiveArtifactFn = createServerFn({ method: "POST" })
  .validator(validate(byId))
  .handler(async ({ data }): Promise<Wire<ArtifactView>> => {
    const { runtime, principal } = await access();
    return wire(await runtime.kernel.archiveArtifact(principal, data.id));
  });

export type RunArtifactRequest = z.input<typeof artifactRunInput> & { org_override?: OrgScope };

export const runArtifactFn = createServerFn({ method: "POST" })
  .validator(kernelInput<RunArtifactRequest>())
  .handler(
    async ({
      data,
    }): Promise<Wire<{ payload: CrystalBoxPayload; resolved_pins: ResolvedPins }>> => {
      const { runtime, principal } = await access();
      const { org_override, ...artifactInput } = data;
      const { payload, resolved_pins } = settled(
        await runtime.kernel.runArtifactCard(
          principal,
          artifactInput,
          org_override ? { org_override } : undefined,
        ),
      );
      return wire({ payload, resolved_pins });
    },
  );

/** Promotes a run to an official certified unit; the kernel gates it on live assertions. */
export const crystallizeFn = createServerFn({ method: "POST" })
  .validator(kernelInput<z.input<typeof crystallizeInput>>())
  .handler(async ({ data }) => {
    const { runtime, principal } = await access("admin");
    return wire(await runtime.kernel.crystallize(principal, data));
  });

export const listAgentSessionsFn = createServerFn({ method: "GET" }).handler(
  async (): Promise<Wire<AgentSessionRecord[]>> => {
    const { runtime, principal } = await access();
    return wire((await runtime.agent?.listSessions(principal)) ?? []);
  },
);

export const getAgentSessionFn = createServerFn({ method: "GET" })
  .validator(validate(byId))
  .handler(async ({ data }): Promise<Wire<AgentSessionView>> => {
    const { runtime, principal } = await access();
    const session = await runtime.agent?.getSession(principal, data.id);
    if (!session) throw new NotFoundError("会话不存在或已删除");
    return wire(session);
  });

export const deleteAgentSessionFn = createServerFn({ method: "POST" })
  .validator(validate(byId))
  .handler(async ({ data }) => {
    const { runtime, principal } = await access();
    if (!runtime.agent?.deleteSession(principal, data.id))
      throw new NotFoundError("会话不存在或已删除");
    return { ok: true };
  });
