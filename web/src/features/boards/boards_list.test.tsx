// @vitest-environment happy-dom
import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import * as rtl from "../../../tests/query_dom";
import { useState } from "react";
import { resolve } from "node:path";
import type { BoardSummary } from "@pa/server/console-protocol";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { BoardScope } from "./board_model";

const summary = (index: number, over: Partial<BoardSummary> = {}): BoardSummary =>
  ({
    id: `b_${index}`,
    title: `看板 ${String(index).padStart(2, "0")}`,
    description: null,
    preset: "dashboard",
    visibility: "private",
    owner: "self",
    archived: false,
    has_drift: false,
    tile_count: 1,
    updated_at: `2026-11-01T00:00:${String(59 - index).padStart(2, "0")}Z`,
    ...over,
  }) as BoardSummary;

describe("看板列表", () => {
  const boardsFnPath = resolve(import.meta.dir, "../../functions/boards.ts");
  let original: Record<string, unknown>;
  let ui: typeof import("#/ui/index");
  let BoardsListPage: typeof import("./BoardsListPage").BoardsListPage;
  let CreateBoardDialog: typeof import("./BoardFormDialogs").CreateBoardDialog;
  let boards: BoardSummary[] = [];
  let refusal: Error | null = null;

  beforeAll(async () => {
    original = { ...(await import(boardsFnPath)) };
    mock.module(boardsFnPath, () => ({
      ...original,
      listBoardsFn: async ({ data }: { data: { search?: string } }) => {
        if (refusal) throw refusal;
        return boards.filter(({ title }) => title.includes(data.search ?? ""));
      },
    }));
    ui = await import("#/ui/index");
    ({ CreateBoardDialog } = await import("./BoardFormDialogs"));
    ({ BoardsListPage } = await import("./BoardsListPage"));
  });

  afterEach(() => {
    boards = [];
    refusal = null;
  });

  afterAll(() => {
    mock.module(boardsFnPath, () => original);
  });

  function PageTabs() {
    return (
      <>
        {ui.useTitlebarTabs()}
        {ui.useTitlebarActions()}
      </>
    );
  }

  async function openList(scope: BoardScope = "all") {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const onScopeChange = mock((_scope: BoardScope) => {});
    const onNavigateBoard = mock(() => {});
    function List() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <BoardsListPage
            createBoard={() => setOpen(true)}
            onNavigateBoard={onNavigateBoard}
            onScopeChange={onScopeChange}
            scope={scope}
          />
          <CreateBoardDialog open={open} onOpenChange={setOpen} onCreated={onNavigateBoard} />
        </>
      );
    }
    await rtl.act(async () =>
      rtl.render(
        <QueryClientProvider client={client}>
          <ui.TooltipProvider>
            <ui.ToastProvider>
              <ui.ShellChromeProvider>
                <PageTabs />
                <List />
              </ui.ShellChromeProvider>
            </ui.ToastProvider>
          </ui.TooltipProvider>
        </QueryClientProvider>,
      ),
    );
    const view = rtl.within(document.body);
    const press = (name: string | RegExp) =>
      rtl.act(async () => {
        rtl.fireEvent.click(view.getByRole("button", { name }));
      });
    const titles = () =>
      view.queryAllByRole("link", { name: /^看板/ }).map((link) => link.textContent);
    return { view, press, titles, onScopeChange, onNavigateBoard };
  }

  test("一块看板都没有时只给新建入口；某个范围为空时仍能换到别的范围", async () => {
    const { view } = await openList();
    expect(view.getByText("还没有看板")).toBeTruthy();
    expect(view.queryByRole("searchbox")).toBeNull();
    rtl.cleanup();

    const mine = await openList("mine");
    expect(mine.view.getByText("还没有自己的看板")).toBeTruthy();
    expect(mine.view.getByRole("radio", { name: "团队共享" })).toBeTruthy();
  });

  test("没有匹配时一步回到全部看板，搜索词一并清空", async () => {
    boards = [summary(1), summary(2)];
    const { view, press, titles } = await openList();
    const search = view.getByRole("searchbox") as HTMLInputElement;
    await rtl.act(async () => {
      rtl.fireEvent.change(search, { target: { value: "没有这个" } });
    });
    expect(await view.findByText("没有匹配的看板")).toBeTruthy();
    await press("清空搜索");
    expect(titles()).toEqual(["看板 01", "看板 02"]);
    expect(search.value).toBe("");
  });

  test("从空列表新建，取消后保留当前范围", async () => {
    const { view, press, onScopeChange, onNavigateBoard } = await openList("mine");
    await press(/^新建看板/);
    expect(view.getByRole("dialog", { name: "新建看板或报告" })).toBeTruthy();
    await press("取消");
    await rtl.waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    expect(view.getByText("还没有自己的看板")).toBeTruthy();
    expect(onScopeChange).not.toHaveBeenCalled();
    expect(onNavigateBoard).not.toHaveBeenCalled();
  });

  test("新建看板聚焦名称，空白提交后将校验提示关联到名称", async () => {
    const { view, press } = await openList();
    await press(/^新建看板/);
    const dialog = rtl.within(view.getByRole("dialog", { name: "新建看板或报告" }));
    const name = dialog.getByRole("textbox", { name: "名称" });
    expect(document.activeElement).toBe(name);
    await rtl.act(async () => {
      rtl.fireEvent.change(name, { target: { value: "   " } });
      rtl.fireEvent.click(dialog.getByRole("button", { name: "创建" }));
    });
    const error = await dialog.findByText("请填写名称");
    expect(name.getAttribute("aria-describedby")?.split(" ")).toContain(error.id);
  });

  test("新建看板选团队共享时说明文字按原文展示，仅自己时不说", async () => {
    const { view, press } = await openList();
    await press(/^新建看板/);
    const dialog = rtl.within(view.getByRole("dialog"));
    const told = () => dialog.queryByText(/文字则按原文向所有查看者展示/);
    expect(told()).toBeNull();
    await rtl.act(async () => {
      rtl.fireEvent.click(dialog.getByRole("radio", { name: "团队共享" }));
    });
    expect(told()).toBeTruthy();
    // A new board holds no text yet, so there is nothing to warn of.
    expect(dialog.queryByRole("alert")).toBeNull();
  });

  test("读取失败不说成没有看板，重试后恢复", async () => {
    refusal = new Error("服务暂时不可用");
    boards = [summary(1)];
    const { view, press, titles } = await openList();
    expect(view.getByText("服务暂时不可用")).toBeTruthy();
    expect(view.queryByText("还没有看板")).toBeNull();
    refusal = null;
    await press("重试");
    expect(titles()).toEqual(["看板 01"]);
  });

  test("已加载的看板可连续筛选，名称、更新数量与当前条件一致", async () => {
    boards = [summary(1), summary(2, { has_drift: true })];
    const { view, titles } = await openList();
    const search = view.getByRole("searchbox") as HTMLInputElement;
    const query = async (value: string) => {
      await rtl.act(async () => {
        rtl.fireEvent.change(search, { target: { value } });
      });
    };
    search.focus();
    refusal = new Error("搜索不应重复加载当前范围的看板");
    await query("01");
    expect(titles()).toEqual(["看板 01"]);
    expect(view.getByRole("button", { name: /^有更新/ }).textContent).toContain("0");
    await query("02");
    expect(titles()).toEqual(["看板 02"]);
    expect(view.getByRole("button", { name: /^有更新/ }).textContent).toContain("1");
    expect(document.activeElement).toBe(search);
  });

  test("有更新的看板在卡片上标出，并能只看这些", async () => {
    boards = [summary(1), summary(2, { has_drift: true })];
    const { view, press, titles } = await openList();
    const row = view.getByRole("link", { name: "看板 02" }).closest("li")!;
    expect(rtl.within(row).getByText("有更新")).toBeTruthy();
    await press(/^有更新/);
    expect(titles()).toEqual(["看板 02"]);
  });

  test("翻页后从新一页的开头看起", async () => {
    boards = Array.from({ length: 30 }, (_, index) => summary(index));
    const { press, titles } = await openList();
    const body = document.querySelector('[data-slot="list-scroll-body"]')!;
    body.scrollTop = 400;
    const first = titles();
    await press(/下一页/);
    expect(titles().some((title) => first.includes(title))).toBe(false);
    expect(body.scrollTop).toBe(0);
  });

  test("只有自己的看板才给归档", async () => {
    boards = [summary(1), summary(2, { owner: "shared", visibility: "shared" })];
    const { view } = await openList();
    expect(view.getAllByRole("button", { name: /^看板操作/ })).toHaveLength(1);
    expect(view.getByText("他人共享")).toBeTruthy();
  });

  test("报告默认可更新，看板也可以定稿，列表单独标注状态", async () => {
    boards = [
      summary(1, { layout_mode: "document" }),
      summary(2, { layout_mode: "grid", preset: "report" }),
    ];
    const { view } = await openList();
    const list = rtl.within(view.getByRole("list", { name: "看板列表" }));
    const report = list.getByText("分析报告").closest("li")!;
    expect(rtl.within(report).queryByText("已定稿")).toBeNull();
    expect(rtl.within(list.getByText("经营看板").closest("li")!).getByText("已定稿")).toBeTruthy();
  });

  test("封面按已知布局分别统计视图与文字，旧版摘要只提供内容总数", async () => {
    const text = { id: "t", kind: "markdown" as const, layout: { x: 0, y: 0, w: 12, h: 3 } };
    boards = [
      summary(1, {
        tile_count: 3,
        composition: [
          text,
          { id: "v1", kind: "artifact", layout: { x: 0, y: 3, w: 6, h: 6 } },
          { id: "v2", kind: "artifact", layout: { x: 6, y: 3, w: 6, h: 6 } },
        ],
      }),
      summary(2, { composition: [text] }),
      summary(3),
      summary(4, { tile_count: 0 }),
    ];
    const { view } = await openList();
    const cover = view.getByText("2 张视图 · 1 段文字").closest("li")!;
    const cells = Array.from(cover.querySelectorAll<HTMLElement>("[style*='grid-column']"));
    expect(cells.map(({ style }) => [style.gridColumn, style.gridRow])).toEqual([
      ["1 / span 12", "1 / span 3"],
      ["1 / span 6", "4 / span 6"],
      ["7 / span 6", "4 / span 6"],
    ]);
    expect(view.getByText("2 张视图 · 1 段文字")).toBeTruthy();
    expect(view.getByText("1 段文字")).toBeTruthy();
    expect(view.getByText("1 项内容")).toBeTruthy();
    expect(view.getByText("暂无内容")).toBeTruthy();
  });
});
