import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { resolve } from "node:path";
import type { BoardTileView, BoardView } from "@pa/server/console-protocol";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { installHappyDom } from "../../../tests/happy_dom";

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
  patch: { revision: number; tiles: { id?: string; kind: string }[]; clear_unavailable?: unknown };
};

describe("看板编辑", () => {
  const boardsFnPath = resolve(import.meta.dir, "../../functions/boards.ts");
  const studioFnPath = resolve(import.meta.dir, "../../functions/studio.ts");
  const originals = new Map<string, Record<string, unknown>>();
  let teardown: () => Promise<void>;
  let rtl: typeof import("@testing-library/react/pure");
  let ui: typeof import("#/ui/index");
  let BoardPage: typeof import("./BoardPage").BoardPage;
  let stored: BoardView;
  let saves: Save[] = [];

  beforeAll(async () => {
    for (const path of [boardsFnPath, studioFnPath])
      originals.set(path, { ...(await import(path)) });
    mock.module(studioFnPath, () => ({
      ...originals.get(studioFnPath),
      listSourcesFn: async () => ({
        sources: [{ id: "staff", watermark: "2026-11" }],
        publication_version: "v2",
      }),
      getOrgDirectoryFn: async () => ({ organizations: [], departments: [] }),
    }));
    mock.module(boardsFnPath, () => ({
      ...originals.get(boardsFnPath),
      getBoardFn: async () => stored,
      listBoardsFn: async () => [],
      updateBoardFn: async ({ data }: { data: Save }) => {
        saves.push(data);
        if (data.patch.revision !== stored.revision) throw new Error("看板已被更新，请刷新后重试");
        const tiles = data.patch.tiles.map((input, index) =>
          input.kind === "markdown"
            ? ({ ...input, id: input.id ?? `t_new_${index}` } as BoardTileView)
            : stored.tiles.find((tile) => tile.id === input.id)!,
        );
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
  });

  afterAll(async () => {
    for (const [path, exports] of originals) mock.module(path, () => exports);
    await teardown();
  });

  async function openBoard(board: BoardView) {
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
                  onNavigateList={() => {}}
                  onOpenArtifactInStudio={() => {}}
                  onOpenBoard={() => {}}
                  onViewportChange={() => {}}
                  viewport={{ org: null, month: null, latest: false }}
                />
              </ui.ShellChromeProvider>
            </ui.ToastProvider>
          </ui.TooltipProvider>
        </QueryClientProvider>,
      ),
    );
    const view = rtl.within(document.body);
    const press = (role: string, name: string) =>
      rtl.act(async () => {
        rtl.fireEvent.click(view.getByRole(role, { name }));
      });
    const choose = async (tile: number, item: string) => {
      const [button] = view.getAllByRole("button", { name: /^卡片操作：/ }).slice(tile);
      await rtl.act(async () => {
        rtl.fireEvent.click(button!);
      });
      await press("menuitem", item);
    };
    return { client, view, press, choose };
  }
  const ids = (save: Save) => save.patch.tiles.map((tile) => tile.id);

  test("撤销提交的是那次修改产生的修订号：无人再改时恢复原布局，已有新编辑时由服务端拒绝", async () => {
    const { view, press, choose } = await openBoard(boardOf(3, [text("a", 0), text("b", 4)]));
    await choose(0, "后移");
    expect(saves[0]!.patch.revision).toBe(3);
    expect(ids(saves[0]!)).toEqual(["b", "a"]);
    await press("button", "撤销");
    expect(saves[1]!.patch.revision).toBe(4);
    expect(ids(saves[1]!)).toEqual(["a", "b"]);
    expect(stored.revision).toBe(5);

    await choose(0, "后移");
    // Someone edits the text elsewhere, and this page already shows it.
    const edited = stored.tiles.map((tile) => ({ ...tile, markdown_text: "新的文字" }));
    stored = boardOf(stored.revision + 1, edited as BoardTileView[]);
    await press("button", "撤销");
    expect(saves[3]!.patch.revision).toBe(6);
    expect(stored.revision).toBe(7);
    expect(stored.tiles.every((tile) => "markdown_text" in tile)).toBe(true);
    expect(view.getByText("看板已被更新，请刷新后重试")).toBeTruthy();
  });

  test("移出一张不可用视图只清理它自己，其余不可用视图保留原位", async () => {
    const { choose } = await openBoard(
      boardOf(1, [text("a", 0), missing("x", 4), missing("y", 8)]),
    );
    await choose(1, "移出看板");
    expect(saves).toHaveLength(1);
    expect(saves[0]!.patch.clear_unavailable).toEqual(["x"]);
    expect(saves[0]!.patch.tiles.map((tile) => [tile.kind, tile.id])).toEqual([
      ["markdown", "a"],
      ["retain", "y"],
    ]);
  });

  test("清理不可用视图之后，撤销更早的修改不会再提交已清理的引用", async () => {
    const { press, choose } = await openBoard(
      boardOf(1, [text("a", 0), text("b", 4), missing("x", 8)]),
    );
    await choose(0, "后移");
    await press("button", "清理不可用视图");
    expect(saves[1]!.patch.clear_unavailable).toEqual(["x"]);
    await press("button", "撤销");
    expect(saves[2]!.patch.revision).toBe(2);
    expect(stored.revision).toBe(3);
    expect(stored.tiles.some((tile) => tile.id === "x")).toBe(false);
  });

  test("冻结对话框每次打开都回到另存副本与默认标题", async () => {
    const { view, press } = await openBoard(boardOf(1, [text("a", 0)]));
    const title = () => view.getByRole("textbox", { name: "副本标题" }) as HTMLInputElement;
    await press("button", "冻结为汇报");
    expect(title().value).toBe("经营总览 · 2026-11 定稿");
    await rtl.act(async () => {
      rtl.fireEvent.change(title(), { target: { value: "临时标题" } });
    });
    await press("radio", "原地冻结当前看板 · 当前看板将停止自动更新");
    expect(view.queryByRole("textbox", { name: "副本标题" })).toBeNull();
    await press("button", "取消");
    await press("button", "冻结为汇报");
    expect(title().value).toBe("经营总览 · 2026-11 定稿");
  });

  const narrative = (authored?: string): BoardTileView =>
    ({
      ...text("n", 0),
      markdown_text: "上海 [增长](https://evil.example) 明显",
      ...(authored && { authored_publication_version: authored }),
    }) as BoardTileView;
  const STALE = "此段叙述撰写于旧数据版本，对应图表已更新";

  test("动态看板上依据旧数据版本写成的叙述给出提示，人工改写后不再提示", async () => {
    const { view, press } = await openBoard(boardOf(1, [narrative("v1"), text("b", 4)]));
    expect(view.getByText(STALE)).toBeTruthy();
    expect(view.queryByRole("link", { name: "增长" })).toBeNull();

    await press("button", "编辑文本");
    await press("button", "保存");
    expect(saves[0]!.patch.tiles[0]).toMatchObject({ authored_publication_version: "v1" });
    expect(view.getByText(STALE)).toBeTruthy();

    await press("button", "编辑文本");
    await rtl.act(async () => {
      rtl.fireEvent.change(view.getByLabelText("内容（支持 Markdown）"), {
        target: { value: "已按新数据改写" },
      });
    });
    await press("button", "保存");
    expect(saves[1]!.patch.tiles[0]).not.toHaveProperty("authored_publication_version");
    expect(view.queryByText(STALE)).toBeNull();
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
});
