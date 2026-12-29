import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { resolve } from "node:path";
import type { KernelOrgDirectoryView, OrgScope } from "@pa/kernel/protocol";
import type { BoardTileView, BoardView } from "@pa/server/console-protocol";
import type { Editor } from "@tiptap/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cardOf, comparedCardOf } from "../../../tests/agent_harness";
import { installHappyDom } from "../../../tests/happy_dom";
import { AppClientError } from "#/lib/errors";
import { type BoardViewport, EMPTY_VIEWPORT, type TileInput } from "./board_model";

const text = (id: string, y: number): BoardTileView => ({
  id,
  position: y,
  kind: "markdown",
  markdown_text: `文本 ${id}`,
  layout: { x: 0, y, w: 12, h: 4 },
});
const missing = (id: string, y: number) =>
  ({
    id,
    kind: "artifact",
    available: false,
    message: "你没有查看此视图的权限",
    layout: { x: 0, y, w: 12, h: 4 },
  }) as BoardTileView;

function boardOf(revision: number, tiles: BoardTileView[]): BoardView {
  return {
    id: "b_1",
    title: "经营总览",
    description: null,
    preset: "dashboard",
    visibility: "private",
    owner: "self",
    archived: false,
    has_drift: false,
    revision,
    tiles,
  } as unknown as BoardView;
}

type Save = {
  id: string;
  patch: { revision: number; tiles: TileInput[]; clear_unavailable?: unknown };
};

describe("看板编辑", () => {
  const boardsFnPath = resolve(import.meta.dir, "../../functions/boards.ts");
  const exploreFnPath = resolve(import.meta.dir, "../../functions/analysis.ts");
  const sessionFnPath = resolve(import.meta.dir, "../../functions/session.ts");
  const originals = new Map<string, Record<string, unknown>>();
  let teardown: () => Promise<void>;
  let rtl: typeof import("@testing-library/react/pure");
  let ui: typeof import("#/ui/index");
  let BoardPage: typeof import("./BoardPage").BoardPage;
  let stored: BoardView;
  let saves: Save[] = [];
  /** The tiles a copy of the board was asked for with. */
  let copied: object[] = [];
  /** What the server answers with instead of doing as asked. */
  let refusal: Error | null = null;
  let orgScope: OrgScope | null = null;
  let directory: KernelOrgDirectoryView | undefined;
  let tilePayload: ReturnType<typeof cardOf> | null = null;
  let pickedView: Promise<ReturnType<typeof cardOf>> | null = null;
  const pinRun = mock(async () => stored);
  const rerun = mock(async () => {
    throw new Error("阅读卡不应重算");
  });
  const openExplore = mock(() => {});
  const runTile = mock(async (_request: { data: unknown }) => {
    if (tilePayload) return { payload: tilePayload };
    throw new Error("本测试不运行视图");
  });

  beforeAll(async () => {
    for (const path of [boardsFnPath, exploreFnPath, sessionFnPath])
      originals.set(path, { ...(await import(path)) });
    mock.module(exploreFnPath, () => ({
      ...originals.get(exploreFnPath),
      listSourcesFn: async () => ({
        sources: [{ id: "staff", watermark: "2026-11" }],
        publication_version: "v2",
      }),
      getOrgDirectoryFn: async () => directory ?? { organizations: [], departments: [] },
      listCertifiedUnitsFn: async () => [],
      listPersonalMetricsFn: async () => [],
      listOfficialViewsFn: async () => [{ id: "staff", title: "当月人员规模" }],
      listArtifactsFn: async () => [],
      runQueryFn: async () => pickedView,
      rerunCardFn: rerun,
    }));
    mock.module(sessionFnPath, () => ({
      ...originals.get(sessionFnPath),
      getSessionFn: async () => ({ principal: { orgScope } }),
    }));
    mock.module(boardsFnPath, () => ({
      ...originals.get(boardsFnPath),
      getBoardFn: async () => {
        if (refusal) throw refusal;
        return stored;
      },
      listBoardsFn: async () => [],
      pinRunFn: pinRun,
      archiveBoardFn: async () => {
        if (refusal) throw refusal;
      },
      runTileFn: async (request: { data: { tile_id: string } }) => {
        const tile = stored.tiles.find((t) => t.id === request.data.tile_id);
        if (tile?.kind !== "artifact" || !tile.available) throw new Error("不可用");
        return { artifact_id: tile.artifact_id, ...(await runTile(request)) };
      },
      compareTileDriftFn: async () => {
        if (refusal) throw refusal;
        return {
          comparison: { comparable: true, deltas: [], suppressed_delta_count: 0 },
          latest: { title: "在职人数" },
          drift: {
            logic: { status: "drifted", resolved_version: 1, latest_version: 2 },
            vintage: { status: "current", resolved_vintage: "v2", current_vintage: "v2" },
          },
        };
      },
      createBoardFn: async ({ data }: { data: { tiles: object[] } }) => {
        copied = data.tiles;
        return { ...stored, id: "b_copy" };
      },
      updateBoardFn: async ({ data }: { data: Save }) => {
        saves.push(data);
        if (refusal) throw refusal;
        if (data.patch.revision !== stored.revision) throw new Error("看板已被更新，请刷新后重试");
        const tiles = data.patch.tiles.map((input, index) => {
          const old = stored.tiles.find((tile) => tile.id === input.id);
          if (input.kind !== "markdown") return old!;
          return old?.kind === "markdown" && old.markdown_text === input.markdown_text
            ? { ...old, layout: input.layout }
            : ({ ...input, id: input.id ?? `t_new_${index}` } as BoardTileView);
        });
        stored = boardOf(stored.revision + 1, tiles);
        return stored;
      },
    }));
    teardown = installHappyDom();
    rtl = await import("@testing-library/react/pure");
    ui = await import("#/ui/index");
    ({ BoardPage } = await import("./BoardPage"));
  });

  afterEach(() => {
    rtl.cleanup();
    saves = [];
    refusal = null;
    orgScope = null;
    directory = undefined;
    tilePayload = null;
    pickedView = null;
    pinRun.mockClear();
    rerun.mockClear();
    openExplore.mockClear();
    runTile.mockClear();
  });

  afterAll(async () => {
    for (const [path, exports] of originals) mock.module(path, () => exports);
    await teardown();
  });

  async function openBoard(
    board: BoardView,
    onNavigateList = () => {},
    viewport: BoardViewport = EMPTY_VIEWPORT,
    onViewportChange: (next: BoardViewport) => void = () => {},
  ) {
    stored = board;
    const Actions = () => <>{ui.useTitlebarActions()}</>;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await rtl.act(async () =>
      rtl.render(
        <QueryClientProvider client={client}>
          <ui.TooltipProvider>
            <ui.ToastProvider>
              <ui.ShellChromeProvider>
                <Actions />
                <BoardPage
                  boardId={board.id}
                  onNavigateList={onNavigateList}
                  onOpenInExplore={openExplore}
                  onOpenBoard={() => {}}
                  onViewportChange={onViewportChange}
                  viewport={viewport}
                />
              </ui.ShellChromeProvider>
            </ui.ToastProvider>
          </ui.TooltipProvider>
        </QueryClientProvider>,
      ),
    );
    const view = rtl.within(document.body);
    const press = (role: string, name: string | RegExp) =>
      rtl.act(async () => {
        rtl.fireEvent.click(view.getByRole(role, { name }));
      });
    const pressNth = (index: number, name: string | RegExp) =>
      rtl.act(async () => {
        rtl.fireEvent.click(view.getAllByRole("button", { name })[index]!);
      });
    const moveNext = async (tile: number) => {
      await pressNth(tile, /^调整布局：/);
      await press("menuitem", "后移");
    };
    const fromMenu = async (item: string) => {
      await press("button", "看板操作");
      await press("menuitem", item);
    };
    const pressEscape = (target: Element = document.body) =>
      rtl.act(async () => {
        rtl.fireEvent.keyDown(target, { key: "Escape" });
      });
    const write = (value: string) =>
      rtl.act(async () => {
        const element = await view.findByRole("textbox", { name: "内容（支持 Markdown）" });
        (element as HTMLElement & { editor: Editor }).editor.commands.setContent(value, {
          contentType: "markdown",
        });
      });
    return { client, view, press, pressNth, moveNext, fromMenu, pressEscape, write };
  }
  const ids = (save: Save) => save.patch.tiles.map((tile) => tile.id);

  const viewTile = {
    id: "v",
    kind: "artifact",
    available: true,
    has_drift: false,
    artifact_id: "art_1",
    artifact: {
      id: "art_1",
      title: "在职人数",
      drift: { logic: { status: "drifted" }, vintage: { status: "current" } },
    },
    layout: { x: 0, y: 0, w: 6, h: 8 },
  } as unknown as BoardTileView;

  test("看板只提供全部视图共同支持的范围，单卡结果和加载失败均不会放宽选择", async () => {
    directory = {
      organizations: ["技术中心", "公共项目", "外部计划"],
      standalone: [
        { name: "公共项目", label: "核算项目", sources: ["cost"] },
        { name: "外部计划", label: "计划项目", sources: ["plan"] },
      ],
      departments: [
        {
          department_id: "tech",
          department_id_path: "/tech/",
          department_name: "技术中心",
          parent_id: null,
          represents_org: "技术中心",
          organization: "技术中心",
        },
        {
          department_id: "dev",
          department_id_path: "/tech/dev/",
          department_name: "研发组",
          parent_id: "tech",
          organization: "技术中心",
        },
      ],
    };
    const board = boardOf(1, [
      viewTile,
      { ...viewTile, id: "v2", layout: { x: 6, y: 0, w: 6, h: 8 } },
    ]);
    const people = { id: "people", title: "员工", level: "department" } as const;
    board.org_sources = [people, { id: "cost", title: "费用", level: "organization" }];
    runTile.mockImplementationOnce(async () => ({
      payload: cardOf("people", {
        controls: {
          dimensions: [],
          org_hierarchy: [],
          membership_only: false,
          org_sources: [people],
        },
      }),
    }));
    const { view } = await openBoard(board);
    const filters = rtl.within(view.getByRole("group", { name: "筛选" }));
    await rtl.act(async () => {
      rtl.fireEvent.click(filters.getByRole("button", { name: "组织" }));
    });
    expect(await view.findByText("技术中心")).toBeTruthy();
    expect(view.getByText(/有视图仅支持按组织筛选/)).toBeTruthy();
    expect(view.queryByLabelText("核算项目")).toBeNull();
    expect(view.queryByLabelText("计划项目")).toBeNull();
    expect(view.queryByRole("button", { name: "展开技术中心" })).toBeNull();
    expect(runTile.mock.calls).toHaveLength(2);

    rtl.cleanup();
    const staff = boardOf(2, [viewTile]);
    staff.org_sources = [people];
    const { press } = await openBoard(staff);
    await press("button", "组织");
    await press("button", "展开技术中心");
    expect(view.getByText("研发组")).toBeTruthy();
    expect(view.queryByLabelText("核算项目")).toBeNull();
  });

  test("切换时点、同比并预览最新数据时，组织筛选直接使用预览版本的能力", async () => {
    directory = {
      organizations: ["技术中心", "公共项目", "外部计划"],
      standalone: [
        { name: "公共项目", label: "核算项目", sources: ["cost"] },
        { name: "外部计划", label: "计划项目", sources: ["plan"] },
      ],
      departments: [],
    };
    const board = boardOf(1, [viewTile]);
    board.org_sources = [{ id: "plan", title: "计划", level: "organization" }];
    board.latest_org_sources = [{ id: "cost", title: "费用", level: "organization" }];
    const { view } = await openBoard(board, undefined, {
      month: "2026-10",
      compare: "yoy",
      latest: true,
      org: { kind: "scoped", organizations: ["技术中心"] },
    });
    const filters = rtl.within(view.getByRole("group", { name: "筛选" }));
    await rtl.act(async () => {
      rtl.fireEvent.click(filters.getByRole("button", { name: /组织.*技术中心/ }));
    });
    expect(await view.findByLabelText("核算项目")).toBeTruthy();
    expect(view.queryByLabelText("计划项目")).toBeNull();
    expect(runTile.mock.calls).toHaveLength(1);
  });

  test("视图定义无法解析时，仍可清除旧筛选且不会回退到完整目录", async () => {
    directory = { organizations: ["技术中心", "公共项目"], departments: [] };
    const board = boardOf(1, [viewTile]);
    board.org_sources = null;
    const { view, press } = await openBoard(board, undefined, {
      ...EMPTY_VIEWPORT,
      org: { kind: "scoped", organizations: ["技术中心"] },
    });
    await press("button", /组织.*技术中心/);
    expect(view.getByText(/部分视图暂时无法解析/)).toBeTruthy();
    expect(view.queryByText("公共项目")).toBeNull();
    expect(view.getByRole("button", { name: "清除组织筛选" })).toBeTruthy();
  });

  test("只有口径变化时提供查看变化，数据滞后时才提供最新数据预览", async () => {
    const tile = { ...viewTile, has_drift: true } as BoardTileView;
    const board = { ...boardOf(1, [tile]), has_drift: true };
    const { view } = await openBoard(board);
    expect(await view.findByRole("button", { name: /有更新，查看变化/ })).toBeTruthy();
    expect(view.queryByRole("button", { name: "预览最新数据" })).toBeNull();
    rtl.cleanup();
    if (tile.kind !== "artifact" || !tile.available) throw new Error("缺少视图");
    const moved = {
      ...tile,
      artifact: {
        ...tile.artifact,
        drift: { logic: { status: "current" }, vintage: { status: "drifted" } },
      },
    } as BoardTileView;
    const next = await openBoard({ ...board, tiles: [moved] });
    expect(next.view.getByRole("button", { name: "预览最新数据" })).toBeTruthy();
  });

  test("定稿报告的最新数据预览始终可直接切换，展开筛选不会移动或重复入口", async () => {
    const change = mock((_next: BoardViewport) => {});
    const { view, press } = await openBoard(
      { ...boardOf(1, [viewTile]), layout_mode: "document", preset: "report" },
      undefined,
      EMPTY_VIEWPORT,
      change,
    );
    const preview = view.getByRole("button", { name: "预览最新数据", pressed: false });
    await press("button", "预览最新数据");
    expect(change).toHaveBeenCalledWith({ ...EMPTY_VIEWPORT, latest: true });
    await press("button", "筛选与对比");
    expect(view.getByRole("button", { name: "预览最新数据" })).toBe(preview);
  });

  test("定稿预览只覆盖数据版本，保留口径", async () => {
    const { view } = await openBoard({ ...boardOf(1, [viewTile]), preset: "report" }, undefined, {
      ...EMPTY_VIEWPORT,
      latest: true,
    });
    expect(view.getByText(/正在预览最新数据，沿用原口径/)).toBeTruthy();
    expect(runTile.mock.calls[0]?.[0].data).toMatchObject({
      pin_mode: "pinned",
      vintage_override: "latest",
    });
  });

  test("视口条件只展示一次，瓦片菜单和全屏都打开当前运行", async () => {
    tilePayload = cardOf("filtered_run", { title: "在职人数" });
    const filter = { column: "is_remote", op: "eq", value: false } as const;
    tilePayload.view_spec.filters = [filter];
    tilePayload.run_facts.view_filters = [{ filter, title: "远程办公" }];
    const org: OrgScope = { kind: "scoped", department_ids: ["dept_1"] };
    const { view, press } = await openBoard(boardOf(1, [viewTile]), undefined, {
      org,
      month: "2026-11",
      compare: "yoy",
      latest: false,
    });
    const card = view.getByRole("region", { name: "在职人数" });
    await rtl.within(card).findByRole("region", { name: "生效条件" });
    expect(runTile.mock.calls[0]?.[0].data).toMatchObject({
      org_scope: [org],
      month: "2026-11",
      compare_to: "yoy",
    });
    expect(card.textContent?.split("2026年11月")).toHaveLength(2);
    expect(card.textContent?.split("远程办公：否")).toHaveLength(2);
    await press("button", "卡片操作：在职人数");
    expect(view.queryByRole("menuitem", { name: "调整时点与维度" })).toBeNull();
    await press("menuitem", "在探索中打开");
    await press("button", "放大查看：在职人数");
    await press("button", "在探索中打开");
    expect(openExplore.mock.calls).toEqual(
      Array(2).fill([{ artifactId: "art_1", runId: "filtered_run" }]),
    );
    expect(card.querySelector('[aria-label="查询控件"],[aria-label="选择指标绘图"]')).toBeNull();
    expect(rerun).not.toHaveBeenCalled();
  });

  test("多张视图同时读取只播报一次看板进度，各卡独立结束等待", async () => {
    const board = boardOf(1, [
      viewTile,
      { ...viewTile, id: "v2", layout: { x: 6, y: 0, w: 6, h: 8 } },
    ]);
    let first!: () => void;
    let last!: () => void;
    runTile.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          first = () => resolve({ payload: cardOf("first") });
        }),
    );
    runTile.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          last = () => resolve({ payload: cardOf("last") });
        }),
    );
    const { view } = await openBoard(board);
    const progress = { name: "正在更新看板视图" };
    expect(await view.findByRole("status", progress)).toBeTruthy();
    expect(view.getAllByText("正在加载在职人数")).toHaveLength(2);
    await rtl.act(async () => first());
    await rtl.waitFor(() => expect(view.getAllByText("正在加载在职人数")).toHaveLength(1));
    expect(view.getByRole("status", progress)).toBeTruthy();
    await rtl.act(async () => last());
    await rtl.waitFor(() => expect(view.queryByRole("status", progress)).toBeNull());
    expect(view.queryByText("正在加载在职人数")).toBeNull();
  });

  test("编辑报告时原位替换同一图块，读取新视图且不显示旧缓存", async () => {
    if (viewTile.kind !== "artifact" || !viewTile.available) throw new Error();
    const { queryKeys } = await import("#/queries/keys_factory");
    const board = { ...boardOf(1, [viewTile, text("t", 1)]), layout_mode: "document" as const };
    tilePayload = cardOf("run_1");
    const { view, client, press } = await openBoard(board);
    await press("button", "编辑");
    const editor = await view.findByRole("textbox", { name: "内容（支持 Markdown）" });
    await view.findByRole("button", { name: "在职人数 排版" });
    expect(runTile).toHaveBeenCalledTimes(1);
    let finish!: () => void;
    runTile.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ payload: cardOf("run_2") });
        }),
    );
    const replacement = {
      ...viewTile,
      artifact_id: "art_2",
      artifact: { ...viewTile.artifact, id: "art_2", title: "新入职人数" },
    };
    stored = { ...board, revision: 2, tiles: [replacement, board.tiles[1]!] };
    await rtl.act(async () =>
      client.invalidateQueries({ queryKey: queryKeys.boards.detail(board.id) }),
    );
    await rtl.waitFor(() => expect(runTile).toHaveBeenCalledTimes(2));
    await view.findByText("正在加载新入职人数");
    expect(runTile).toHaveBeenCalledTimes(2);
    expect(view.queryByRole("button", { name: "在职人数 排版" })).toBeNull();
    expect(view.getByRole("textbox", { name: "内容（支持 Markdown）" })).toBe(editor);
    expect(view.queryByText("版本已变更")).toBeNull();
    await rtl.act(async () => finish());
    await rtl.waitFor(() => expect(view.queryByText("正在加载新入职人数")).toBeNull());
    await press("button", "完成");
    await view.findByRole("button", { name: "卡片操作：新入职人数" });
    expect(saves).toHaveLength(0);
  });

  test("瓦片仍在加载时禁用「在探索中打开」，加载失败时只显式提供「打开原视图」", async () => {
    runTile.mockImplementationOnce(() => new Promise(() => {}));
    const filtered: BoardViewport = { ...EMPTY_VIEWPORT, month: "2026-10", compare: "yoy" };
    const { view, press } = await openBoard(boardOf(1, [viewTile]), undefined, filtered);
    await press("button", "卡片操作：在职人数");
    const loadingItem = view.getByRole("menuitem", { name: /在探索中打开/ });
    expect(loadingItem.getAttribute("aria-disabled")).toBe("true");
    expect(loadingItem.textContent).toContain("正在加载当前结果");
    await rtl.act(async () => {
      rtl.fireEvent.click(loadingItem);
    });
    expect(openExplore).not.toHaveBeenCalled();

    rtl.cleanup();
    runTile.mockImplementationOnce(async () => {
      throw new Error("服务暂时不可用");
    });
    const failed = await openBoard(boardOf(1, [viewTile]), undefined, filtered);
    await failed.view.findByRole("alert");
    await failed.press("button", "卡片操作：在职人数");
    expect(failed.view.queryByRole("menuitem", { name: /^在探索中打开/ })).toBeNull();
    const originalItem = failed.view.getByRole("menuitem", { name: /打开原视图/ });
    expect(originalItem.textContent).toContain("不含当前筛选");
    await failed.press("menuitem", /打开原视图/);
    expect(openExplore).toHaveBeenCalledWith({ artifactId: "art_1" });
  });

  test("看板比较筛选支持不对比、同比与环比三态切换，编辑态一并禁用", async () => {
    const changes: BoardViewport[] = [];
    const board = boardOf(1, [missing("x", 0)]);
    const { view, press } = await openBoard(board, undefined, EMPTY_VIEWPORT, (next) =>
      changes.push(next),
    );
    const yoy = view.getByRole("button", { name: "同比", pressed: false });
    const mom = view.getByRole("button", { name: "环比", pressed: false });
    expect(yoy).toBeTruthy();
    expect(mom).toBeTruthy();

    await press("button", "同比");
    expect(changes.at(-1)).toEqual({ ...EMPTY_VIEWPORT, compare: "yoy" });
    await press("button", "环比");
    expect(changes.at(-1)).toEqual({ ...EMPTY_VIEWPORT, compare: "mom" });

    rtl.cleanup();
    changes.length = 0;
    const withYoy = await openBoard(
      board,
      undefined,
      { ...EMPTY_VIEWPORT, compare: "yoy" },
      (next) => changes.push(next),
    );
    expect(withYoy.view.getByRole("button", { name: "同比", pressed: true })).toBeTruthy();
    expect(withYoy.view.getByRole("button", { name: "环比", pressed: false })).toBeTruthy();
    await withYoy.press("button", "环比");
    expect(changes.at(-1)).toEqual({ ...EMPTY_VIEWPORT, compare: "mom" });
    await withYoy.press("button", "同比");
    expect(changes.at(-1)).toEqual({ ...EMPTY_VIEWPORT, compare: undefined });

    rtl.cleanup();
    changes.length = 0;
    const withMom = await openBoard(
      board,
      undefined,
      { ...EMPTY_VIEWPORT, compare: "mom" },
      (next) => changes.push(next),
    );
    expect(withMom.view.getByRole("button", { name: "同比", pressed: false })).toBeTruthy();
    expect(withMom.view.getByRole("button", { name: "环比", pressed: true })).toBeTruthy();
    await withMom.press("button", "环比");
    expect(changes.at(-1)).toEqual({ ...EMPTY_VIEWPORT, compare: undefined });

    await withMom.press("button", "编辑");
    expect(withMom.view.getByRole("button", { name: "同比" }).getAttribute("aria-disabled")).toBe(
      "true",
    );
    expect(withMom.view.getByRole("button", { name: "环比" }).getAttribute("aria-disabled")).toBe(
      "true",
    );
  });

  test("演示和演示全屏均隐藏升级、实名明细、导出与探索", async () => {
    tilePayload = cardOf("drill", { title: "在职人数" });
    tilePayload.columns[1]!.drilldown = { kind: "records", dimensions: ["org"] };
    const { view, press, fromMenu } = await openBoard(
      boardOf(1, [{ ...viewTile, has_drift: true } as BoardTileView]),
    );
    await view.findByRole("button", { name: /有更新，查看变化/ });
    await view.findByText("Org A");
    expect(document.querySelector("[data-drilldown-cell]")).toBeTruthy();
    await fromMenu("演示");
    const quiet = () => {
      expect(
        view.queryByRole("button", { name: /有更新|升级|卡片操作|在探索中打开|导出 CSV|构成记录/ }),
      ).toBeNull();
      expect(document.querySelector("[data-drilldown-cell]")).toBeNull();
    };
    quiet();
    await press("button", "放大查看：在职人数");
    expect(view.getByRole("dialog", { name: /全屏预览/ })).toBeTruthy();
    quiet();
    await press("button", "退出全屏");
    await press("button", "退出演示 · Esc");
    expect(document.querySelector("[data-drilldown-cell]")).toBeTruthy();
    expect(rerun).not.toHaveBeenCalled();
  });

  test("编辑布局时移除瓦片标题中的指标切换器", async () => {
    tilePayload = cardOf("chart");
    tilePayload.view_spec.presentation = {
      default_view: "chart",
      plot: { kind: "rank", measure: "headcount" },
    };
    const { view, press } = await openBoard(boardOf(1, [viewTile]));
    const picker = { name: /^切换指标/ };
    expect((await view.findByRole("button", picker)).closest("header")).toBeTruthy();
    await press("button", "编辑");
    expect(view.queryByRole("button", picker)).toBeNull();
    await press("button", "完成");
    expect(view.getByRole("button", picker)).toBeTruthy();
  });

  test("撤销提交的是那次修改产生的修订号：无人再改时恢复原布局，已有新编辑时由服务端拒绝", async () => {
    const { view, press, moveNext } = await openBoard(boardOf(3, [text("a", 0), text("b", 4)]));
    await press("button", "编辑");
    await moveNext(0);
    expect(saves[0]!.patch.revision).toBe(3);
    expect(ids(saves[0]!)).toEqual(["b", "a"]);
    await press("button", "撤销");
    expect(saves[1]!.patch.revision).toBe(4);
    expect(ids(saves[1]!)).toEqual(["a", "b"]);
    expect(stored.revision).toBe(5);

    await moveNext(0);
    // Someone edits the text elsewhere, and this page already shows it.
    const edited = stored.tiles.map((tile) => ({ ...tile, markdown_text: "新的文字" }));
    stored = boardOf(stored.revision + 1, edited as BoardTileView[]);
    await press("button", "撤销");
    expect(saves[3]!.patch.revision).toBe(6);
    expect(stored.revision).toBe(7);
    expect(stored.tiles.every((tile) => "markdown_text" in tile)).toBe(true);
    expect(view.getByText("看板已被更新，请刷新后重试")).toBeTruthy();
  });

  test("布局工具只在编辑态出现；完成编辑时撤回仍在显示的撤销提示", async () => {
    const { view, press, moveNext } = await openBoard(boardOf(1, [text("a", 0), text("b", 4)]));
    const tools = () => view.queryAllByRole("button", { name: /^(调整布局|移出看板|拖动)/ });
    expect(tools()).toHaveLength(0);
    expect(view.queryByRole("button", { name: "添加视图" })).toBeNull();

    await press("button", "编辑");
    expect(document.activeElement).toBe(view.getByRole("button", { name: "完成" }));
    expect(tools()).toHaveLength(4);
    // Dragging takes a pointer; the keyboard moves tiles from the layout menu, so it skips the handle.
    expect(tools().filter((tool) => tool.tabIndex >= 0)).toHaveLength(2);
    await moveNext(0);
    await moveNext(0);
    // Only the latest change can still be undone, so only it offers to be.
    await rtl.waitFor(() => expect(view.getAllByRole("button", { name: "撤销" })).toHaveLength(1));

    await press("button", "完成");
    expect(document.activeElement).toBe(view.getByRole("button", { name: "编辑" }));
    expect(tools()).toHaveLength(0);
    await rtl.waitFor(() => expect(view.queryByRole("button", { name: "撤销" })).toBeNull());
    expect(saves).toHaveLength(2);
  });

  test("Esc 先交给正在编辑的正文，再退出编辑或演示", async () => {
    const { view, press, fromMenu, pressEscape } = await openBoard(boardOf(1, [text("a", 0)]));
    await press("button", "编辑");
    await press("button", "添加文本");
    await pressEscape(await view.findByRole("form"));
    expect(view.getByRole("button", { name: "完成", hidden: true })).toBeTruthy();
    await rtl.waitFor(() => expect(view.queryByRole("form")).toBeNull());
    await pressEscape();
    expect(view.queryByRole("button", { name: "完成" })).toBeNull();

    await fromMenu("演示");
    expect(view.getByRole("button", { name: "退出演示 · Esc" })).toBeTruthy();
    await pressEscape();
    expect(view.queryByRole("button", { name: "退出演示 · Esc" })).toBeNull();
  });

  test("点击视图时只在当前行显示进度，查询期间关闭后迟到的结果不会写入看板", async () => {
    const run = Promise.withResolvers<ReturnType<typeof cardOf>>();
    pickedView = run.promise;
    const { view, press, pressEscape } = await openBoard(boardOf(1, [text("a", 0)]));
    await press("button", "编辑");
    await press("button", "添加视图");
    const row = await view.findByRole("button", { name: "当月人员规模" });
    row.focus();
    await press("button", "当月人员规模");
    expect(row.getAttribute("aria-busy")).toBe("true");
    expect(document.activeElement).toBe(row);
    await pressEscape(view.getByRole("dialog"));
    await rtl.waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    await press("button", "添加视图");
    await rtl.act(async () => run.resolve(cardOf("late")));
    expect(pinRun).not.toHaveBeenCalled();
    expect(view.getByRole("button", { name: "当月人员规模" }).getAttribute("aria-busy")).toBe(
      "false",
    );
  });

  test("空看板直接进入编辑；他人的看板与已归档的看板都不提供编辑", async () => {
    const own = await openBoard(boardOf(1, []));
    expect(own.view.getByRole("button", { name: "完成" })).toBeTruthy();
    rtl.cleanup();
    for (const board of [
      { ...boardOf(1, []), owner: "shared" as const },
      { ...boardOf(1, [text("a", 0)]), archived: true },
    ]) {
      const { view, press } = await openBoard(board);
      expect(view.queryByRole("button", { name: /^(编辑|完成|添加视图)$/ })).toBeNull();
      await press("button", "看板操作");
      expect(view.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
        "复制链接",
        "演示",
        "复制看板",
      ]);
      rtl.cleanup();
    }
  });

  test("移出一张不可用视图只清理它自己，其余不可用视图保留原位", async () => {
    const { press, pressNth } = await openBoard(
      boardOf(1, [text("a", 0), missing("x", 4), missing("y", 8)]),
    );
    await press("button", "编辑");
    await pressNth(1, /^调整布局：/);
    await press("menuitem", /^移出看板：/);
    expect(saves).toHaveLength(1);
    expect(saves[0]!.patch.clear_unavailable).toEqual(["x"]);
    expect(saves[0]!.patch.tiles.map((tile) => [tile.kind, tile.id])).toEqual([
      ["markdown", "a"],
      ["retain", "y"],
    ]);
  });

  test("不可用视图在阅读态就能看到并一次移出，期间复制与冻结都说明被什么挡住", async () => {
    const { view, press } = await openBoard(boardOf(1, [text("a", 0), missing("x", 4)]));
    expect(view.getByText("你没有查看此视图的权限")).toBeTruthy();
    await press("button", "看板操作");
    for (const name of [/^复制看板/, /^定稿/]) {
      const blocked = view.getByRole("menuitem", { name });
      expect(blocked.getAttribute("aria-disabled")).toBe("true");
      expect(blocked.textContent).toContain("先移出不可用的视图");
    }

    await press("button", "全部移出");
    expect(saves[0]!.patch.clear_unavailable).toEqual(["x"]);
    expect(view.queryByRole("button", { name: "全部移出" })).toBeNull();
    rtl.cleanup();

    const shared = await openBoard({ ...boardOf(1, [missing("x", 0)]), owner: "shared" });
    expect(shared.view.queryByRole("button", { name: "全部移出" })).toBeNull();
    await shared.press("button", "看板操作");
    expect(shared.view.getByRole("menuitem", { name: /^复制看板/ }).textContent).toContain(
      "含有你看不到的视图",
    );
  });

  test("清理不可用视图之后，撤销更早的修改不会再提交已清理的引用", async () => {
    const { press, moveNext } = await openBoard(
      boardOf(1, [text("a", 0), text("b", 4), missing("x", 8)]),
    );
    await press("button", "编辑");
    await moveNext(0);
    await press("button", "全部移出");
    expect(saves[1]!.patch.clear_unavailable).toEqual(["x"]);
    await press("button", "撤销");
    expect(saves[2]!.patch.revision).toBe(2);
    expect(stored.revision).toBe(3);
    expect(stored.tiles.some((tile) => tile.id === "x")).toBe(false);
  });

  test("有编辑权限的人在阅读态就能升级，其他人只看到变化", async () => {
    const drifted = {
      id: "v",
      kind: "artifact",
      available: true,
      has_drift: true,
      artifact_id: "art_1",
      artifact: {
        id: "art_1",
        title: "离职率",
        drift: { logic: { status: "drifted" }, vintage: { status: "current" } },
      },
      layout: { x: 0, y: 0, w: 6, h: 8 },
    } as unknown as BoardTileView;
    const own = await openBoard(boardOf(1, [drifted]));
    expect(own.view.queryByRole("button", { name: "完成" })).toBeNull();
    expect(own.view.getByText("1 张视图的口径有更新")).toBeTruthy();
    await own.press("button", "升级");
    expect(own.view.getByRole("button", { name: "全部升级" })).toBeTruthy();
    await own.press("button", "取消");
    await rtl.waitFor(() => expect(own.view.queryByRole("dialog")).toBeNull());
    await own.press("button", "有更新，查看变化：离职率");
    expect(own.view.getByRole("button", { name: "升级口径" })).toBeTruthy();
    rtl.cleanup();

    // Even when the view can no longer be replayed as it was, and there is nothing to compare.
    const stuck = await openBoard(boardOf(1, [drifted]));
    refusal = Object.assign(new Error("固定的口径已无法原样重算"), { status: 409 });
    await stuck.press("button", "有更新，查看变化：离职率");
    expect(await stuck.view.findByText("固定的口径已无法原样重算")).toBeTruthy();
    expect(stuck.view.getByRole("button", { name: "升级口径" })).toBeTruthy();
    refusal = null;
    rtl.cleanup();

    const { view, press } = await openBoard({ ...boardOf(1, [drifted]), owner: "shared" });
    expect(view.queryByRole("button", { name: "升级" })).toBeNull();
    await press("button", "有更新，查看变化：离职率");
    expect(view.getByRole("dialog")).toBeTruthy();
    expect(view.queryByRole("button", { name: "升级口径" })).toBeNull();
  });

  test("冻结对话框每次打开都回到另存副本与默认标题", async () => {
    const { view, press, fromMenu } = await openBoard(boardOf(1, [text("a", 0)]));
    const title = () => view.getByRole("textbox", { name: "副本名称" }) as HTMLInputElement;
    await fromMenu("定稿");
    expect(title().value).toBe("经营总览 · 2026年11月定稿");
    expect(view.queryByText(/定稿仍然仅自己可见/)).toBeNull();
    await rtl.act(async () => {
      rtl.fireEvent.change(title(), { target: { value: "临时标题" } });
    });
    await rtl.act(async () => {
      rtl.fireEvent.change(title(), { target: { value: " " } });
    });
    await press("button", "另存为定稿");
    expect(view.getByText("请填写副本名称")).toBeTruthy();
    expect(view.getByRole("dialog")).toBeTruthy();
    await press("radio", "直接在原页定稿");
    expect(view.queryByRole("textbox", { name: "副本名称" })).toBeNull();
    // The irreversible action says so before it is made.
    expect(view.getByText(/不能恢复自动更新/)).toBeTruthy();
    expect(view.getByRole("button", { name: "确认定稿" })).toBeTruthy();
    await press("button", "取消");
    await rtl.waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    await fromMenu("定稿");
    expect(title().value).toBe("经营总览 · 2026年11月定稿");
  });

  test("定稿前说明会沿用团队共享范围，但不会写入临时筛选", async () => {
    const { view, fromMenu } = await openBoard(
      { ...boardOf(1, [text("a", 0)]), visibility: "shared" },
      undefined,
      { ...EMPTY_VIEWPORT, month: "2026-10" },
    );
    await fromMenu("定稿");
    expect(view.getByText(/临时筛选不会带入。定稿仍向团队共享/)).toBeTruthy();
  });

  test("把含文字的看板改为共享时写明多少段文字会原样公开；没有文字或本已共享时不提醒", async () => {
    const setting = async (board: BoardView) => {
      const page = await openBoard(board);
      await page.fromMenu("看板设置");
      return { ...page, warning: () => page.view.queryByRole("alert")?.textContent };
    };
    const texts = [text("a", 0), text("b", 4), missing("c", 8)];
    const own = await setting(boardOf(1, texts));
    expect(own.warning()).toBeUndefined();
    await own.press("radio", "团队共享");
    expect(own.warning()).toContain("2 段文字会按原文向所有查看者展示");
    await own.press("radio", "仅自己");
    expect(own.warning()).toBeUndefined();
    rtl.cleanup();

    const views = await setting(boardOf(1, [missing("c", 0)]));
    await views.press("radio", "团队共享");
    expect(views.warning()).toBeUndefined();
    rtl.cleanup();

    const shared = await setting({ ...boardOf(1, texts), visibility: "shared" });
    expect(shared.warning()).toBeUndefined();
    expect(shared.view.getByText(/文字则按原文向所有查看者展示/)).toBeTruthy();
  });

  test("浏览器标签页以看板命名，离开后交还原来的标题", async () => {
    document.title = "看板 · PA 人员分析";
    await openBoard(boardOf(1, [text("a", 0)]));
    expect(document.title).toBe("经营总览 · PA 人员分析");
    rtl.cleanup();
    expect(document.title).toBe("看板 · PA 人员分析");
  });

  test("打不开的看板能返回列表，暂时的故障还能重试", async () => {
    refusal = new Error("服务暂时不可用");
    const back = mock(() => {});
    const { view, press } = await openBoard(boardOf(1, [text("a", 0)]), back);
    await press("button", "返回看板列表");
    expect(back).toHaveBeenCalledTimes(1);
    refusal = null;
    await press("button", "重试");
    expect(view.getByRole("heading", { name: "经营总览" })).toBeTruthy();
  });

  test("已打开的看板在后台刷新失败时保留内容", async () => {
    const { client, view } = await openBoard(boardOf(1, [text("a", 0)]));
    refusal = new Error("服务暂时不可用");
    await rtl.act(() => client.invalidateQueries().catch(() => {}));
    expect(view.getByText("文本 a")).toBeTruthy();
    expect(view.queryByRole("button", { name: "返回看板列表" })).toBeNull();
  });

  test("已打开的看板在权限被撤销（403）后立即隐藏旧内容并展示失败页", async () => {
    const { client, view } = await openBoard(boardOf(1, [text("a", 0)]));
    refusal = new AppClientError({ code: "FORBIDDEN", message: "无权查看该看板" }, 403);
    await rtl.act(() => client.invalidateQueries().catch(() => {}));
    expect(view.queryByText("文本 a")).toBeNull();
    expect(view.getByRole("button", { name: "返回看板列表" })).toBeTruthy();
  });

  test("只能看到部分组织的人，标题下写明数字只含哪部分", async () => {
    orgScope = { kind: "scoped", organizations: ["企业职能中心"] };
    const { view } = await openBoard(boardOf(1, [text("a", 0)]));
    expect(await view.findByText(/只含企业职能中心/)).toBeTruthy();
    rtl.cleanup();
    orgScope = { kind: "all" };
    const whole = await openBoard(boardOf(1, [text("a", 0)]));
    expect(whole.view.queryByText(/只含/)).toBeNull();
  });

  test("只有文字的看板不提供筛选，有视图才提供", async () => {
    const { view } = await openBoard(boardOf(1, [text("a", 0)]));
    expect(view.queryByRole("group", { name: "筛选" })).toBeNull();
    rtl.cleanup();
    const mixed = await openBoard(boardOf(1, [text("a", 0), missing("x", 4)]));
    expect(mixed.view.getByRole("group", { name: "筛选" })).toBeTruthy();
  });

  test("报告默认直接阅读，收起筛选后仍显示当前时点和比较方式", async () => {
    const { view, press } = await openBoard(
      { ...boardOf(1, [viewTile]), layout_mode: "document" },
      undefined,
      { org: null, month: "2026-10", compare: "yoy", latest: false },
    );
    const toggle = view.getByRole("button", { name: "筛选与对比" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(view.getByText(/观察月 2026年10月 · 同比/)).toBeTruthy();
    await press("button", "筛选与对比");
    expect(view.getByRole("button", { name: "同比", pressed: true })).toBeTruthy();
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    await press("button", "筛选与对比");
    expect(view.queryByRole("button", { name: "同比" })).toBeNull();
    expect(view.getByText(/观察月 2026年10月 · 同比/)).toBeTruthy();
  });

  test("清空已有说明时保留同一个输入框，可以直接续写", async () => {
    const { view, press } = await openBoard({
      ...boardOf(1, [text("a", 0)]),
      layout_mode: "document",
      description: "初稿",
    });
    await press("button", "编辑");
    const body = await view.findByRole("textbox", { name: "内容（支持 Markdown）" });
    await rtl.waitFor(() => expect(document.activeElement).toBe(body));
    const field = await view.findByRole<HTMLTextAreaElement>("textbox", { name: "说明" });
    await rtl.act(async () => field.focus());
    await rtl.act(async () => {
      rtl.fireEvent.change(field, { target: { value: "" } });
    });
    expect(document.activeElement).toBe(field);
    expect(view.getByRole("textbox", { name: "说明" })).toBe(field);
    await rtl.act(async () => {
      rtl.fireEvent.change(field, { target: { value: "补充说明" } });
    });
    expect(field.value).toBe("补充说明");
  });

  test("标题选词时回车留给输入法，确认后才允许回车进入正文", async () => {
    const { view, press } = await openBoard({
      ...boardOf(1, [text("a", 0)]),
      layout_mode: "document",
    });
    await press("button", "编辑");
    const body = await view.findByRole("textbox", { name: "内容（支持 Markdown）" });
    await rtl.waitFor(() => expect(document.activeElement).toBe(body));
    const title = await view.findByRole<HTMLTextAreaElement>("textbox", { name: "标题" });
    await rtl.act(async () => {
      title.focus();
      rtl.fireEvent.compositionStart(title);
      rtl.fireEvent.change(title, { target: { value: "ren" } });
      expect(rtl.fireEvent.keyDown(title, { key: "Enter", isComposing: true })).toBe(true);
      rtl.fireEvent.change(title, { target: { value: "人" } });
      rtl.fireEvent.compositionEnd(title);
      expect(rtl.fireEvent.keyDown(title, { key: "Enter", keyCode: 229 })).toBe(true);
    });
    expect(document.activeElement).toBe(title);
    expect(title.value).toBe("人");
    await rtl.act(async () => {
      expect(rtl.fireEvent.keyDown(title, { key: "Enter" })).toBe(false);
    });
    await rtl.waitFor(() => expect(document.activeElement).toBe(body));
  });

  test("一段文字中的多个章节分别进入报告目录，普通正文和受限视图标题不泄露", async () => {
    const report = {
      ...boardOf(1, [
        {
          ...text("a", 0),
          kind: "markdown" as const,
          markdown_text: "## 总览\n\n一段正文\n\n### **人员**结构",
        },
        missing("b", 4),
      ]),
      layout_mode: "document" as const,
    };
    const { view, press } = await openBoard(report);
    await press("button", "目录");
    expect(view.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "总览",
      "人员结构",
      "不可用的视图",
    ]);
  });

  test("全部清除后焦点留在筛选栏", async () => {
    const { view, press } = await openBoard(boardOf(1, [missing("x", 0)]), undefined, {
      org: null,
      month: "2026-10",
      compare: "yoy",
      latest: false,
    });
    await press("button", "编辑");
    expect(view.getByRole("group", { name: "筛选" }).getAttribute("aria-disabled")).toBe("true");
    expect(view.getByText("2026年10月")).toBeTruthy();
    await press("button", "完成");
    view.getByRole("button", { name: "全部清除" }).focus();
    await press("button", "全部清除");
    expect(document.activeElement).toBe(view.getByRole("button", { name: "同比" }));
  });

  test("演示时保留当前观察范围、对照和版本说明，退出后继续调整原条件", async () => {
    const { view, fromMenu, pressEscape } = await openBoard(
      boardOf(1, [missing("x", 0)]),
      undefined,
      {
        org: { kind: "scoped", organizations: ["企业职能中心"] },
        month: "2026-10",
        compare: "mom",
        latest: true,
      },
    );
    await fromMenu("演示");
    expect(view.queryByRole("group", { name: "筛选" })).toBeNull();
    expect(view.getByText(/企业职能中心 · 观察月 2026年10月 · 环比/)).toBeTruthy();
    expect(view.getByText(/正在预览最新数据/)).toBeTruthy();
    await pressEscape();
    expect(view.getByRole("button", { name: "环比", pressed: true })).toBeTruthy();
    expect(view.getByRole("button", { name: "预览最新数据", pressed: true })).toBeTruthy();
  });

  test("还没保存的文字不会随关闭丢掉：先问，继续则原样保留，放弃才关闭", async () => {
    const { view, press, pressEscape, write } = await openBoard(boardOf(1, [text("a", 0)]));
    await press("button", "编辑");
    await press("button", "添加文本");
    await write("写了一半");
    await pressEscape(await view.findByRole("form"));
    expect(view.getByRole("alert").textContent).toBe("这段文字还没有保存");
    await press("button", "继续编辑");
    expect(view.getByRole("textbox", { name: "内容（支持 Markdown）" }).textContent).toBe(
      "写了一半",
    );
    await press("button", "取消");
    await press("button", "放弃修改");
    await rtl.waitFor(() => expect(view.queryByRole("form")).toBeNull());
    expect(saves).toHaveLength(0);

    // Text that matches what is stored has nothing to lose.
    await press("button", "编辑文本");
    await press("button", "取消");
    await rtl.waitFor(() => expect(view.queryByRole("form")).toBeNull());
  });

  test("原位保存失败只在正文内说明，内容还在", async () => {
    const { view, press, write } = await openBoard(boardOf(1, [text("a", 0)]));
    await press("button", "编辑");
    await press("button", "添加文本");
    await write("要保存的文字");
    refusal = new Error("服务暂时不可用");
    await press("button", "保存");
    expect(view.getAllByText("服务暂时不可用")).toHaveLength(1);
    expect(view.queryByText("保存看板失败")).toBeNull();
    expect(view.getByRole("textbox", { name: "内容（支持 Markdown）" }).textContent).toBe(
      "要保存的文字",
    );
  });

  test("归档失败说明是归档没有成功，看板还在原处", async () => {
    const left = mock(() => {});
    const { view, press, fromMenu } = await openBoard(boardOf(1, [text("a", 0)]), left);
    refusal = new Error("服务暂时不可用");
    await fromMenu("归档");
    await press("button", "归档");
    expect(view.getByText("归档看板失败")).toBeTruthy();
    expect(view.getByText("服务暂时不可用")).toBeTruthy();
    expect(left).not.toHaveBeenCalled();
  });

  const narrative = (authored?: string): BoardTileView =>
    ({
      ...text("n", 0),
      markdown_text: "上海 [增长](https://evil.example) 明显",
      ...(authored && { authored_publication_version: authored }),
    }) as BoardTileView;
  const STALE = "数据已更新，这段文字还是旧的";

  test("模型润色不凭空绑定数据日期，正文外链仍不可点击", async () => {
    const { view } = await openBoard(
      boardOf(1, [{ ...narrative(), model_authored: true } as BoardTileView]),
    );
    expect(view.getByText(/上海/)).toBeTruthy();
    expect(view.queryByText(STALE)).toBeNull();
    expect(view.queryByRole("link", { name: "增长" })).toBeNull();
  });

  test("打开的报告原地接收已保存的文字修订，下一次提案返回时不覆盖新草稿", async () => {
    const report = (revision: number, markdown_text: string): BoardView => ({
      ...boardOf(revision, [{ ...text("a", 0), markdown_text } as BoardTileView]),
      layout_mode: "document",
    });
    const { view, press, client, write } = await openBoard(report(1, "初稿"));
    await press("button", "编辑");
    const field = await view.findByRole("textbox", { name: "内容（支持 Markdown）" });
    const other = document.createElement("button");
    document.body.append(other);
    try {
      other.focus();
      stored = report(2, "已精简");
      await rtl.act(() => client.invalidateQueries());
      await rtl.waitFor(() => expect(field.textContent).toBe("已精简"));
      expect(document.activeElement).toBe(other);
      expect(view.queryByText("版本已变更")).toBeNull();
      expect(view.queryByText("未保存")).toBeNull();
      await write("继续手改");
      stored = report(3, "较新的版本");
      await rtl.act(() => client.invalidateQueries());
      await view.findByText(/未保存的修改仅保留在本页/);
      expect(field.textContent).toBe("继续手改");
      expect(saves).toHaveLength(0);
    } finally {
      other.remove();
    }
  });

  test("动态看板上依据旧数据版本写成的叙述给出提示，人工改写后不再提示", async () => {
    const { view, press, write } = await openBoard(boardOf(1, [narrative("v1"), text("b", 4)]));
    expect(view.getByText(STALE)).toBeTruthy();
    expect(view.queryByRole("link", { name: "增长" })).toBeNull();

    await press("button", "编辑文本");
    await press("button", "保存");
    expect(saves[0]!.patch.tiles[0]).not.toHaveProperty("authored_publication_version");
    expect(view.getByText(STALE)).toBeTruthy();

    await press("button", "编辑文本");
    await write("已按新数据改写");
    await press("button", "保存");
    expect(view.queryByText(STALE)).toBeNull();
  });

  test("复制看板指明每段文字抄自哪里，由服务端决定它的出处", async () => {
    const { fromMenu } = await openBoard(boardOf(1, [narrative("v1")]));
    await fromMenu("复制看板");
    expect(copied).toEqual([
      {
        kind: "markdown",
        markdown_text: "上海 [增长](https://evil.example) 明显",
        copy_of: "n",
        layout: { x: 0, y: 0, w: 12, h: 4 },
      },
    ]);
  });

  test("版本一致、人工撰写与定稿汇报中的叙述都不提示；他人的看板只提示不给编辑", async () => {
    for (const board of [
      boardOf(1, [narrative("v2")]),
      boardOf(1, [narrative()]),
      { ...boardOf(1, [narrative("v1")]), preset: "report" as const },
    ]) {
      const { view } = await openBoard(board);
      expect(view.queryByText(STALE)).toBeNull();
      rtl.cleanup();
    }
    const { view } = await openBoard({ ...boardOf(1, [narrative("v1")]), owner: "shared" });
    expect(view.getByText(STALE)).toBeTruthy();
    expect(view.queryByRole("button", { name: "编辑文本" })).toBeNull();
  });

  test("全受保护瓦片菜单隐藏「导出 CSV」，有可读数值时保留导出入口", async () => {
    const tile = {
      id: "v_suppressed",
      kind: "artifact",
      available: true,
      has_drift: false,
      artifact_id: "art_suppressed",
      artifact: { id: "art_suppressed", title: "在职人数" },
      layout: { x: 0, y: 0, w: 6, h: 8 },
    } as BoardTileView;

    tilePayload = cardOf("run_suppressed", {
      title: "在职人数",
      rows: [
        {
          org: { value: "Org A" },
          headcount: { value: null, suppressed: true },
          leave_rate: { value: null, suppressed: true },
        },
      ],
    });
    const suppressedView = await openBoard(boardOf(1, [tile]));
    await suppressedView.press("button", "卡片操作：在职人数");
    expect(suppressedView.view.queryByRole("menuitem", { name: "导出 CSV" })).toBeNull();
    rtl.cleanup();

    const emptyGroup = {
      org: { value: "Org A" },
      headcount: { value: null },
      leave_rate: { value: null },
    };
    for (const rows of [[], [emptyGroup]]) {
      const reference = comparedCardOf(`run_reference_only_${rows.length}`);
      tilePayload = {
        ...reference,
        rows,
        comparison: {
          ...reference.comparison!,
          comparable: false,
          deltas: [],
          reference_only: [{ org: { value: "Org C" }, headcount: { value: 42 } }],
        },
      };
      const referenceView = await openBoard(boardOf(1, [tile]));
      await referenceView.press("button", "卡片操作：在职人数");
      expect(referenceView.view.queryByRole("menuitem", { name: "导出 CSV" })).not.toBeNull();
      rtl.cleanup();
    }

    tilePayload = cardOf("run_readable", { title: "在职人数" });
    const readableView = await openBoard(boardOf(1, [tile]));
    await readableView.press("button", "卡片操作：在职人数");
    expect(readableView.view.queryByRole("menuitem", { name: "导出 CSV" })).not.toBeNull();
  });
});
