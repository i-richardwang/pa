import type { TileLayout } from "@pa/kernel";
import { z } from "zod";
import type { Principal } from "../platform/principal.ts";
import type { boardUpdateInput, KernelBoardService } from "./boards.ts";
import { kernelErrors } from "./errors.ts";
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
) {
  const input = boardInput.parse(raw);
  const { action, board_id: id, title, description } = input;
  if (action !== "create" && !id) throw kernelErrors.validation("须指定 board_id");
  if (action === "archive") return boards.archive(p, id!);
  if (action === "freeze_report") return boards.freezeAsReport(p, id!);
  if (action === "create" && !title) throw kernelErrors.validation("须指定看板标题");
  const board = action === "add_tile" ? await boards.get(p, id!) : undefined;
  if (board && board.owner !== "self") throw kernelErrors.forbidden("只有看板所有者可以添加瓦片");
  const preset = board?.preset ?? input.preset ?? "dashboard",
    visibility = board?.visibility ?? input.visibility ?? "private";
  const tiles: z.infer<typeof boardUpdateInput>["tiles"] =
    board?.tiles.map((t) => {
      const { id, layout } = t;
      if (t.kind === "markdown")
        return { id, layout, kind: t.kind, markdown_text: t.markdown_text };
      if (!t.available) throw kernelErrors.conflict(t.message);
      return { id, layout, kind: t.kind, artifact_id: t.artifact_id };
    }) ?? [];
  const additions = input.tiles ?? [];
  if (tiles.length + additions.length > 100)
    throw kernelErrors.validation("看板最多容纳 100 个瓦片");
  for (const t of additions) {
    if (t.run_id) await kernel.getCrystalPayload(p, t.run_id);
    if (t.view_id) boards.checkArtifact(await kernel.getArtifact(p, t.view_id), visibility, preset);
  }
  for (const t of additions) {
    const layout = layoutFor(tiles, t);
    if (t.markdown) tiles.push({ kind: "markdown", layout, markdown_text: t.markdown });
    else {
      const artifact_id =
        t.view_id ??
        (
          await kernel.saveViewByIntent(p, {
            run_id: t.run_id,
            visibility,
            intent: preset === "dashboard" ? "live" : "snapshot",
          })
        ).id;
      tiles.push({ kind: "artifact", layout, artifact_id });
    }
  }
  return board
    ? boards.update(p, board.id, { tiles })
    : boards.create(p, { title, description, preset, visibility, tiles });
}
