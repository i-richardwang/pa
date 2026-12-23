import {
  type AttributionPayload,
  type BaselineComparison,
  type CardPayload,
  type CrystalBoxPayload,
  type CsvExportResult,
  type DimensionValues,
  EntityIdSchema,
  type KernelOrgDirectoryView,
  ViewSpecSchema,
} from "@pa/kernel/protocol";
import {
  type AgentProposal,
  type AgentSessionRecord,
  type AgentSessionView,
  type ArtifactView,
  type BoardView,
  type CertifiedUnitView,
  crystallizeBriefInput,
  type DrilldownPage,
  type OfficialViewSummary,
  type ResolvedPins,
} from "@pa/server/console-protocol";
import { NotFoundError } from "@pa/server/errors";
import {
  queryInput,
  certifyInput,
  artifactRunInput,
  crystallizeInput,
  cardDimensionValuesInput,
  explainInput,
  inspectRecordsInput,
  KernelError,
  rerunCardInput,
  saveArtifactInput,
  upgradeTarget,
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
    return wire(await runtime.kernel.metrics.listCertifiedUnits(principal));
  });

export const listOfficialViewsFn = createServerFn({ method: "GET" })
  .validator(validate(z.undefined()))
  .handler(async (): Promise<Wire<OfficialViewSummary[]>> => {
    const { runtime, principal } = await access();
    return wire(await runtime.kernel.catalog.listOfficialViews(principal));
  });

/** Candidate values of one filter column, bound to a card and the organization scope it ran under. */
export const listCardDimensionValuesFn = createServerFn({ method: "POST" })
  .validator(validate(cardDimensionValuesInput))
  .handler(async ({ data }): Promise<Wire<DimensionValues>> => {
    const { runtime, principal, envelope } = await access();
    return wire(await runtime.kernel.queries.listCardDimensionValues(principal, data, envelope));
  });

export const listSourcesFn = createServerFn({ method: "GET" })
  .validator(validate(z.undefined()))
  .handler(async () => {
    const { runtime, principal } = await access();
    return runtime.kernel.catalog.listSources(principal);
  });
export const listPersonalMetricsFn = createServerFn({ method: "GET" })
  .validator(validate(z.undefined()))
  .handler(async () => {
    const { runtime, principal } = await access();
    return wire(await runtime.kernel.metrics.listPersonalMetrics(principal));
  });
export const inspectMetricFn = createServerFn({ method: "GET" })
  .validator(
    validate(z.strictObject({ unit_id: EntityIdSchema, version: EntityIdSchema.optional() })),
  )
  .handler(async ({ data }) => {
    const { runtime, principal } = await access();
    return wire(await runtime.kernel.metrics.inspectMetric(principal, data.unit_id, data.version));
  });
export const certifyMetricFn = createServerFn({ method: "POST" })
  .validator(validate(certifyInput))
  .handler(async ({ data }) => {
    const { runtime, principal, envelope } = await access("admin");
    return wire(await runtime.kernel.metrics.certifyMetric(principal, data, envelope));
  });
export const getOrgDirectoryFn = createServerFn({ method: "GET" })
  .validator(validate(z.undefined()))
  .handler(async (): Promise<Wire<KernelOrgDirectoryView>> => {
    const { runtime, principal } = await access();
    return wire(await runtime.kernel.publications.getOrgDirectory(principal));
  });

export const runQueryFn = createServerFn({ method: "POST" })
  .validator(validate(queryInput))
  .handler(async ({ data }): Promise<Wire<CrystalBoxPayload>> => {
    const { runtime, principal, envelope } = await access();
    return wire(
      settled(await runtime.kernel.queries.runAlgebraicQuery(principal, data, undefined, envelope))
        .payload,
    );
  });
export const getCardFn = createServerFn({ method: "GET" })
  .validator(validate(byRunId))
  .handler(async ({ data }): Promise<Wire<CrystalBoxPayload>> => {
    const { runtime, principal } = await access();
    return wire(await runtime.kernel.cards.getCrystalPayload(principal, data.run_id));
  });
/** A card a conversation shows, attributions included, and whether newer data has come out since. */
export const getShownCardFn = createServerFn({ method: "GET" })
  .validator(validate(byRunId))
  .handler(async ({ data }): Promise<Wire<{ payload: CardPayload; stale: boolean }>> => {
    const { runtime, principal } = await access();
    const { resolveCard } = await runtime.kernel.cards.agentContext(principal);
    return wire(await resolveCard(data.run_id));
  });

export const rerunCardFn = createServerFn({ method: "POST" })
  .validator(validate(rerunCardInput))
  .handler(async ({ data }): Promise<Wire<CrystalBoxPayload>> => {
    const { runtime, principal, envelope } = await access();
    return wire(
      settled(await runtime.kernel.queries.rerunCard(principal, data, undefined, envelope)).payload,
    );
  });
export const compareBaselineFn = createServerFn({ method: "POST" })
  .validator(validate(byRunId))
  .handler(async ({ data }): Promise<Wire<BaselineComparison>> => {
    const { runtime, principal, envelope } = await access();
    return wire(await runtime.kernel.queries.compareBaseline(principal, data, envelope));
  });
export const explainCardFn = createServerFn({ method: "POST" })
  .validator(validate(explainInput.pick({ run_id: true, measure: true })))
  .handler(async ({ data }): Promise<Wire<AttributionPayload>> => {
    const { runtime, principal, envelope } = await access();
    return wire(await runtime.kernel.attributions.explain(principal, data, envelope));
  });

/** Real-name records behind one cell: served to the authorized console only, never to an agent. */
export const inspectRecordsFn = createServerFn({ method: "POST" })
  .validator(validate(inspectRecordsInput))
  .handler(async ({ data }): Promise<Wire<DrilldownPage>> => {
    const { runtime, principal, envelope } = await access();
    return wire(await runtime.kernel.drilldown.inspectRecords(principal, data, envelope));
  });

export const exportCsvFn = createServerFn({ method: "POST" })
  .validator(validate(byRunId))
  .handler(async ({ data }): Promise<Wire<CsvExportResult>> => {
    const { runtime, principal, envelope } = await access();
    return wire(await runtime.kernel.queries.exportCsv(principal, data, envelope));
  });

export const saveArtifactFn = createServerFn({ method: "POST" })
  .validator(validate(saveArtifactInput))
  .handler(async ({ data }): Promise<Wire<ArtifactView>> => {
    const { runtime, principal, envelope } = await access();
    return wire(await runtime.kernel.views.saveArtifact(principal, data, envelope));
  });

export const listArtifactsFn = createServerFn({ method: "GET" })
  .validator(validate(z.undefined()))
  .handler(async (): Promise<Wire<ArtifactView[]>> => {
    const { runtime, principal } = await access();
    return wire(await runtime.kernel.views.listArtifacts(principal));
  });

export const archiveArtifactFn = createServerFn({ method: "POST" })
  .validator(validate(byId))
  .handler(async ({ data }): Promise<Wire<ArtifactView>> => {
    const { runtime, principal, envelope } = await access();
    return wire(await runtime.kernel.views.archiveArtifact(principal, data.id, envelope));
  });

export const runArtifactFn = createServerFn({ method: "POST" })
  .validator(validate(artifactRunInput.extend({ org_scope: ViewSpecSchema.shape.org_scope })))
  .handler(
    async ({
      data,
    }): Promise<Wire<{ payload: CrystalBoxPayload; resolved_pins: ResolvedPins }>> => {
      const { runtime, principal, envelope } = await access();
      const { org_scope, ...artifactInput } = data;
      const { payload, resolved_pins } = settled(
        await runtime.kernel.queries.runArtifactCard(
          principal,
          artifactInput,
          { org_scope },
          envelope,
        ),
      );
      return wire({ payload, resolved_pins });
    },
  );

/** Promotes a run to an official certified unit; the kernel gates it on live assertions. */
export const crystallizeFn = createServerFn({ method: "POST" })
  .validator(validate(crystallizeInput))
  .handler(async ({ data }) => {
    const { runtime, principal, envelope } = await access("admin");
    return wire(await runtime.kernel.metrics.crystallize(principal, data, envelope));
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
    if (!(await runtime.agent?.deleteSession(principal, data.id)))
      throw new NotFoundError("会话不存在或已删除");
    return { ok: true };
  });

/** Keeps parts of a conversation as a board, which the server reads from the conversation itself. */
export const crystallizeBriefFn = createServerFn({ method: "POST" })
  .validator(validate(crystallizeBriefInput))
  .handler(async ({ data }): Promise<Wire<BoardView>> => {
    const { runtime, principal, envelope } = await access();
    if (!runtime.agent) throw new NotFoundError("会话不存在或已删除");
    return wire(await runtime.agent.crystallizeBrief(principal, data, envelope));
  });

/** Carries out a write the agent proposed, with the user's revisions, as the user. */
export const executeAgentProposalFn = createServerFn({ method: "POST" })
  .validator(validate(byId.extend({ overrides: z.record(z.string(), z.unknown()).optional() })))
  .handler(async ({ data }): Promise<Wire<AgentProposal>> => {
    const { runtime, principal, envelope } = await access();
    if (!runtime.agent) throw new NotFoundError("提案不存在或已删除");
    return wire(await runtime.agent.executeProposal(principal, data.id, data.overrides, envelope));
  });

export const dismissAgentProposalFn = createServerFn({ method: "POST" })
  .validator(validate(byId))
  .handler(async ({ data }): Promise<Wire<AgentProposal>> => {
    const { runtime, principal } = await access();
    if (!runtime.agent) throw new NotFoundError("提案不存在或已删除");
    return wire(await runtime.agent.dismissProposal(principal, data.id));
  });

export const archivePersonalMetricFn = createServerFn({ method: "POST" })
  .validator(validate(byId))
  .handler(async ({ data }) => {
    const { runtime, principal, envelope } = await access();
    return runtime.kernel.metrics.archivePersonalMetric(principal, data.id, envelope);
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
    const { comparison, diff, drift } = await runtime.kernel.queries.compareArtifactDrift(
      principal,
      data.id,
      envelope,
    );
    return wire({ comparison, drift, ...(diff && { diff }) });
  });
export const upgradeArtifactFn = createServerFn({ method: "POST" })
  .validator(validate(byId.extend({ target: upgradeTarget })))
  .handler(async ({ data }) => {
    const { runtime, principal, envelope } = await access();
    return runtime.kernel.queries.upgradeArtifact(principal, data.id, data.target, envelope);
  });
