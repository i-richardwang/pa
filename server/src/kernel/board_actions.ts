import { z } from "zod";
import type { Principal } from "../platform/principal.ts";
import { TILE_ROWS } from "../protocol/boards.ts";
import type { KernelBoardService, NewTile } from "./boards.ts";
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

/** A board request that names everything its action needs. */
export function boardChange(raw: unknown) {
  const input = boardInput.parse(raw);
  if (input.action !== "create" && !input.board_id)
    throw kernelErrors.validation("须指定 board_id");
  if (input.action === "create" && !input.title) throw kernelErrors.validation("须指定看板标题");
  return input;
}

export async function manageBoard(
  kernel: KernelService,
  p: Principal,
  boards: KernelBoardService,
  raw: unknown,
  envelope: ExecutionEnvelope = {},
) {
  const input = boardChange(raw);
  const { action, board_id: id, title, description } = input;
  if (action === "archive") return boards.archive(p, id!, envelope);
  if (action === "freeze_report") return boards.freezeAsReport(p, id!, envelope);
  const entry = action === "create" ? { action: "board_create" } : { action: "board_update" };
  return kernel.audit.audited(p, envelope, { ...entry, target_id: id }, async () => {
    const board = action === "add_tile" ? await boards.get(p, id!) : undefined;
    if (board && board.owner !== "self") throw kernelErrors.forbidden("只有看板所有者可以添加瓦片");
    const preset = board?.preset ?? input.preset ?? "dashboard",
      visibility = board?.visibility ?? input.visibility ?? "private";
    const additions = input.tiles ?? [];
    const saves = new Map<string, Awaited<ReturnType<typeof kernel.views.prepareTile>>>();
    for (const t of additions) {
      if (t.run_id) {
        const { run_id } = t;
        saves.set(run_id, await kernel.views.prepareTile(p, { run_id, visibility }, preset));
      }
      if (t.view_id)
        boards.checkArtifact(await kernel.views.getArtifact(p, t.view_id), visibility, preset);
    }
    const target = kernel.work.atomic(() => {
      const tiles = additions.map((t): NewTile => {
        const w = widths[t.width ?? (t.markdown ? "full" : "1/2")];
        if (t.markdown)
          return {
            kind: "markdown",
            markdown_text: t.markdown,
            size: { w, h: TILE_ROWS.compact },
          };
        if (t.view_id)
          return {
            kind: "artifact",
            artifact_id: t.view_id,
            size: { w, h: TILE_ROWS.standard },
          };
        const { size, save } = saves.get(t.run_id!)!;
        return { kind: "artifact", artifact_id: save(), size: { ...size, w } };
      });
      return boards.addTiles(p, board ?? { title: title!, description, preset, visibility }, tiles);
    });
    return { value: await boards.get(p, target), audit: { target_id: target } };
  });
}
