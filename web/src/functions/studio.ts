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
} from "@pa/kernel/protocol";
import { NotFoundError } from "@pa/server/errors";
import {
  queryInput,
  certifyInput,
  artifactRunInput,
  crystallizeInput,
  cardDimensionValuesInput,
  inspectRecordsInput,
  rerunCardInput,
  saveArtifactInput,
} from "@pa/server/kernel";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { access } from "./access";
import { byId, byRunId, validate, type Wire, wire } from "./inputs";

type KernelOutcome<T> = ({ ok: true } & T) | { ok: false; diagnostics: KernelError["diagnostics"] };

/** A kernel diagnostic outcome becomes the console's 422 error with its diagnostics. */
function settled<T>(outcome: KernelOutcome<T>): T {
  if (!outcome.ok) throw new KernelError(outcome.diagnostics);
  return outcome;
}

/** Whether the built-in agent is configured; without it Studio runs as a quick launcher. */
export const getStudioContextFn = createServerFn({ method: "GET" })
  .validator(validate(z.undefined()))
  .handler(async () => {
    const { runtime } = await access();
    return { agent_enabled: !!runtime.agent };
  });

export const listVisibleTermsFn = createServerFn({ method: "GET" })
  .validator(validate(z.undefined()))
  .handler(async () => (await access()).runtime.terms.listVisible());
export const listCertifiedUnitsFn = createServerFn({ method: "GET" })
  .validator(validate(z.undefined()))
  .handler(async (): Promise<Wire<CertifiedUnitView[]>> => {
    const { runtime, principal } = await access();
    return wire(await runtime.kernel.listCertifiedUnits(principal));
  });

export const listOfficialViewsFn = createServerFn({ method: "GET" })
  .validator(validate(z.undefined()))
  .handler(async (): Promise<Wire<OfficialViewSummary[]>> => {
    const { runtime, principal } = await access();
    return wire(await runtime.kernel.listOfficialViews(principal));
  });

/** Candidate values of one filter column, bound to a card and the organization scope it ran under. */
export const listCardDimensionValuesFn = createServerFn({ method: "POST" })
  .validator(validate(cardDimensionValuesInput))
  .handler(async ({ data }): Promise<Wire<Scalar[]>> => {
    const { runtime, principal, envelope } = await access();
    return wire(await runtime.kernel.listCardDimensionValues(principal, data, envelope));
  });

export const listSourcesFn = createServerFn({ method: "GET" })
  .validator(validate(z.undefined()))
  .handler(async () => {
    const { runtime, principal } = await access();
    return runtime.kernel.listSources(principal);
  });
export const listPersonalMetricsFn = createServerFn({ method: "GET" })
  .validator(validate(z.undefined()))
  .handler(async () => {
    const { runtime, principal } = await access();
    return wire(await runtime.kernel.listPersonalMetrics(principal));
  });
export const inspectMetricFn = createServerFn({ method: "GET" })
  .validator(
    validate(z.strictObject({ unit_id: EntityIdSchema, version: EntityIdSchema.optional() })),
  )
  .handler(async ({ data }) => {
    const { runtime, principal } = await access();
    return wire(await runtime.kernel.inspectMetric(principal, data.unit_id, data.version));
  });
export const certifyMetricFn = createServerFn({ method: "POST" })
  .validator(validate(certifyInput))
  .handler(async ({ data }) => {
    const { runtime, principal, envelope } = await access("admin");
    return wire(await runtime.kernel.certifyMetric(principal, data, envelope));
  });
export const getOrgDirectoryFn = createServerFn({ method: "GET" })
  .validator(validate(z.undefined()))
  .handler(async (): Promise<Wire<KernelOrgDirectoryView>> => {
    const { runtime, principal } = await access();
    return wire(await runtime.kernel.getOrgDirectory(principal));
  });

export const runQueryFn = createServerFn({ method: "POST" })
  .validator(
    validate(
      queryInput
        .extend({ org_override: OrgScopeSchema.optional() })
        .refine((v) => !(v.org_override && v.org_scope), "组织范围只能指定一次"),
    ),
  )
  .handler(async ({ data }): Promise<Wire<CrystalBoxPayload>> => {
    const { runtime, principal, envelope } = await access();
    const { org_override, ...query } = data;
    return wire(
      settled(
        await runtime.kernel.runAlgebraicQuery(
          principal,
          { ...query, org_scope: org_override ?? query.org_scope },
          undefined,
          envelope,
        ),
      ).payload,
    );
  });
export const getCardFn = createServerFn({ method: "GET" })
  .validator(validate(byRunId))
  .handler(async ({ data }): Promise<Wire<CrystalBoxPayload>> => {
    const { runtime, principal } = await access();
    return wire(await runtime.kernel.getCrystalPayload(principal, data.run_id));
  });

export type RerunCardRequest = z.input<typeof rerunCardInput> & { org_override?: OrgScope };

export const rerunCardFn = createServerFn({ method: "POST" })
  .validator(validate(rerunCardInput))
  .handler(async ({ data }): Promise<Wire<CrystalBoxPayload>> => {
    const { runtime, principal, envelope } = await access();
    return wire(
      settled(await runtime.kernel.rerunCard(principal, data, undefined, envelope)).payload,
    );
  });
export const compareBaselineFn = createServerFn({ method: "POST" })
  .validator(validate(byRunId))
  .handler(async ({ data }): Promise<Wire<BaselineComparison>> => {
    const { runtime, principal, envelope } = await access();
    return wire(await runtime.kernel.compareBaseline(principal, data, envelope));
  });

/** Real-name records behind one cell: served to the authorized console only, never to an agent. */
export const inspectRecordsFn = createServerFn({ method: "POST" })
  .validator(validate(inspectRecordsInput))
  .handler(async ({ data }): Promise<Wire<DrilldownPage>> => {
    const { runtime, principal, envelope } = await access();
    return wire(await runtime.kernel.inspectRecords(principal, data, envelope));
  });

export const exportCsvFn = createServerFn({ method: "POST" })
  .validator(validate(byRunId))
  .handler(async ({ data }): Promise<Wire<CsvExportResult>> => {
    const { runtime, principal, envelope } = await access();
    return wire(await runtime.kernel.exportCsv(principal, data, envelope));
  });

export const saveArtifactFn = createServerFn({ method: "POST" })
  .validator(validate(saveArtifactInput))
  .handler(async ({ data }): Promise<Wire<ArtifactView>> => {
    const { runtime, principal, envelope } = await access();
    return wire(await runtime.kernel.saveArtifact(principal, data, envelope));
  });

export const listArtifactsFn = createServerFn({ method: "GET" })
  .validator(validate(z.undefined()))
  .handler(async (): Promise<Wire<ArtifactView[]>> => {
    const { runtime, principal } = await access();
    return wire(await runtime.kernel.listArtifacts(principal));
  });

export const archiveArtifactFn = createServerFn({ method: "POST" })
  .validator(validate(byId))
  .handler(async ({ data }): Promise<Wire<ArtifactView>> => {
    const { runtime, principal, envelope } = await access();
    return wire(await runtime.kernel.archiveArtifact(principal, data.id, envelope));
  });

export type RunArtifactRequest = z.input<typeof artifactRunInput> & { org_override?: OrgScope };

export const runArtifactFn = createServerFn({ method: "POST" })
  .validator(validate(artifactRunInput.extend({ org_override: OrgScopeSchema.optional() })))
  .handler(
    async ({
      data,
    }): Promise<Wire<{ payload: CrystalBoxPayload; resolved_pins: ResolvedPins }>> => {
      const { runtime, principal, envelope } = await access();
      const { org_override, ...artifactInput } = data;
      const { payload, resolved_pins } = settled(
        await runtime.kernel.runArtifactCard(principal, artifactInput, { org_override }, envelope),
      );
      return wire({ payload, resolved_pins });
    },
  );

/** Promotes a run to an official certified unit; the kernel gates it on live assertions. */
export const crystallizeFn = createServerFn({ method: "POST" })
  .validator(validate(crystallizeInput))
  .handler(async ({ data }) => {
    const { runtime, principal, envelope } = await access("admin");
    return wire(await runtime.kernel.crystallize(principal, data, envelope));
  });

export const listAgentSessionsFn = createServerFn({ method: "GET" })
  .validator(validate(z.undefined()))
  .handler(async (): Promise<Wire<AgentSessionRecord[]>> => {
    const { runtime, principal } = await access();
    return wire((await runtime.agent?.listSessions(principal)) ?? []);
  });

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

export const archivePersonalMetricFn = createServerFn({ method: "POST" })
  .validator(validate(byId))
  .handler(async ({ data }) => {
    const { runtime, principal, envelope } = await access();
    return runtime.kernel.archivePersonalMetric(principal, data.id, envelope);
  });
export const changeArtifactFn = createServerFn({ method: "POST" })
  .validator(
    validate(
      byId.extend({
        patch: z.union([
          z.strictObject({ restore: z.literal(true) }),
          z.strictObject({
            title: z.string().trim().min(1).max(200),
            visibility: z.enum(["shared", "private"]),
          }),
        ]),
      }),
    ),
  )
  .handler(async ({ data }) => {
    const { runtime, principal, envelope } = await access();
    return wire(
      await runtime.kernel.views.changeArtifact(principal, data.id, data.patch, envelope),
    );
  });
export const compareArtifactDriftFn = createServerFn({ method: "POST" })
  .validator(validate(byId))
  .handler(async ({ data }) => {
    const { runtime, principal, envelope } = await access();
    return wire(
      settled(
        await runtime.kernel.runAlgebraicQuery(
          principal,
          { from: data.id, compare_to: "latest" },
          undefined,
          envelope,
        ),
      ).payload.comparison,
    );
  });
export const upgradeArtifactFn = createServerFn({ method: "POST" })
  .validator(validate(byId))
  .handler(async ({ data }) => {
    const { runtime, principal, envelope } = await access();
    return runtime.kernel.views.upgradeArtifact(
      principal,
      data.id,
      (id) =>
        runtime.kernel.runArtifactCard(
          principal,
          { artifact_id: id, pin_mode: "latest" },
          {},
          envelope,
        ),
      envelope,
    );
  });
