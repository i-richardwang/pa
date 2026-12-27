import type { BoardCreateTile } from "../kernel/boards.ts";
import { parseArgs } from "node:util";
import { localAdmin, resolvePrincipalFromUser } from "../core/auth.ts";
import { readDocument } from "../kernel/package_documents.ts";
import {
  type SeedBoardSpec,
  type SeedItem,
  type SeedSpec,
  validateSeedDocument,
} from "../kernel/seed_validation.ts";
import { ValidationError } from "../platform/errors.ts";
import type { Principal } from "../platform/principal.ts";
import { resolveInside } from "../platform/resolve_inside.ts";
import { type ArtifactView, pinsForIntent } from "../protocol/artifacts.ts";
import { type BoardView, GRID_COLUMNS, TILE_ROWS, nextTileLayout } from "../protocol/boards.ts";
import { openRuntime, type Runtime } from "../runtime.ts";
import { insertAccessPack, listAccessPacks } from "../storage/access_packs.ts";
import { transaction } from "../storage/sqlite.ts";

async function loadValidatedSeed(runtime: Runtime): Promise<SeedSpec> {
  const raw = await readDocument(await resolveInside(runtime.config.packageDir, "seed.json"));
  const result = validateSeedDocument(raw, {
    ...runtime.kernel.catalog.controlPlaneContext(),
    scope: "seed.json",
  });
  if (!result.spec || result.issues.length > 0) {
    throw new ValidationError(
      result.issues.map((i) => `${i.scope}：${i.message}`).join("；") || "seed.json 校验失败",
    );
  }
  return result.spec;
}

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
  seed: SeedItem,
  preset: "dashboard" | "report",
): Promise<ArtifactView> {
  const found = existing.find((a) => a.owner === "self" && a.title === seed.title);
  if (found) return found;
  const run = await kernel.queries.runAlgebraicQuery(
    owner,
    {
      ...("unit_id" in seed
        ? { metrics: [seed.unit_id], group_by: seed.group_by }
        : { from: seed.view_id }),
      clock: "latest",
    },
    "unit_id" in seed ? { title: seed.title } : undefined,
  );
  if (!run.ok)
    throw new Error(`${seed.title}: ${run.diagnostics.map((d) => d.message).join("；")}`);
  return kernel.views.saveArtifact(owner, {
    run_id: run.payload.run_id,
    title: seed.title,
    ...(seed.presentation && { presentation: seed.presentation }),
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
  spec: SeedBoardSpec,
  preset: "dashboard" | "report",
): Promise<BoardView> {
  const { boards } = runtime;
  const known = (await boards.list(owner, { scope: "mine" })).find((b) => b.title === spec.title);
  if (known) return boards.get(owner, known.id);
  const tiles: BoardCreateTile[] = [];
  function paragraph(markdown_text: string) {
    if (markdown_text.trim())
      tiles.push({
        kind: "markdown",
        markdown_text,
        layout: nextTileLayout(tiles, { w: GRID_COLUMNS, h: TILE_ROWS.compact }),
      });
  }
  paragraph(spec.narrative);
  for (const item of spec.artifacts) {
    const artifact = await seedArtifact(runtime, owner, existing, item, preset);
    if (item.introduction) paragraph(item.introduction);
    const size = item.size ?? { w: preset === "report" ? GRID_COLUMNS : 6, h: TILE_ROWS.standard };
    tiles.push({ kind: "artifact", artifact_id: artifact.id, layout: nextTileLayout(tiles, size) });
  }
  const board = await boards.create(owner, {
    title: spec.title,
    description: spec.description,
    preset,
    visibility: "shared",
    tiles,
  });
  return preset === "report" ? boards.freezeAsReport(owner, board.id) : board;
}

function commitSeedMetadata(runtime: Runtime, spec: SeedSpec, owner?: Principal) {
  return transaction(runtime.db, () => {
    const existingPacks = listAccessPacks(runtime.db);
    const knownPackIds = new Set(existingPacks.map((p) => p.id));
    const knownPackNames = new Set(existingPacks.map((p) => p.name));
    for (const pack of spec.access_packs) {
      if (knownPackIds.has(pack.id) || knownPackNames.has(pack.name)) continue;
      insertAccessPack(runtime.db, pack.id, {
        name: pack.name,
        ...(pack.description !== undefined && { description: pack.description }),
        sources: pack.sources,
      });
      knownPackIds.add(pack.id);
      knownPackNames.add(pack.name);
    }
    if (owner) {
      const existingTermNames = new Set(runtime.terms.listAdmin(owner).map((t) => t.name));
      for (const term of spec.terms) {
        if (existingTermNames.has(term.name)) continue;
        runtime.terms.create(owner, term);
        existingTermNames.add(term.name);
      }
    }
    return listAccessPacks(runtime.db);
  });
}

/** Seeds only the preset access packs from `seed.json` (idempotent, requires no admin account). */
export async function seedPresetAccessPacks(runtime: Runtime) {
  const spec = await loadValidatedSeed(runtime);
  return commitSeedMetadata(runtime, spec);
}

/** Seeds preset access packs, shared demo artifacts, a live dashboard, a frozen report and glossary terms. */
export async function seedDemo(runtime: Runtime, email?: string) {
  const spec = await loadValidatedSeed(runtime);
  const owner = await demoOwner(runtime, email);
  const access_packs = commitSeedMetadata(runtime, spec, owner);
  if (!owner.openMode && owner.packIds.length === 0) {
    throw new Error(
      "管理员账号尚未分配任何数据权限包，无法生成演示看板；预设权限包已就绪，请先分配所需权限包后再重跑 seed_demo",
    );
  }
  const existing = await runtime.kernel.views.listArtifacts(owner);
  const dashboard = await seedBoard(runtime, owner, existing, spec.dashboard, "dashboard");
  const report = await seedBoard(runtime, owner, existing, spec.report, "report");
  return { dashboard, report, access_packs };
}

if (import.meta.main) {
  const {
    positionals: [email],
    values: { "packs-only": packsOnly },
  } = parseArgs({
    allowPositionals: true,
    options: { "packs-only": { type: "boolean" } },
  });
  const runtime = await openRuntime();
  try {
    if (packsOnly) {
      const packs = await seedPresetAccessPacks(runtime);
      for (const pack of packs) console.log(pack.id);
    } else {
      const { dashboard, report } = await seedDemo(runtime, email);
      console.log(dashboard.id);
      console.log(report.id);
    }
  } finally {
    await runtime.close();
  }
}
