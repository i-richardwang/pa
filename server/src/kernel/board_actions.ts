import { z } from "zod";
import type { Principal } from "../platform/principal.ts";
import type { TileLayout } from "../protocol/boards.ts";
import type { boardUpdateInput, KernelBoardService } from "./boards.ts";
import { kernelErrors } from "./errors.ts";
import type { ExecutionEnvelope } from "./execution.ts";
import type { KernelService } from "./service.ts";

const widths = { full: 12, "2/3": 8, "1/2": 6, "1/3": 4, "1/4": 3 };
const id = z.string().min(1).max(200);
const tile = z
  .strictObject({
    run_id: id.optional(),
    view_id: id.optional(),
    markdown: z.string().trim().min(1).max(30000).optional(),
    width: z.enum(["full", "2/3", "1/2", "1/3", "1/4"]).optional(),
  })
  .refine(
    (t) => [t.run_id, t.view_id, t.markdown].filter(Boolean).length === 1,
    "瓦片请指定 run_id、view_id 或 markdown 其中一项",
  );
export const boardInput = z
  .strictObject({
    action: z.enum(["create", "add_tile", "freeze_report", "archive"]),
    board_id: id.optional(),
    title: id.trim().min(1).optional(),
    description: z.string().max(2000).optional(),
    preset: z.enum(["dashboard", "report"]).optional(),
    visibility: z.enum(["private", "shared"]).optional(),
    tiles: z.array(tile).max(100).optional(),
  })
  .refine((input) => input.action !== "add_tile" || !!input.tiles?.length, {
    path: ["tiles"],
    message: "add_tile 须指定至少一个瓦片",
  });

function layoutFor(existing: { layout: TileLayout }[], input: z.infer<typeof tile>): TileLayout {
  const w = widths[input.width ?? (input.markdown ? "full" : "1/2")],
    h = input.markdown ? 2 : 6;
  const y = Math.max(0, ...existing.map((t) => t.layout.y));
  const x = Math.max(
    0,
    ...existing.filter((t) => t.layout.y + t.layout.h > y).map((t) => t.layout.x + t.layout.w),
  );
  return x + w <= 12
    ? { x, y, w, h }
    : { x: 0, y: Math.max(...existing.map((t) => t.layout.y + t.layout.h)), w, h };
}

export async function manageBoard(
  kernel: KernelService,
  p: Principal,
  boards: KernelBoardService,
  raw: unknown,
  envelope: ExecutionEnvelope = {},
) {
  const input = boardInput.parse(raw);
  const { action, board_id: id, title, description } = input;
  if (action !== "create" && !id) throw kernelErrors.validation("须指定 board_id");
  if (action === "archive") return boards.archive(p, id!, envelope);
  if (action === "freeze_report") return boards.freezeAsReport(p, id!, envelope);
  if (action === "create" && !title) throw kernelErrors.validation("须指定看板标题");
  const entry = action === "create" ? { action: "board_create" } : { action: "board_update" };
  return kernel.audit.audited(p, envelope, { ...entry, target_id: id }, async () => {
    const board = action === "add_tile" ? await boards.get(p, id!) : undefined;
    if (board && board.owner !== "self") throw kernelErrors.forbidden("只有看板所有者可以添加瓦片");
    const preset = board?.preset ?? input.preset ?? "dashboard",
      visibility = board?.visibility ?? input.visibility ?? "private";
    const tiles: z.infer<typeof boardUpdateInput>["tiles"] = board
      ? boards.existingTiles(board.id, p)
      : [];
    const additions = input.tiles ?? [];
    if (tiles.length + additions.length > 100)
      throw kernelErrors.validation("看板最多容纳 100 个瓦片");
    const saves = new Map<string, () => string>();
    for (const t of additions) {
      if (t.run_id)
        saves.set(t.run_id, await kernel.views.prepareTile(p, t.run_id, visibility, preset));
      if (t.view_id)
        boards.checkArtifact(await kernel.views.getArtifact(p, t.view_id), visibility, preset);
    }
    const target = kernel.work.atomic(() => {
      for (const t of additions) {
        const layout = layoutFor(tiles, t);
        if (t.markdown) tiles.push({ kind: "markdown", layout, markdown_text: t.markdown });
        else {
          const artifact_id = t.view_id ?? saves.get(t.run_id!)!();
          tiles.push({ kind: "artifact", layout, artifact_id });
        }
      }
      return board
        ? boards.updateRecord(p, board.id, { tiles, revision: board.revision })
        : boards.createRecord(p, { title, description, preset, visibility, tiles });
    });
    return { value: await boards.get(p, target), audit: { target_id: target } };
  });
}
