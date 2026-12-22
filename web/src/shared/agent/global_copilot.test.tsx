import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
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

describe("后台轮次", () => {
  test("换页不打断正在进行的一轮，收起再打开仍接着显示", async () => {
    harness.server.receipt = receipt(2);
    const { view, send, goTo, press } = await openDrawer(board);
    await send("上海有多少人");
    const [turn] = harness.server.followed;
    await turn!.send({ type: "turn_state", turn_id: 2, status: "running", seq: 1 });
    expect(copilot.isRunning).toBe(true);

    await goTo({ label: "指标「在职人数」", unit_id: "headcount" });
    await press("收起 AI 副驾");
    expect(turn!.signal?.aborted).toBe(false);
    await turn!.send({ type: "text_delta", delta: "正在汇总", seq: 2 });
    await harness.rtl.act(async () => copilot.openCopilot());
    expect(view.getByText("正在汇总")).toBeTruthy();

    harness.server.sessions = [
      sessionOf("s1", [asked(1, "上海有多少人"), answered(2, [cardOf("run_a")])]),
    ];
    await turn!.send(
      { type: "turn_state", turn_id: 2, status: "completed", seq: 3 },
      { type: "snapshot", turn: answered(2, [cardOf("run_a")]), seq: 4 },
    );
    await turn!.end();
    expect(copilot.isRunning).toBe(false);
    expect(view.getByRole("region", { name: "证据 E1 · 卡片 run_a" })).toBeTruthy();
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
    await harness.rtl.act(async () =>
      copilot.addMention({ kind: "metric", id: "headcount", title: "在职人数" }),
    );
    await send("上海有多少人");
    expect(view.getByRole("alert").textContent).toContain("服务繁忙");
    expect(input().value).toBe("上海有多少人");
    expect(copilot.mentions).toHaveLength(1);
    harness.server.receipt = receipt(2);
    await harness.rtl.act(async () => copilot.sendDraft());
    const [first, second] = harness.server.started;
    expect(second!.context?.mentions).toEqual([{ kind: "metric", id: "headcount" }]);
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
  test("当前页面随提问带上，可移除并恢复；换页后以新页面为准", async () => {
    harness.server.receipt = receipt(2);
    const { view, goTo, press, send } = await openDrawer(board);
    expect(view.getByText("看板「经营总览」")).toBeTruthy();
    await press("移除页面上下文");
    await press("恢复页面上下文：看板「经营总览」");
    await press("移除页面上下文");
    await goTo({ label: "指标「在职人数」", unit_id: "headcount" });
    await send("怎么算的");
    expect(harness.server.started[0]!.context).toEqual({ unit_id: "headcount" });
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
    expect(options.map((o) => o.textContent)).toEqual(["在职人数官方指标", "经营总览看板"]);
    await harness.rtl.act(async () => void harness.rtl.fireEvent.click(options[0]!));
    expect(input().value).toBe("对比 ");
    expect(copilot.mentions).toEqual([{ kind: "metric", id: "headcount", title: "在职人数" }]);
    await press("移除引用：在职人数");
    expect(copilot.mentions).toEqual([]);
  });
});

describe("抽屉", () => {
  test("在探索页展开当前对话，精调证据则带上那次运行；随后抽屉收起", async () => {
    harness.server.sessions = [sessionOf("s1", [asked(1, "人数"), answered(2, [cardOf("run_a")])])];
    const { press, visited } = await openDrawer();
    await harness.rtl.act(async () => copilot.selectSession("s1"));
    await press("在探索中精调");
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

  test("删除当前对话须确认，之后回到新对话", async () => {
    harness.server.sessions = [sessionOf("s1", [asked(1, "人数"), answered(2, [])])];
    const { press, view } = await openDrawer();
    await harness.rtl.act(async () => copilot.selectSession("s1"));
    await press("删除当前对话");
    await press("确认删除");
    expect(harness.called("deleteAgentSessionFn")).toEqual([{ id: "s1" }]);
    expect(copilot.sessionId).toBeUndefined();
    expect(view.queryByText("人数")).toBeNull();
  });
});
