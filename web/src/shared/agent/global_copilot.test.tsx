import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { agentHandoff } from "@pa/kernel/protocol";
import { agentHarness, answered, asked, cardOf, sessionOf } from "../../../tests/agent_harness";
import type { AgentCopilot, PageContext } from "./copilot_context";

let harness: Awaited<ReturnType<typeof agentHarness>>;
let modules: typeof import("./copilot_context") & typeof import("./GlobalCopilotDrawer");
let copilot: AgentCopilot;

beforeAll(async () => {
  harness = await agentHarness();
  modules = {
    ...(await import("./copilot_context")),
    ...(await import("./GlobalCopilotDrawer")),
  };
});
afterEach(() => harness.reset());
afterAll(() => harness.close());

/** A page that names what it shows, beside the drawer whenever it is open. */
function Page({ page, visited }: { page?: PageContext; visited: string[] }) {
  copilot = modules.useAgentCopilot();
  modules.useRegisterPageContext(page);
  return copilot.open ? (
    <modules.GlobalCopilotDrawer onNavigate={(href) => visited.push(href)} />
  ) : null;
}
const board: PageContext = { label: "看板「经营总览」", board_id: "b1" };

async function openDrawer(page?: PageContext) {
  const visited: string[] = [];
  const shell = await harness.mount(<Page page={page} visited={visited} />);
  await harness.rtl.act(async () => copilot.openCopilot());
  const input = () => shell.view.getByRole("textbox", { name: "向 AI 助手提问" });
  return {
    ...shell,
    visited,
    input: () => input() as HTMLTextAreaElement,
    goTo: (next?: PageContext) => shell.show(<Page page={next} visited={visited} />),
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
const receipt = (turn_id: number) =>
  ({ session_id: "s1", title: "人数", turn_id, status: "running" }) as const;

test("对话较多时可搜索，方向键从结果首项开始，切换保留草稿", async () => {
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
  expect(input().value).toBe("草稿");
});

describe("后台轮次", () => {
  test("换页不打断正在进行的一轮，收起再打开仍接着显示", async () => {
    harness.server.receipt = receipt(2);
    const { view, send, goTo, press } = await openDrawer(board);
    await send("上海有多少人");
    const [turn] = harness.server.followed;
    await turn!.send({ type: "turn_state", turn_id: 2, status: "running", seq: 1 });
    expect(copilot.isRunning).toBe(true);

    await goTo({ label: "指标「在职人数」", unit_id: "headcount" });
    await press("收起 AI 助手");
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
    expect(view.getByRole("heading").textContent).toBe("想了解这个看板的什么？");
    await press("移除页面上下文");
    expect(view.getByRole("heading").textContent).toBe("想了解哪方面的人员情况？");
  });

  test("带着卡片开场时问的是这张卡片，点选的问题连同卡片一起送出", async () => {
    harness.server.receipt = receipt(2);
    const { view, press } = await openDrawer(board);
    await harness.rtl.act(async () => copilot.attachHandoff(agentHandoff(cardOf("run_a"))));
    expect(view.getByRole("heading").textContent).toBe("想了解这张卡片的什么？");
    await press("这张卡片说明了什么？");
    expect(harness.server.started).toMatchObject([
      { message: "这张卡片说明了什么？", handoff: { run_id: "run_a" } },
    ]);
    expect(copilot.handoff).toBeUndefined();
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
    const { press, send } = await openDrawer();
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
    await press("重试");
    const [first, again] = harness.server.started;
    expect(again).toMatchObject({ session_id: "s1", message: "上海有多少人" });
    expect(again!.context).toEqual(first!.context);
    expect(again!.idempotency_key).not.toBe(first!.idempotency_key);
  });

  test("当前页面随提问带上，可移除并恢复；换页后以新页面为准", async () => {
    harness.server.receipt = receipt(2);
    const { view, goTo, press, send } = await openDrawer(board);
    expect(view.getByText("看板「经营总览」")).toBeTruthy();
    await press("移除页面上下文");
    await press("附上当前页面：看板「经营总览」");
    await press("移除页面上下文");
    await goTo({ label: "指标「在职人数」", unit_id: "headcount" });
    await send("怎么算的");
    expect(harness.server.started[0]!.context).toEqual({ unit_id: "headcount" });
  });

  test("同版指标只附显式引用，移除后不自动附回页面，异版仍可比较", async () => {
    harness.server.receipt = receipt(2);
    const { view, press, send } = await openDrawer({
      label: "指标「在职人数」",
      unit_id: "headcount",
      unit_version: "2",
    });
    const metric = { kind: "metric", id: "headcount", title: "在职人数", version: "2" } as const;
    await harness.rtl.act(async () => copilot.addMention(metric));
    expect(view.queryByText("当前页面")).toBeNull();
    await press("移除引用：在职人数 v2");
    expect(copilot.pageExcluded).toBe(true);
    await press("附上当前页面：指标「在职人数」");
    await harness.rtl.act(async () => copilot.addMention({ ...metric, version: "1" }));
    expect(view.getByText("当前页面")).toBeTruthy();
    await harness.rtl.act(async () => copilot.addMention(metric));
    await send("版本差异");
    expect(harness.server.started[0]!.context).toEqual({
      mentions: [
        { kind: "metric", id: "headcount", version: "1" },
        { kind: "metric", id: "headcount", version: "2" },
      ],
    });
  });

  test("移除页面上下文后提问不带任何页面信息", async () => {
    harness.server.receipt = receipt(2);
    const { press, send } = await openDrawer(board);
    await press("移除页面上下文");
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
  test("在探索页展开当前对话，精调卡片则带上那次运行；随后抽屉收起", async () => {
    harness.server.sessions = [sessionOf("s1", [asked(1, "人数"), answered(2, [cardOf("run_a")])])];
    const { press, visited } = await openDrawer();
    await harness.rtl.act(async () => copilot.selectSession("s1"));
    await press("调整");
    expect(copilot.open).toBe(false);
    await harness.rtl.act(async () => copilot.openCopilot());
    await press("在探索页展开");
    expect(visited).toEqual(["/studio?run=run_a&session=s1", "/studio?session=s1"]);
    expect(copilot.open).toBe(false);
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

  test("运行中的对话遇到 403 时中止订阅且不循环重连", async () => {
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
  });
});
