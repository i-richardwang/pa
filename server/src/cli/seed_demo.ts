import { EntityIdSchema } from "@pa/kernel/protocol";
import { z } from "zod";
import { localAdmin, resolvePrincipalFromUser } from "../core/auth.ts";
import { readDocument } from "../kernel/package_documents.ts";
import type { Principal } from "../platform/principal.ts";
import { resolveInside } from "../platform/resolve_inside.ts";
import { type ArtifactView, pinsForIntent } from "../protocol/artifacts.ts";
import type { BoardView } from "../protocol/boards.ts";
import { TermInputSchema } from "../protocol/terms.ts";
import { openRuntime, type Runtime } from "../runtime.ts";

const seedItem = z
  .strictObject({
    title: EntityIdSchema,
    unit_id: EntityIdSchema.optional(),
    view_id: EntityIdSchema.optional(),
    trailing_months: z.int().min(1).max(60).optional(),
  })
  .refine((v) => !!v.unit_id !== !!v.view_id);
const seedBoardSpec = z.strictObject({
  title: EntityIdSchema,
  description: z.string(),
  narrative: z.string(),
  artifacts: z.array(seedItem),
});
const seedSpec = z.strictObject({
  dashboard: seedBoardSpec,
  report: seedBoardSpec,
  terms: z.array(TermInputSchema),
});
async function demoOwner({ db, auth, kernel }: Runtime, email?: string): Promise<Principal> {
  if (!auth) return localAdmin;
  if (!email) throw new Error("Usage: seed_demo <admin-email>");
  const account = await (await auth.$context).internalAdapter.findUserByEmail(email.toLowerCase());
  const owner = resolvePrincipalFromUser(db, account?.user, kernel.catalog.governance());
  if (owner.role !== "admin") throw new Error("Demo owner must be an admin");
  return owner;
}

async function seedArtifact(
  { kernel }: Runtime,
  owner: Principal,
  existing: readonly ArtifactView[],
  seed: z.output<typeof seedItem>,
  preset: "dashboard" | "report",
): Promise<ArtifactView> {
  const found = existing.find((a) => a.owner === "self" && a.title === seed.title);
  if (found) return found;
  const run = await kernel.queries.runAlgebraicQuery(
    owner,
    {
      ...("unit_id" in seed ? { metrics: [seed.unit_id] } : { from: seed.view_id }),
      clock: "latest",
    },
    "unit_id" in seed ? { title: seed.title } : undefined,
  );
  if (!run.ok)
    throw new Error(`${seed.title}: ${run.diagnostics.map((d) => d.message).join("；")}`);
  return kernel.views.saveArtifact(owner, {
    run_id: run.payload.run_id,
    title: seed.title,
    visibility: "shared",
    ...pinsForIntent(
      preset === "report" ? "snapshot" : "live",
      run.payload.trust_badge,
      seed.trailing_months
        ? { kind: "trailing", unit: "month", count: seed.trailing_months }
        : undefined,
    ),
  });
}

async function seedBoard(
  runtime: Runtime,
  owner: Principal,
  existing: readonly ArtifactView[],
  spec: z.output<typeof seedBoardSpec>,
  preset: "dashboard" | "report",
): Promise<BoardView> {
  const { boards } = runtime;
  const known = (await boards.list(owner, { scope: "mine" })).find((b) => b.title === spec.title);
  if (known) return boards.get(owner, known.id);
  const artifacts: ArtifactView[] = [];
  for (const seed of spec.artifacts)
    artifacts.push(await seedArtifact(runtime, owner, existing, seed, preset));
  const board = await boards.create(owner, {
    title: spec.title,
    description: spec.description,
    preset,
    visibility: "shared",
    tiles: [
      { kind: "markdown", markdown_text: spec.narrative, layout: { x: 0, y: 0, w: 12, h: 3 } },
      ...artifacts.map((a, i) => ({
        kind: "artifact" as const,
        artifact_id: a.id,
        layout: { x: (i % 2) * 6, y: 3 + Math.floor(i / 2) * 8, w: 6, h: 8 },
      })),
    ],
  });
  return preset === "report" ? boards.freezeAsReport(owner, board.id) : board;
}

/** Seeds shared demo artifacts, a live dashboard, a frozen report and glossary terms. */
export async function seedDemo(runtime: Runtime, email?: string) {
  const spec = seedSpec.parse(
    await readDocument(await resolveInside(runtime.config.packageDir, "seed.json")),
  );
  const owner = await demoOwner(runtime, email);
  const existing = await runtime.kernel.views.listArtifacts(owner);
  const dashboard = await seedBoard(runtime, owner, existing, spec.dashboard, "dashboard");
  const report = await seedBoard(runtime, owner, existing, spec.report, "report");
  const terms = runtime.terms.listAdmin(owner);
  for (const term of spec.terms)
    if (!terms.some((t) => t.name === term.name)) runtime.terms.create(owner, term);
  return { dashboard, report };
}

if (import.meta.main) {
  const runtime = await openRuntime();
  try {
    const { dashboard, report } = await seedDemo(runtime, process.argv[2]);
    console.log(dashboard.id);
    console.log(report.id);
  } finally {
    await runtime.close();
  }
}
