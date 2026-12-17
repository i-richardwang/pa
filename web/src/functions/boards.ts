import type {
  BoardSummary,
  BoardView,
  TileDriftComparison,
  TileRun,
  TileUpgrade,
} from "@pa/kernel/protocol";
import type {
  boardCreateInput,
  boardListInput,
  boardUpdateInput,
  tileDriftInput,
  tileRunInput,
  tileUpgradeInput,
} from "@pa/server/kernel";
import { createServerFn } from "@tanstack/react-start";
import type { z } from "zod";
import { access } from "./access";
import { byId, kernelInput, validate, type Wire, wire } from "./inputs";

export type BoardListInput = z.input<typeof boardListInput>;
export type BoardCreateInput = z.input<typeof boardCreateInput>;
export type BoardUpdateInput = z.input<typeof boardUpdateInput>;

export const listBoardsFn = createServerFn({ method: "GET" })
  .validator(kernelInput<BoardListInput>())
  .handler(async ({ data }): Promise<Wire<BoardSummary[]>> => {
    const { runtime, principal } = await access();
    return wire(await runtime.boards.list(principal, data));
  });

export const getBoardFn = createServerFn({ method: "GET" })
  .validator(validate(byId))
  .handler(async ({ data }): Promise<Wire<BoardView>> => {
    const { runtime, principal } = await access();
    return wire(await runtime.boards.get(principal, data.id));
  });

export const createBoardFn = createServerFn({ method: "POST" })
  .validator(kernelInput<BoardCreateInput>())
  .handler(async ({ data }): Promise<Wire<BoardView>> => {
    const { runtime, principal } = await access();
    return wire(await runtime.boards.create(principal, data));
  });

export const updateBoardFn = createServerFn({ method: "POST" })
  .validator(kernelInput<{ id: string; patch: BoardUpdateInput }>())
  .handler(async ({ data }): Promise<Wire<BoardView>> => {
    const { runtime, principal } = await access();
    return wire(await runtime.boards.update(principal, data.id, data.patch));
  });

export const archiveBoardFn = createServerFn({ method: "POST" })
  .validator(validate(byId))
  .handler(async ({ data }): Promise<Wire<BoardView>> => {
    const { runtime, principal } = await access();
    return wire(await runtime.boards.archive(principal, data.id));
  });

/** Pins every live tile to its current logic, vintage and clock and turns the board into a report. */
export const freezeBoardFn = createServerFn({ method: "POST" })
  .validator(validate(byId))
  .handler(async ({ data }): Promise<Wire<BoardView>> => {
    const { runtime, principal } = await access();
    return wire(await runtime.boards.freezeAsReport(principal, data.id));
  });

export const runTileFn = createServerFn({ method: "POST" })
  .validator(kernelInput<z.input<typeof tileRunInput>>())
  .handler(async ({ data }): Promise<Wire<TileRun>> => {
    const { runtime, principal } = await access();
    return wire(await runtime.boards.runTile(principal, data));
  });

export const compareTileDriftFn = createServerFn({ method: "POST" })
  .validator(kernelInput<z.input<typeof tileDriftInput>>())
  .handler(async ({ data }): Promise<Wire<TileDriftComparison>> => {
    const { runtime, principal } = await access();
    return wire(await runtime.boards.compareTileDrift(principal, data));
  });

export const upgradeTilePinFn = createServerFn({ method: "POST" })
  .validator(kernelInput<z.input<typeof tileUpgradeInput>>())
  .handler(async ({ data }): Promise<Wire<TileUpgrade>> => {
    const { runtime, principal } = await access();
    return wire(await runtime.boards.upgradeTilePin(principal, data));
  });
