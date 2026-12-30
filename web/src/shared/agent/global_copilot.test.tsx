// @vitest-environment happy-dom
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { agentHarness, answered, asked, cardOf, sessionOf } from "../../../tests/agent_harness";
import type { AgentCopilot, PageContext } from "./copilot_context";

let harness: Awaited<ReturnType<typeof agentHarness>>;
let modules: typeof import("./copilot_context") &
  typeof import("./AgentWorkspace") &
  typeof import("./use_workspace_layout") &
  typeof import("#/lib/page_title");
let copilot: AgentCopilot;

beforeAll(async () => {
  harness = await agentHarness();
  modules = {
    ...(await import("./copilot_context")),
    ...(await import("./AgentWorkspace")),
    ...(await import("./use_workspace_layout")),
    ...(await import("#/lib/page_title")),
  };
});
afterEach(() => harness.reset());
afterAll(() => harness.close());

type NavRecord = { href: string; state?: import("./use_workspace_layout").WorkspaceNavState };

/** Mirrors the persistent workspace beside the route outlet. */
function Page({
  page,
  visited,
  navigated,
  href = "/boards/b1?compare=mom",
  restoreCover,
  full = false,
  workspaceWidth,
}: {
  page?: PageContext;
  visited: string[];
  navigated?: NavRecord[];
  href?: string;
  restoreCover?: boolean;
  full?: boolean;
  workspaceWidth?: number;
}) {
  copilot = modules.useAgentCopilot();
  modules.useRegisterPageContext(page);
  const layout = modules.useWorkspaceLayout(
    copilot,
    full,
    (href, state) => {
      visited.push(href);
      navigated?.push({ href, state });
    },
    href,
    restoreCover,
  );
  const bindWorkspace = (node: HTMLDivElement | null) => {
    if (node && workspaceWidth !== undefined) {
      Object.defineProperty(node, "clientWidth", { configurable: true, value: workspaceWidth });
    }
    layout.workspaceRef(workspaceWidth !== undefined ? node : null);
  };
  return (
    <div ref={bindWorkspace}>
      {layout.mounted ? (
        <modules.AgentWorkspace
          presentation={layout.presentation}
          bounds={layout.bounds}
          onToggleExpand={layout.toggleExpanded}
          onNavigate={layout.openObject}
        />
      ) : null}
    </div>
  );
}
const board: PageContext = { label: "看板「经营总览」", board_id: "b1" };

async function openDrawer(page?: PageContext) {
  const visited: string[] = [];
  const navigated: NavRecord[] = [];
  const shell = await harness.mount(<Page page={page} visited={visited} navigated={navigated} />);
  await harness.rtl.act(async () => copilot.openCopilot());
  const input = () => shell.view.getByRole("textbox", { name: "向 AI 助手提问" });
  return {
    ...shell,
    visited,
    navigated,
    input: () => input() as HTMLTextAreaElement,
    goTo: (next?: PageContext) =>
      shell.show(<Page page={next} visited={visited} navigated={navigated} />),
    send: async (message: string) => {
      await shell.type(input(), message);
      await shell.press("发送");
    },
    // happy-dom keeps no selection for a changed value, so the caret is put where typing leaves it.
    typeAt: (value: string, caret = value.length) =>
      harness.rtl.act(async () => {
        harness.rtl.fireEvent.change(input(), {
          target: { value, selectionStart: caret, selectionEnd: caret },
        });
      }),
  };
}
const receipt = (turn_id: number, session_id = "s1") =>
  ({ session_id, title: "人数", turn_id, status: "running" }) as const;

test("对话较多时可搜索，方向键从结果首项开始，切换隔离草稿", async () => {
  harness.server.sessions = Array.from({ length: 10 }, (_, i) =>
    sessionOf(`s${i}`, [asked(1, "问题"), answered(2, [])]),
  );
  const { view, press, input, type } = await openDrawer();
  await type(input(), "草稿");
  await press("新对话");
  const search = view.getByRole("searchbox", { name: "搜索对话" });
  await type(search, "s7");
  expect(view.queryByText("对话 s6")).toBeNull();
  harness.rtl.fireEvent.keyDown(search, { key: "ArrowDown" });
  expect(document.activeElement?.getAttribute("data-session")).toBe("s7");
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.click(document.activeElement!);
  });
  expect(copilot.sessionId).toBe("s7");
  expect(input().value).toBe("");
});

describe("布局与会话交接", () => {
  test("同一输入框带着指标与选区展开，切回来源后换页不会替换草稿引用", async () => {
    const metric = { label: "在职人数", unit_id: "headcount", unit_version: "2" };
    const shell = await openDrawer(metric);
    const input = shell.input();
    await shell.type(input, "这个指标怎么");
    input.setSelectionRange(2, 3);
    await shell.press("展开全屏");
    expect(shell.visited).toEqual([]);
    expect(shell.input()).toBe(input);
    await shell.press("切回右侧边栏");
    await shell.goTo(board);
    expect(shell.visited).toEqual([]);
    expect(shell.input()).toBe(input);
    expect([input.value, input.selectionStart, input.selectionEnd]).toEqual(["这个指标怎么", 2, 3]);
    expect(copilot.mentions).toEqual([
      { kind: "metric", id: "headcount", version: "2", title: "在职人数" },
    ]);
    await shell.press("引用当前页");
    expect(copilot.mentions.map((m) => m.id)).toEqual(["headcount", "b1"]);
  });

  test("全屏发起分析后切到探索自动停靠，手动关闭后换到看板与收到流式更新都保持关闭", async () => {
    const visited: string[] = [];
    const shell = await harness.mount(<Page full visited={visited} />);
    harness.server.receipt = receipt(2);
    await harness.rtl.act(async () => copilot.sendDraft("看看趋势"));
    await shell.show(<Page page={{ label: "分析", run_id: "run_a" }} visited={visited} />);
    expect(copilot.open).toBe(true);
    await harness.rtl.act(async () => copilot.closeCopilot());
    await shell.show(<Page page={board} visited={visited} />);
    const stream = harness.server.followed[0]!;
    await stream.send({ type: "text_delta", delta: "正在汇总", seq: 1 });
    expect(copilot.open).toBe(false);
    expect(copilot.tentative).toBe("正在汇总");
    expect(stream.signal?.aborted).toBe(false);
  });

  test("独立对话没有缩小或停靠操作，离开空白页时不打开侧栏", async () => {
    const visited: string[] = [];
    const shell = await harness.mount(<Page full visited={visited} />);
    expect(
      shell.view.queryByRole("button", { name: /在看板旁打开|切回右侧边栏|展开全屏/ }),
    ).toBeNull();
    await shell.show(<Page page={board} visited={visited} />);
    expect(copilot.open).toBe(false);
    expect(visited).toEqual([]);
  });

  test("空白侧栏临时放大后 Esc 原位还原，保持同一对话", async () => {
    const shell = await openDrawer();
    const input = shell.input();
    await shell.press("展开全屏");
    await harness.rtl.act(async () => void harness.rtl.fireEvent.keyDown(input, { key: "Escape" }));
    expect(shell.input()).toBe(input);
    expect(copilot.open).toBe(true);
    expect(shell.visited).toEqual([]);
    expect(shell.view.getByRole("button", { name: "展开全屏" })).toBeTruthy();
  });

  test("离开新对话后收到回执只接续边栏，地址指定的历史会话独立保留文字和引用", async () => {
    const changes: unknown[] = [];
    const visited: string[] = [];
    const pending = Promise.withResolvers<ReturnType<typeof receipt>>();
    harness.server.receipt = pending.promise;
    const shell = await harness.mount(<Page full visited={visited} />, true, {
      chatId: null,
      onChatChange: (...args) => changes.push(args),
    });
    await harness.rtl.act(async () => copilot.sendDraft("人数"));
    await shell.show(<Page page={board} visited={visited} />, {});
    expect(copilot.open).toBe(true);
    await harness.rtl.act(async () => pending.resolve(receipt(2)));
    expect(changes).toEqual([]);
    expect(copilot.sessionId).toBe("s1");
    await shell.press("引用当前页");
    await shell.type(shell.view.getByRole("textbox"), "下一问");
    const history = (chatId: string) => shell.show(<Page full visited={visited} />, { chatId });
    await history("s2");
    expect(copilot.sessionId).toBe("s2");
    expect(copilot.mentions).toEqual([]);
    expect(copilot.draft).toBe("");
    await history("s1");
    expect(copilot.draft).toBe("下一问");
    expect(copilot.mentions.map((m) => m.id)).toEqual(["b1"]);
  });

  for (const timing of ["点击前", "等待离开确认时", "导航完成后"] as const) {
    test(`从侧栏继续对话，首轮回执在${timing}到达，都进入同一会话`, async () => {
      const shell = await openDrawer(board);
      const changes: unknown[] = [];
      const pending = Promise.withResolvers<ReturnType<typeof receipt>>();
      harness.server.receipt = pending.promise;
      await shell.send("人数");
      const accept = () => harness.rtl.act(async () => pending.resolve(receipt(2)));
      if (timing === "点击前") await accept();
      const target = {
        chatId: copilot.sessionId ?? null,
        continueChat: copilot.sessionId ? undefined : copilot.slotKey,
      };
      if (timing === "等待离开确认时") await accept();
      await shell.show(<Page full visited={[]} />, {
        ...target,
        onChatChange: (...args) => changes.push(args),
      });
      if (timing === "导航完成后") {
        expect(copilot.asking).toBe("人数");
        await accept();
      }
      expect(copilot.sessionId).toBe("s1");
      expect(copilot.isRunningHere).toBe(true);
      expect(changes).toEqual(timing === "点击前" ? [] : [["s1", true]]);
      await shell.show(<Page full visited={[]} />, { chatId: "s1" });
      await shell.show(<Page page={board} visited={[]} />, {});
      await shell.show(<Page full visited={[]} />, { chatId: "s1" });
      expect(copilot.isRunningHere).toBe(true);
      expect(harness.server.followed).toHaveLength(1);
      await shell.show(<Page full visited={[]} />, { chatId: null });
      expect(copilot.sessionId).toBeUndefined();
      expect(copilot.isRunningHere).toBe(false);
      expect(copilot.slotKey).not.toBe(target.continueChat);
    });
  }

  test("继续对话后切到历史会话，迟到的首轮回执不能夺回选择", async () => {
    const shell = await openDrawer(board);
    const pending = Promise.withResolvers<ReturnType<typeof receipt>>();
    const changes: unknown[] = [];
    harness.server.receipt = pending.promise;
    await shell.send("人数");
    const continueChat = copilot.slotKey;
    const full = <Page full visited={[]} />;
    await shell.show(full, { chatId: null, continueChat });
    await shell.show(full, { chatId: "s2", onChatChange: (...args) => changes.push(args) });
    await harness.rtl.act(async () => pending.resolve(receipt(2)));
    expect(copilot.sessionId).toBe("s2");
    expect(copilot.runningSessionId).toBe("s1");
    expect(changes).toEqual([]);
  });

  test("刷新后过期的临时标识无法选中对话，正式地址仍可还原", async () => {
    const first = await openDrawer(board);
    const continueChat = copilot.slotKey;
    await first.unmount();
    const full = <Page full visited={[]} />;
    const shell = await harness.mount(full, true, { chatId: null, continueChat });
    expect(copilot.slotKey).not.toBe(continueChat);
    expect(copilot.sessionId).toBeUndefined();
    await shell.show(full, { chatId: "s1" });
    expect(copilot.sessionId).toBe("s1");
  });

  test("已另开对话的本地地址不能带回上一个成功的会话", async () => {
    const shell = await openDrawer(board);
    const old = copilot.slotKey;
    harness.server.receipt = receipt(2);
    await shell.send("人数");
    expect(copilot.sessionId).toBe("s1");
    await shell.press("新建对话");
    await shell.type(shell.input(), "新问题");
    await shell.show(<Page full visited={[]} />, { chatId: null, continueChat: old });
    expect(copilot.sessionId).toBeUndefined();
    expect(copilot.draft).toBe("新问题");
    expect(copilot.slotKey).not.toBe(old);
  });

  test("重复新建不会丢失未发送的文字和引用", async () => {
    const shell = await harness.mount(<Page full visited={[]} />, true, { chatId: null });
    await harness.rtl.act(async () => {
      copilot.setDraft("待核对的人数");
      copilot.addMention({ kind: "card", id: "run1", title: "人数" });
    });
    const key = copilot.slotKey;
    await shell.press("新建对话");
    expect(copilot.slotKey).toBe(key);
    expect(copilot.draft).toBe("待核对的人数");
    expect(copilot.mentions.map((m) => m.title)).toContain("人数");
  });

  test("新对话首轮回执只接管发起请求的本地草稿槽", async () => {
    const changes: unknown[] = [];
    const pending = Promise.withResolvers<ReturnType<typeof receipt>>();
    harness.server.receipt = pending.promise;
    const shell = await harness.mount(<Page full visited={[]} />, true, {
      chatId: null,
      onChatChange: (...args) => changes.push(args),
    });
    await harness.rtl.act(async () => copilot.sendDraft("问题一"));
    await shell.press("新建对话");
    await shell.press("新建对话");
    await harness.rtl.act(async () => copilot.setDraft("问题三"));
    await harness.rtl.act(async () => pending.resolve(receipt(2)));
    expect(copilot.sessionId).toBeUndefined();
    expect(copilot.draft).toBe("问题三");
    expect(copilot.runningSessionId).toBe("s1");
    expect(changes).toEqual([]);
  });

  test("全屏会话同步浏览器标题", async () => {
    harness.server.sessions = [sessionOf("s1", [asked(1, "人数"), answered(2, [])])];
    document.title = "AI 助手 · PA Studio";
    await harness.mount(<Page full visited={[]} />, true, { chatId: "s1" });
    expect(document.title).toBe("对话 s1 · PA Studio");
  });

  test("临时放大期间收到首轮回执，恢复后继续当前会话且没有导航", async () => {
    const pending = Promise.withResolvers<ReturnType<typeof receipt>>();
    harness.server.receipt = pending.promise;
    const shell = await openDrawer(board);
    await shell.send("看趋势");
    await shell.press("展开全屏");
    await harness.rtl.act(async () => pending.resolve(receipt(2)));
    expect(copilot.sessionId).toBe("s1");
    await shell.press("切回右侧边栏");
    expect(copilot.sessionId).toBe("s1");
    expect(shell.visited).toEqual([]);
  });

  test("窄屏打开对象只在导航提交后收起，明确返回时恢复", async () => {
    const shell = await openDrawer(board);
    // Narrow screen: click openObject, blocker cancels -> sidebar stays open.
    harness.server.sessions = [sessionOf("s1", [asked(1, "人数"), answered(2, [cardOf("run_a")])])];
    await shell.show(
      <Page
        page={board}
        visited={shell.visited}
        navigated={shell.navigated}
        workspaceWidth={390}
      />,
    );
    await harness.rtl.act(async () => {
      copilot.showSidebar(true);
      copilot.selectSession("s1");
    });
    await shell.press("在探索中打开");
    expect(copilot.open).toBe(true);
    // Once navigation commits on narrow viewport, overlay hides to reveal the opened chart.
    const objNav = shell.navigated.at(-1)?.state;
    expect(objNav?.exploreOrigin).toEqual({
      kind: "page",
      href: "/boards/b1?compare=mom",
      fromCover: true,
    });
    await shell.show(
      <Page
        page={{ label: "卡片", run_id: "run_a" }}
        visited={shell.visited}
        navigated={shell.navigated}
        href="/explore?run=run_a"
        workspaceWidth={390}
      />,
    );
    expect(copilot.open).toBe(false);
    await shell.show(
      <Page page={board} visited={shell.visited} workspaceWidth={390} restoreCover />,
    );
    expect(copilot.open).toBe(true);
  });

  test("新对话未发送草稿与首轮失败状态在切到历史会话并返回 /chat 后均可找回", async () => {
    harness.server.sessions = [sessionOf("s1", [asked(1, "旧问"), answered(2, [])])];
    const shell = await harness.mount(<Page full visited={[]} />, true, { chatId: null });
    await shell.type(shell.view.getByRole("textbox"), "未发送问题");
    await harness.rtl.act(async () =>
      copilot.addMention({ kind: "metric", id: "headcount", title: "在职人数" }),
    );
    await shell.show(<Page full visited={[]} />, { chatId: "s1" });
    expect(copilot.draft).toBe("");
    await shell.show(<Page full visited={[]} />, { chatId: null });
    expect(copilot.draft).toBe("未发送问题");
    expect(copilot.mentions.map((m) => m.id)).toEqual(["headcount"]);

    // First-turn failure while away from /chat also recovers on return.
    const failed = Promise.withResolvers<ReturnType<typeof receipt>>();
    harness.server.receipt = failed.promise;
    await harness.rtl.act(async () => copilot.sendDraft());
    await shell.show(<Page full visited={[]} />, { chatId: "s1" });
    await harness.rtl.act(async () => failed.reject(new Error("网络波动")));
    await shell.show(<Page full visited={[]} />, { chatId: null });
    expect(copilot.draft).toBe("未发送问题");
    expect(copilot.failure).toContain("网络波动");
  });

  test("同名会话标题切到看板时保留看板标题，不会被清理逻辑还原为 AI 助手", async () => {
    function RouteTitled({ route, override }: { route: string; override?: string }) {
      modules.useRoutePageTitle(route);
      modules.usePageTitle(override);
      return null;
    }
    const shell = await harness.mount(<RouteTitled route="AI 助手" override="看板" />);
    expect(document.title).toBe("看板 · PA Studio");
    await shell.show(<RouteTitled route="看板" override={undefined} />);
    expect(document.title).toBe("看板 · PA Studio");
  });
});

describe("引用正在编辑的报告", () => {
  test("直接修改只随当前引用发送，离开页面、切换对话或重新引用不会恢复授权", async () => {
    const current = { ...board, editRevision: 3 };
    const shell = await openDrawer(current);
    const direct = () => shell.view.getByRole("button", { name: "直接修改" });
    const enabled = () => direct().getAttribute("aria-pressed");
    expect(enabled()).toBe("false");
    await shell.press("直接修改");
    expect(enabled()).toBe("true");
    await shell.goTo({ ...board, board_id: "b2", editRevision: 1 });
    expect(shell.view.queryByRole("button", { name: "直接修改" })).toBeNull();
    await shell.goTo(current);
    expect(enabled()).toBe("false");
    await shell.press("直接修改");
    await harness.rtl.act(async () => copilot.removeMention(copilot.mentions[0]!));
    await shell.press("引用当前页");
    expect(enabled()).toBe("false");
    await shell.press("直接修改");
    harness.server.receipt = receipt(2);
    await shell.send("改第二段");
    expect(harness.server.started[0]?.direct_edit).toEqual({ board_id: "b1", revision: 3 });
    expect(enabled()).toBe("true");
    await harness.rtl.act(async () => copilot.selectSession(undefined));
    await harness.rtl.act(async () => copilot.selectSession("s1"));
    expect(enabled()).toBe("false");
  });

  test("只引用报告或关闭直接修改后，发送不会授权写入", async () => {
    const shell = await openDrawer({ ...board, editRevision: 3 });
    await shell.press("直接修改");
    await shell.press("直接修改");
    harness.server.receipt = receipt(2);
    await shell.send("直接改吧");
    expect(harness.server.started[0]).not.toHaveProperty("direct_edit");
  });
  test("先等保存完成，再让助手读取当前页", async () => {
    const saving = Promise.withResolvers<boolean>();
    const shell = await openDrawer({ ...board, saveDraft: () => saving.promise });
    harness.server.receipt = receipt(2);
    await shell.send("精简月报第二段");
    expect(harness.server.started).toHaveLength(0);
    await harness.rtl.act(async () => saving.resolve(true));
    expect(harness.server.started).toHaveLength(1);
    expect(harness.server.started[0]?.context?.mentions).toEqual([{ kind: "board", id: "b1" }]);
  });

  test("保存失败保留问题和引用，移除引用后可独立提问", async () => {
    const shell = await openDrawer({ ...board, saveDraft: async () => false });
    harness.server.receipt = receipt(2);
    await shell.send("精简月报第二段");
    expect(harness.server.started).toHaveLength(0);
    expect(copilot.failure).toContain("问题未发送");
    expect(shell.input().value).toBe("精简月报第二段");
    expect(copilot.mentions[0]?.id).toBe("b1");
    await harness.rtl.act(async () => copilot.removeMention(copilot.mentions[0]!));
    await shell.send("公司人数");
    expect(harness.server.started).toHaveLength(1);
  });
});

describe("后台轮次", () => {
  test("结果先到时保留查看入口，下一步查询与正文生成依次接替进度", async () => {
    harness.server.receipt = receipt(2);
    const { view, send } = await openDrawer(board);
    await send("上海有多少人");
    const [turn] = harness.server.followed;
    await turn!.send({ type: "turn_state", turn_id: 2, status: "running", seq: 1 });
    await turn!.send({
      type: "card_ref",
      run_id: "run_a",
      title: "人数",
      row_count: 1,
      trust_badge: "certified",
      seq: 2,
    });
    expect(view.getByText("正在分析结果")).toBeTruthy();
    const preview = view.getByRole("button", { name: "查看 1 张卡片" });
    const call = { call_id: "c1", tool: "query", title: "查询数据" };
    await turn!.send({ type: "tool_status", ...call, status: "running", seq: 3 });
    expect(view.getByRole("button", { name: "正在查询数据" })).toBeTruthy();
    await turn!.send({ type: "tool_status", ...call, status: "succeeded", seq: 4 });
    expect(view.getByRole("button", { name: "正在分析结果" })).toBeTruthy();
    await turn!.send({ type: "text_delta", delta: "上海有", seq: 5 });
    expect(view.getByRole("button", { name: "正在生成" })).toBeTruthy();
    expect(view.getByRole("button", { name: "查看 1 张卡片" }) === preview).toBe(true);
  });

  test("换页不打断正在进行的一轮，收起再打开仍接着显示", async () => {
    harness.server.receipt = receipt(2);
    const { view, send, goTo } = await openDrawer(board);
    await send("上海有多少人");
    const [turn] = harness.server.followed;
    await turn!.send({ type: "turn_state", turn_id: 2, status: "running", seq: 1 });
    expect(copilot.isRunning).toBe(true);

    await goTo({ label: "指标「在职人数」", unit_id: "headcount" });
    await harness.rtl.act(async () => copilot.closeCopilot());
    expect(turn!.signal?.aborted).toBe(false);
    await turn!.send({ type: "text_delta", delta: "正在汇总", seq: 2 });
    await harness.rtl.act(async () => copilot.openCopilot());
    expect(view.getByText("正在汇总")).toBeTruthy();

    harness.server.sessions = [
      sessionOf("s1", [asked(1, "上海有多少人"), answered(2, [cardOf("run_a")])]),
    ];
    await turn!.send({ type: "turn_state", turn_id: 2, status: "completed", seq: 3 });
    expect(view.getByText("正在汇总")).toBeTruthy();
    await turn!.send({ type: "snapshot", turn: answered(2, [cardOf("run_a")]), seq: 4 });
    expect(view.queryByText("正在汇总")).toBeNull();
    await turn!.end();
    expect(copilot.isRunning).toBe(false);
    expect(view.getByRole("region", { name: "卡片 · 卡片 run_a" })).toBeTruthy();
    expect(view.getAllByText("上海有多少人")).toHaveLength(1);
    expect(harness.server.followed).toHaveLength(1);
  });

  test("停止生成只通知服务端，已有内容由快照保留", async () => {
    harness.server.receipt = receipt(2);
    const { view, send, press } = await openDrawer();
    await send("上海有多少人");
    await press("停止生成");
    expect(harness.server.cancelled).toEqual([2]);
    expect(harness.server.followed[0]!.signal?.aborted).toBe(false);
    expect((view.getByRole("textbox") as HTMLTextAreaElement).value).toBe("");
  });

  test("提问没有送达时交还原文与上下文；再次发送使用新的幂等键", async () => {
    harness.server.receipt = new Error("服务繁忙");
    const { view, send, input } = await openDrawer();
    const metric = { kind: "metric", id: "headcount", title: "在职人数" } as const;
    await harness.rtl.act(async () => {
      for (const mention of [metric, { ...metric, version: "1" }, metric])
        copilot.addMention(mention);
    });
    expect(view.getByText("在职人数 v1")).toBeTruthy();
    await send("上海有多少人");
    expect(view.getByRole("alert").textContent).toContain("服务繁忙");
    expect(input().value).toBe("上海有多少人");
    expect(copilot.mentions).toHaveLength(2);
    harness.server.receipt = receipt(2);
    await harness.rtl.act(async () => copilot.sendDraft());
    const [first, second] = harness.server.started;
    expect(second!.context?.mentions).toEqual([
      { kind: "metric", id: "headcount" },
      { kind: "metric", id: "headcount", version: "1" },
    ]);
    expect(first!.idempotency_key).not.toBe(second!.idempotency_key);
    expect(copilot.mentions).toEqual([]);
  });

  test("连接彻底断开时说明原因，并可手动重新跟随", async () => {
    harness.server.receipt = receipt(2);
    const { view, send, press } = await openDrawer();
    await send("上海有多少人");
    harness.server.sessions = [
      sessionOf("s1", [asked(1, "上海有多少人"), { ...answered(2, []), status: "running" }]),
    ];
    await harness.server.followed[0]!.fail(new Error("与 AI 助手的连接已中断"));
    expect(view.getByRole("alert").textContent).toContain("连接已中断");
    expect(harness.server.followed).toHaveLength(1);
    await press("重新连接");
    expect(harness.server.followed.map((f) => f.turnId)).toEqual([2, 2]);
    expect(view.queryByRole("alert")).toBeNull();
  });

  test("打开仍在生成的对话即接上；另一段对话生成期间不能提问，但可前往查看", async () => {
    harness.server.sessions = [
      sessionOf("s1", [asked(1, "一"), { ...answered(2, []), status: "running" }]),
      sessionOf("s2", [asked(3, "二"), answered(4, [])]),
    ];
    const { view, press, type, input } = await openDrawer();
    await harness.rtl.act(async () => copilot.selectSession("s1"));
    expect(harness.server.followed.map((f) => f.turnId)).toEqual([2]);
    await harness.rtl.act(async () => copilot.selectSession("s2"));
    expect(harness.server.followed[0]!.signal?.aborted).toBe(false);
    await type(input(), "三");
    expect((view.getByRole("button", { name: "发送" }) as HTMLButtonElement).disabled).toBe(true);
    await press("前往查看");
    expect(copilot.sessionId).toBe("s1");
    expect(copilot.isRunningHere).toBe(true);
  });
});

describe("提问的上下文", () => {
  test("点开场问题不覆盖已写草稿，继续输入仍在同一个编辑框", async () => {
    harness.server.receipt = receipt(2);
    const { input, type, press } = await openDrawer(board);
    const composer = input();
    await type(composer, "正在写的问题");
    const question = "这个看板现在说明了什么？";
    await press(question);
    expect(harness.server.started).toMatchObject([{ message: question }]);
    expect(input()).toBe(composer);
    expect(document.activeElement).toBe(composer);
    expect(composer.value).toBe("正在写的问题");
  });

  test("输入法提交中文的 Enter 与 Shift+Enter 不发送", async () => {
    harness.server.receipt = receipt(2);
    const { input, type } = await openDrawer();
    await type(input(), "在职人数");
    const enter = (options: KeyboardEventInit) =>
      harness.rtl.act(async () => {
        harness.rtl.fireEvent.keyDown(input(), { key: "Enter", ...options });
      });
    await enter({ isComposing: true });
    await enter({ shiftKey: true });
    expect(harness.server.started).toHaveLength(0);
    expect(input().value).toBe("在职人数");
    await enter({});
    expect(harness.server.started).toHaveLength(1);
  });

  test("在句中 @ 引用后光标回到原处，移除引用后可直接续写", async () => {
    harness.server.answers.listCertifiedUnitsFn = () => [{ id: "headcount", title: "在职人数" }];
    const { view, typeAt, input, click, press } = await openDrawer();
    await typeAt("对比 上海", 3);
    await typeAt("对比 @上海", 4);
    await click(await view.findByRole("option", { name: "在职人数" }));
    expect(input().value).toBe("对比 上海");
    expect(input().selectionStart).toBe(3);
    expect(input().selectionEnd).toBe(3);
    await press("移除引用：在职人数");
    expect(document.activeElement).toBe(input());
  });

  test("引用已满时保留输入的 @，移除一项后可继续引用", async () => {
    const { view, input, typeAt, press } = await openDrawer();
    await harness.rtl.act(async () => {
      for (let i = 0; i < modules.MAX_MENTIONS; i++)
        copilot.addMention({ kind: "metric", id: String(i), title: `指标 ${i}` });
    });
    expect(view.getByText("最多引用 10 项")).toBeTruthy();
    await typeAt("@");
    expect(input().value).toBe("@");
    expect(view.queryByRole("combobox")).toBeNull();
    await press("移除引用：指标 0");
    expect(view.queryByText("最多引用 10 项")).toBeNull();
    await press("引用");
    expect(await view.findByRole("combobox")).toBeTruthy();
  });

  test("开场的问题针对当前页面；移除页面后改为通用问题", async () => {
    const { view, press } = await openDrawer(board);
    expect(view.getByRole("heading").textContent).toBe("分析这个看板");
    await press("移除引用：看板「经营总览」");
    expect(view.getByRole("heading").textContent).toBe("今天想分析什么？");
  });

  test("多项引用不预设相同口径，移除后回到对应对象的提问", async () => {
    const { view, press } = await openDrawer(board);
    await harness.rtl.act(async () =>
      copilot.addMention({ kind: "view", id: "v1", title: "在职概览" }),
    );
    expect(view.getByRole("heading").textContent).toBe("一起看这 2 项引用");
    expect(view.getByText("哪些口径需要先核对？")).toBeTruthy();
    await press("移除引用：看板「经营总览」");
    expect(view.getByRole("heading").textContent).toBe("解读这个视图");
  });

  test("带着卡片开场时问的是这张卡片，点选的问题连同卡片一起送出", async () => {
    harness.server.receipt = receipt(2);
    const { view, press } = await openDrawer();
    await harness.rtl.act(async () =>
      copilot.addMention({ kind: "card", id: "run_a", title: "卡片 A" }),
    );
    expect(view.getByRole("heading").textContent).toBe("解读这张卡片");
    await press("这张卡片说明了什么？");
    expect(harness.server.started).toMatchObject([
      { message: "这张卡片说明了什么？", context: { cards: ["run_a"] } },
    ]);
    expect(copilot.mentions).toEqual([]);
  });

  test("停止后可以改了问题再问", async () => {
    harness.server.sessions = [
      sessionOf("s1", [asked(1, "上海有多少人"), { ...answered(2, []), status: "cancelled" }]),
    ];
    const { press, input } = await openDrawer();
    await harness.rtl.act(async () => copilot.selectSession("s1"));
    await press("修改问题");
    expect(input().value).toBe("上海有多少人");
    expect(document.activeElement).toBe(input());
    expect(harness.server.started).toEqual([]);
  });

  test("没有得到回答的一轮可以重试，仍针对当时的卡片与引用", async () => {
    harness.server.receipt = receipt(2);
    const { press, send, goTo } = await openDrawer({ run_id: "run_a", label: "原始卡片" });
    const mention = { kind: "metric", id: "headcount", title: "在职人数" } as const;
    await harness.rtl.act(async () => copilot.addMention(mention));
    await send("上海有多少人");
    const broken = {
      ...answered(2, []),

      status: "failed" as const,
      error: { code: "PROVIDER_ERROR", message: "AI 服务暂时不可用" },
    };
    harness.server.sessions = [sessionOf("s1", [asked(1, "上海有多少人"), broken])];
    const [turn] = harness.server.followed;
    await turn!.send(
      { type: "turn_state", turn_id: 2, status: "failed", seq: 1 },
      { type: "snapshot", turn: broken, seq: 2 },
    );
    await turn!.end();
    harness.server.receipt = receipt(4);
    await goTo(board);
    await press("引用当前页");
    await press("重试");
    expect(copilot.mentions.map((m) => m.id)).toEqual(["b1"]);
    const [first, again] = harness.server.started;
    expect(again).toMatchObject({ session_id: "s1", message: "上海有多少人" });
    expect(first!.context?.cards).toEqual(["run_a"]);
    expect(again!.context).toEqual(first!.context);
    expect(again!.idempotency_key).not.toBe(first!.idempotency_key);
  });

  test("自动引用跟随同一分析重算，写过草稿后保留引用，可并列引用同名结果", async () => {
    const base = { label: "卡片「在职人数」", source: Symbol() };
    const { goTo, input, type, press, view, send } = await openDrawer({
      ...base,
      run_id: "oct",
      detail: "10 月",
    });
    await goTo({ ...base, run_id: "nov", detail: "11 月" });
    expect(copilot.mentions.map((m) => m.id)).toEqual(["nov"]);
    await type(input(), "为什么");
    await goTo({ ...base, run_id: "dec", detail: "12 月" });
    expect(input().value).toBe("为什么");
    expect(copilot.mentions.map((m) => m.id)).toEqual(["nov"]);
    await press("引用当前页");
    expect(view.getByText("11 月 · 卡片「在职人数」")).toBeTruthy();
    expect(view.getByText("12 月 · 卡片「在职人数」")).toBeTruthy();
    harness.server.receipt = receipt(2);
    await send("为什么两个月的人数不同");
    expect(harness.server.started[0]!.context).toEqual({ cards: ["nov", "dec"] });
  });

  test("换卡不替换引用，主动选取的卡片也不随之后重算改变", async () => {
    const base = { label: "卡片「在职人数」", source: Symbol() };
    const { goTo, press } = await openDrawer({ ...base, source: Symbol(), run_id: "old" });
    await goTo({ ...base, run_id: "new" });
    expect(copilot.mentions.map((m) => m.id)).toEqual(["old"]);
    await press("移除引用：引用 1 · 卡片「在职人数」");
    await press("引用当前页");
    await goTo({ ...base, run_id: "edited" });
    expect(copilot.mentions.map((m) => m.id)).toEqual(["new"]);
  });

  test("移除后重新打开页面保持移除，换页后可主动引用", async () => {
    harness.server.receipt = receipt(2);
    const { view, goTo, press, send } = await openDrawer(board);
    expect(view.getByText("看板「经营总览」")).toBeTruthy();
    await press("移除引用：看板「经营总览」");
    await harness.rtl.act(async () => copilot.closeCopilot());
    await harness.rtl.act(async () => copilot.openCopilot());
    expect(copilot.mentions).toEqual([]);
    await press("引用当前页");
    await press("移除引用：看板「经营总览」");
    await goTo({ label: "指标「在职人数」", unit_id: "headcount" });
    expect(copilot.mentions).toEqual([]);
    await press("引用当前页");
    await send("怎么算的");
    expect(harness.server.started[0]!.context).toEqual({
      mentions: [{ kind: "metric", id: "headcount" }],
    });
  });

  test("同版指标只附显式引用，移除后不自动附回页面，异版仍可比较", async () => {
    harness.server.receipt = receipt(2);
    harness.server.answers.listCertifiedUnitsFn = () => [
      { id: "headcount", title: "在职人数", version: "2" },
    ];
    const { view, press, send } = await openDrawer({
      label: "指标「在职人数」",
      unit_id: "headcount",
      unit_version: "2",
    });
    const metric = { kind: "metric", id: "headcount", title: "在职人数", version: "2" } as const;
    await harness.rtl.act(async () => copilot.addMention(metric));
    expect(copilot.mentions).toHaveLength(1);
    expect(view.queryByText("指标「在职人数」 v2")).toBeNull();
    await press("移除引用：指标「在职人数」");
    expect(copilot.mentions).toEqual([]);
    await harness.rtl.act(async () => copilot.addMention({ ...metric, version: "1" }));
    await press("引用当前页");
    expect(view.queryByText("引用当前页")).toBeNull();
    expect(view.getByText("在职人数 v1")).toBeTruthy();
    await send("版本差异");
    expect(harness.server.started[0]!.context).toEqual({
      mentions: [
        { kind: "metric", id: "headcount", version: "1" },
        { kind: "metric", id: "headcount", version: "2" },
      ],
    });
  });

  test("移除引用：看板「经营总览」后提问不带任何页面信息", async () => {
    harness.server.receipt = receipt(2);
    const { press, send } = await openDrawer(board);
    await press("移除引用：看板「经营总览」");
    await send("你好");
    expect(harness.server.started[0]).not.toHaveProperty("context");
  });

  test("输入 @ 打开引用列表，选中后去掉 @ 并加上可移除的标签", async () => {
    harness.server.answers.listCertifiedUnitsFn = () => [{ id: "headcount", title: "在职人数" }];
    harness.server.answers.listBoardsFn = () => [
      { id: "b1", title: "经营总览", archived: false },
      { id: "b2", title: "旧看板", archived: true },
    ];
    const { view, input, typeAt, press } = await openDrawer();
    await typeAt("对比 ");
    await typeAt("对比 @");
    const options = await view.findAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual(["在职人数", "经营总览"]);
    expect(view.getAllByRole("group").map((g) => g.firstElementChild?.textContent)).toEqual([
      "官方指标",
      "看板",
    ]);
    await harness.rtl.act(async () => void harness.rtl.fireEvent.click(options[0]!));
    expect(input().value).toBe("对比 ");
    expect(copilot.mentions).toEqual([{ kind: "metric", id: "headcount", title: "在职人数" }]);
    await press("移除引用：在职人数");
    expect(copilot.mentions).toEqual([]);
  });
});

describe("抽屉", () => {
  test("从对话打开探索只传运行，原位放大不改地址", async () => {
    harness.server.sessions = [sessionOf("s1", [asked(1, "人数"), answered(2, [cardOf("run_a")])])];
    const { press, visited } = await openDrawer();
    await harness.rtl.act(async () => copilot.selectSession("s1"));
    await press("在探索中打开");
    expect(copilot.open).toBe(true);
    await press("展开全屏");
    expect(visited).toEqual(["/explore?run=run_a"]);
  });

  test("打开即可输入，Esc 收起；从弹出层冒泡来的按键不收起", async () => {
    const { input, view, press } = await openDrawer();
    expect(document.activeElement).toBe(input());
    await press("引用");
    const search = await view.findByRole("combobox", { name: "搜索要引用的对象" });
    await harness.rtl.act(
      async () => void harness.rtl.fireEvent.keyDown(search, { key: "Escape" }),
    );
    expect(copilot.open).toBe(true);
    await harness.rtl.act(
      async () => void harness.rtl.fireEvent.keyDown(input(), { key: "Escape" }),
    );
    expect(copilot.open).toBe(false);
  });

  test("输入框聚焦时拖动调整宽度按 Esc 只取消拖动，不关闭助手", async () => {
    const { input, view } = await openDrawer();
    const edge = view.getByRole("separator", { name: "调整 AI 助手宽度" });
    edge.setPointerCapture = () => {};
    input().focus();
    await harness.rtl.act(async () => {
      harness.rtl.fireEvent.pointerDown(edge, { button: 0, clientX: 500, pointerId: 1 });
      harness.rtl.fireEvent.pointerMove(edge, { clientX: 450, pointerId: 1 });
    });
    await harness.rtl.act(async () => {
      harness.rtl.fireEvent.keyDown(input(), { key: "Escape" });
    });
    expect(copilot.open).toBe(true);
    expect(edge.hasAttribute("data-resizing")).toBe(false);
  });

  test("触屏上不自动弹出键盘，发送后收起，只有要改问题时才打开", async () => {
    const media = window.matchMedia;
    window.matchMedia = (query) => ({
      ...media.call(window, query),
      matches: /coarse/.test(query),
    });
    try {
      harness.server.sessions = [
        sessionOf("s1", [asked(1, "人数"), { ...answered(2, []), status: "cancelled" }]),
      ];
      const drawer = await openDrawer(board);
      expect(document.activeElement).not.toBe(drawer.input());
      await drawer.type(drawer.input(), "看看在职人数");
      drawer.input().focus();
      await harness.rtl.act(async () => {
        harness.rtl.fireEvent.keyDown(drawer.input(), { key: "Enter" });
      });
      expect(document.activeElement).not.toBe(drawer.input());
      await harness.rtl.act(async () => copilot.selectSession("s1"));
      await drawer.press("修改问题");
      expect(document.activeElement).toBe(drawer.input());
    } finally {
      window.matchMedia = media;
    }
  });

  test("删除当前对话须确认，之后回到新对话", async () => {
    harness.server.sessions = [sessionOf("s1", [asked(1, "人数"), answered(2, [])])];
    const { press, view } = await openDrawer();
    await harness.rtl.act(async () => copilot.selectSession("s1"));
    await press("对话 s1");
    await press("删除对话：对话 s1");
    expect(view.getByRole("alertdialog").textContent).toContain("「对话 s1」的问答记录将永久删除");
    await press("删除");
    expect(harness.called("deleteAgentSessionFn")).toEqual([{ id: "s1" }]);
    expect(copilot.sessionId).toBeUndefined();
    expect(view.queryByText("人数")).toBeNull();
  });

  test("已锁定或无权（403）会话重取失败时，绝不重新展示本地流式旧回答", async () => {
    harness.server.receipt = receipt(2);
    const { client, view, send } = await openDrawer();
    await send("上海有多少人");
    const [turn] = harness.server.followed;
    const completed = {
      ...answered(2, []),
      content: "旧结论 42",
    };
    await turn!.send(
      { type: "turn_state", turn_id: 2, status: "completed", seq: 1 },
      { type: "snapshot", turn: completed, seq: 2 },
    );
    expect(view.getByText("旧结论 42")).toBeTruthy();

    // Step 2: Refetch returns locked: true (without prior unlocked session payload) -> hides & clears live.
    harness.server.sessions = [
      {
        ...sessionOf("s1", []),
        locked: true,
        locked_reason: "权限范围已收窄，该对话已锁定",
      },
    ];
    await turn!.end();
    await harness.rtl.act(async () => {
      await client.invalidateQueries({ queryKey: ["subject-data", "agent-sessions"] });
    });
    expect(view.queryByText("旧结论 42")).toBeNull();

    // Step 3: Subsequent refetch fails with 403 -> old live answer must never reappear.
    harness.server.answers.getAgentSessionFn = () => {
      throw Object.assign(new Error("无权查看该对话"), { status: 403, code: "FORBIDDEN" });
    };
    await harness.rtl.act(async () => {
      await client.invalidateQueries({ queryKey: ["subject-data", "agent-sessions"] });
    });
    expect(view.queryByText("旧结论 42")).toBeNull();
    expect(copilot.turns).toEqual([]);
    expect(copilot.unopened).toBeTruthy();
  });

  test("运行中的对话遇到 403 或 404 时中止订阅且不循环重连", async () => {
    harness.server.sessions = [
      sessionOf("s1", [asked(1, "一"), { ...answered(2, []), status: "running" }]),
    ];
    const { client } = await openDrawer();
    await harness.rtl.act(async () => copilot.selectSession("s1"));
    expect(harness.server.followed).toHaveLength(1);
    expect(harness.server.followed[0]!.signal?.aborted).toBe(false);

    // Refetch fails with 403 while React Query retains the previous running `session.data`.
    harness.server.answers.getAgentSessionFn = () => {
      throw Object.assign(new Error("无权查看该对话"), { status: 403, code: "FORBIDDEN" });
    };
    await harness.rtl.act(async () => {
      await client.invalidateQueries({ queryKey: ["subject-data", "agent-sessions"] });
    });
    expect(harness.server.followed[0]!.signal?.aborted).toBe(true);
    expect(harness.server.followed).toHaveLength(1);
    expect(copilot.turns).toEqual([]);
    expect(copilot.unopened).toBeTruthy();

    // Refetch returns 404 (deleted in another tab) -> also stays blocked and cannot send.
    harness.server.answers.getAgentSessionFn = () => {
      throw Object.assign(new Error("会话不存在"), { status: 404, code: "NOT_FOUND" });
    };
    await harness.rtl.act(async () => {
      await client.invalidateQueries({ queryKey: ["subject-data", "agent-sessions"] });
    });
    expect(copilot.turns).toEqual([]);
    expect(copilot.unopened).toBeTruthy();
    await harness.rtl.act(async () => copilot.sendDraft("继续问"));
    expect(harness.server.started).toHaveLength(0);
  });

  test("删除会话或卸载 Provider 后迟到回执不会重启订阅，全屏删除替换历史记录", async () => {
    const changes: unknown[] = [];
    const pending = Promise.withResolvers<ReturnType<typeof receipt>>();
    harness.server.sessions = [sessionOf("s1", [asked(1, "一"), answered(2, [])])];
    harness.server.receipt = pending.promise;
    const shell = await harness.mount(<Page full visited={[]} />, true, {
      chatId: "s1",
      onChatChange: (...args) => changes.push(args),
    });
    await harness.rtl.act(async () => copilot.sendDraft("二"));
    await harness.rtl.act(async () => copilot.forgetSession("s1"));
    expect(changes).toEqual([[undefined, true, "s1"]]);
    await harness.rtl.act(async () => pending.resolve(receipt(3)));
    expect(harness.server.followed).toHaveLength(0);

    // Unmount during in-flight first turn -> late receipt never starts follow().
    const pending2 = Promise.withResolvers<ReturnType<typeof receipt>>();
    harness.server.receipt = pending2.promise;
    await harness.rtl.act(async () => copilot.sendDraft("卸载前发送"));
    await shell.unmount();
    await harness.rtl.act(async () => pending2.resolve(receipt(4, "s2")));
    expect(harness.server.followed).toHaveLength(0);
  });

  test("重新展开助手只保留会话，不重新打开对话列表", async () => {
    const shell = await openDrawer(board);
    const trigger = shell.view.getByTitle("切换对话");
    await harness.rtl.act(async () => void harness.rtl.fireEvent.click(trigger));
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    await harness.rtl.act(async () => copilot.closeCopilot());
    await harness.rtl.act(async () => copilot.openCopilot());
    expect(shell.view.getByTitle("切换对话").getAttribute("aria-expanded")).toBe("false");
  });

  test("隐藏助手、切换会话会关闭引用弹层；进入窄屏覆盖态即接管焦点响应 Esc", async () => {
    harness.server.sessions = [sessionOf("s2", [asked(1, "二"), answered(2, [])])];
    const shell = await openDrawer(board);
    await shell.press("引用");
    expect(await shell.view.findByRole("combobox", { name: "搜索要引用的对象" })).toBeTruthy();
    // Switching session closes the mention picker so picking cannot write to s2.
    await harness.rtl.act(async () => copilot.selectSession("s2"));
    expect(shell.view.queryByRole("combobox", { name: "搜索要引用的对象" })).toBeNull();
    // Hiding assistant closes the mention picker.
    await shell.press("引用");
    expect(await shell.view.findByRole("combobox", { name: "搜索要引用的对象" })).toBeTruthy();
    await harness.rtl.act(async () => copilot.closeCopilot());
    expect(shell.view.queryByRole("combobox", { name: "搜索要引用的对象" })).toBeNull();

    // Entering narrow overlay moves focus off an outside element into the overlay panel.
    await harness.rtl.act(async () => copilot.openCopilot());
    const outside = document.createElement("button");
    document.body.append(outside);
    try {
      outside.focus();
      expect(document.activeElement).toBe(outside);
      await shell.show(
        <Page
          page={board}
          visited={shell.visited}
          navigated={shell.navigated}
          workspaceWidth={390}
        />,
      );
      const panel = shell.view.getByRole("complementary", { name: "AI 助手" });
      expect(panel.contains(document.activeElement)).toBe(true);
      await harness.rtl.act(
        async () => void harness.rtl.fireEvent.keyDown(document.activeElement!, { key: "Escape" }),
      );
      expect(copilot.open).toBe(false);
    } finally {
      outside.remove();
    }
  });
});
