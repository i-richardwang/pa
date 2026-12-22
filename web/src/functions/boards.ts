import type {
  BoardSummary,
  BoardView,
  TileDriftComparison,
  TileRun,
  TileUpgrade,
} from "@pa/server/console-protocol";
import {
  boardCreateInput,
  boardListInput,
  type boardUpdateInput,
  pinRunInput,
  updateBoardRequest,
  tileDriftInput,
  tileRunInput,
  tileUpgradeInput,
} from "@pa/server/kernel";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { access } from "./access";
import { byId, validate, type Wire, wire } from "./inputs";

export type BoardListInput = z.input<typeof boardListInput>;
export type BoardCreateInput = z.input<typeof boardCreateInput>;
export type BoardUpdateInput = z.input<typeof boardUpdateInput>;

export const listBoardsFn = createServerFn({ method: "GET" })
  .validator(validate(boardListInput))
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
  .validator(validate(boardCreateInput))
  .handler(async ({ data }): Promise<Wire<BoardView>> => {
    const { runtime, principal, envelope } = await access();
    return wire(await runtime.boards.create(principal, data, envelope));
  });

export const updateBoardFn = createServerFn({ method: "POST" })
  .validator(validate(updateBoardRequest))
  .handler(async ({ data }): Promise<Wire<BoardView>> => {
    const { runtime, principal, envelope } = await access();
    return wire(await runtime.boards.update(principal, data.id, data.patch, envelope));
  });

/** Saves a run as a view and shows it on a new or existing board, in one transaction. */
export const pinRunFn = createServerFn({ method: "POST" })
  .validator(validate(pinRunInput))
  .handler(async ({ data }): Promise<Wire<BoardView>> => {
    const { runtime, principal, envelope } = await access();
    return wire(await runtime.boards.pinRun(principal, data, envelope));
  });

export const archiveBoardFn = createServerFn({ method: "POST" })
  .validator(validate(byId))
  .handler(async ({ data }): Promise<Wire<BoardView>> => {
    const { runtime, principal, envelope } = await access();
    return wire(await runtime.boards.archive(principal, data.id, envelope));
  });

/** Pins every live tile to its current logic, vintage and clock and turns the board into a report. */
export const freezeBoardFn = createServerFn({ method: "POST" })
  .validator(validate(byId))
  .handler(async ({ data }): Promise<Wire<BoardView>> => {
    const { runtime, principal, envelope } = await access();
    return wire(await runtime.boards.freezeAsReport(principal, data.id, envelope));
  });

export const runTileFn = createServerFn({ method: "POST" })
  .validator(validate(tileRunInput))
  .handler(async ({ data }): Promise<Wire<TileRun>> => {
    const { runtime, principal, envelope } = await access();
    return wire(await runtime.boards.runTile(principal, data, envelope));
  });

export const compareTileDriftFn = createServerFn({ method: "POST" })
  .validator(validate(tileDriftInput))
  .handler(async ({ data }): Promise<Wire<TileDriftComparison>> => {
    const { runtime, principal, envelope } = await access();
    return wire(await runtime.boards.compareTileDrift(principal, data, envelope));
  });

export const upgradeTilePinFn = createServerFn({ method: "POST" })
  .validator(validate(tileUpgradeInput))
  .handler(async ({ data }): Promise<Wire<TileUpgrade>> => {
    const { runtime, principal, envelope } = await access();
    return wire(await runtime.boards.upgradeTilePin(principal, data, envelope));
  });

export const cloneFreezeBoardFn = createServerFn({ method: "POST" })
  .validator(validate(byId.extend({ title: z.string().trim().min(1).max(200).optional() })))
  .handler(async ({ data }) => {
    const { runtime, principal, envelope } = await access();
    return wire(
      await runtime.boards.cloneFreeze(principal, data.id, { title: data.title }, envelope),
    );
  });
export const batchUpgradeBoardFn = createServerFn({ method: "POST" })
  .validator(validate(byId))
  .handler(async ({ data }) => {
    const { runtime, principal, envelope } = await access();
    return wire(await runtime.boards.batchUpgradeDrift(principal, data.id, envelope));
  });
