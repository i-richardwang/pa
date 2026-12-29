// @vitest-environment happy-dom
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { TRUST_BADGE_LABEL } from "@pa/kernel/protocol";
import {
  type AgentProposal,
  type AgentTurnView,
  type WriteChange,
  writeHeadline,
} from "@pa/server/console-protocol";
import { useEffect } from "react";
import {
  agentHarness,
  answered,
  asked,
  attributionOf,
  cardOf,
  headcountRecipe as recipe,
  comparedCardOf,
  sessionOf,
} from "../../../tests/agent_harness";
import { cityDiff, countOf } from "../../../tests/definitions";
import { queryKeys } from "#/queries/keys_factory";
import type { BriefHost } from "./brief_host";
import type { AgentCopilot } from "./copilot_context";

let harness: Awaited<ReturnType<typeof agentHarness>>;
let copilot: AgentCopilot;
let modules: typeof import("./BriefThread") &
  typeof import("./AgentComposer") &
  typeof import("./copilot_context") &
  typeof import("./CrystallizeBriefDialog");

beforeAll(async () => {
  harness = await agentHarness();
  modules = {
    ...(await import("./BriefThread")),
    ...(await import("./AgentComposer")),
    ...(await import("./copilot_context")),
    ...(await import("./CrystallizeBriefDialog")),
  };
});
afterEach(() => harness.reset());
afterAll(() => harness.close());

const savedView = {
  kind: "view.save",
  digest: "d1",
  effect: "mutate",
  title: "上海在职",
  editable: ["title", "description"],
  run_id: "run_a",
  source_title: "在职人数",
  follows: "live",
  visibility: "private",
} as const satisfies WriteChange;

const reading = countOf("在职人数", "员工月末快照", "headcount");
const diff = cityDiff(
  { id: "headcount", version: "1", title: "在职人数" },
  { id: "headcount_custom", version: "1", title: "在职人数" },
  "上海",
);

const proposal = (patch: Partial<AgentProposal> = {}): AgentProposal => {
  const change = "change" in patch ? patch.change : savedView;
  return {
    id: "p1",
    turn_id: 2,
    tool: "save_view",
    effect: change?.effect ?? "mutate",
    title: change ? writeHeadline(change) : "存为视图「上海在职」",
    digest: "d1",
    change,
    status: "pending",
    created_at: "2026-12-01T00:00:00Z",
    ...patch,
  };
};

/** The thread of one stored conversation, with what its host was asked to do. */
async function openThread(turns: AgentTurnView[], withComposer = false, unsavedBoard?: string) {
  harness.server.sessions = [sessionOf("s1", turns)];
  const opened: string[] = [];
  const visited: string[] = [];
  const host: BriefHost = {
    unsavedBoard,
    inspect: (runId) => void opened.push(runId),
    navigate: (href) => void visited.push(href),
  };
  function Thread() {
    const current = modules.useAgentCopilot();
    const { selectSession } = current;
    copilot = current;
    useEffect(() => selectSession("s1"), [selectSession]);
    return (
      <modules.BriefThread
        host={host}
        composer={
          withComposer
            ? (navigation) => <modules.AgentComposer navigation={navigation} />
            : undefined
        }
      />
    );
  }
  const page = await harness.mount(<Thread />);
  const exhibit = (id: string) => document.querySelector<HTMLElement>(`[data-exhibit="${id}"]`)!;
  return { ...page, opened, visited, exhibit };
}

describe("回答", () => {
  test("原始 HTML 只作文字，外链与图片不生效，宽表可横向滚动", async () => {
    const text =
      "<img src=x onerror=alert(1)> [外链](https://evil.example/a) ![图](https://evil.example/b)\n\n| 列 |\n| - |\n| 1 |";
    const { view } = await openThread([asked(1, "?"), answered(2, [], { content: text })]);
    const brief = view.getByRole("article", { name: "AI 回答" });
    expect(brief.querySelector("img, a, script")).toBeNull();
    expect(brief.textContent).toContain("<img src=x onerror=alert(1)>");
    expect(brief.querySelector("table")?.parentElement?.className).toContain("overflow-x-auto");
  });

  test("按问题查看当时发送的引用，旧消息没有推断的引用", async () => {
    const { view, press } = await openThread([
      asked(1, "最早的问题"),
      answered(2, []),
      { ...asked(3, "最新的问题"), attachments: ["指标「在职人数」 v1", "看板「演示」"] },
      answered(4, []),
    ]);
    expect(view.queryByText("指标「在职人数」 v1")).toBeNull();
    await press("随问题发送 · 2");
    expect(view.getByText("指标「在职人数」 v1")).toBeTruthy();
    expect(view.getByText("看板「演示」")).toBeTruthy();
  });
  test("只预览两个追问，展开后保留所有分析入口", async () => {
    const followups = ["按组织", "按地区", "按职级"].map((label) => ({
      kind: "explain" as const,
      label,
      prompt: label,
      run_id: "r",
    }));
    const { view, press } = await openThread([asked(1, "人数"), answered(2, [], { followups })]);
    expect(view.queryByRole("button", { name: "按职级" })).toBeNull();
    await press("更多追问");
    expect(view.getByRole("button", { name: "按职级" })).toBeTruthy();
    await press("收起");
    expect(view.queryByRole("button", { name: "按职级" })).toBeNull();
  });

  test("结论先于证据，提案和反问优先于追问建议", async () => {
    const { view } = await openThread([
      asked(1, "人数"),
      answered(2, [cardOf("run_a")], {
        content: "结论在此。",
        followups: [{ kind: "explain", run_id: "run_a", label: "归因拆解", prompt: "为什么" }],
        trace: [{ kind: "narration", text: "先看目录" }],
        proposals: [proposal()],
        clarification: { question: "看哪个范围？", options: [{ label: "上海", prompt: "上海" }] },
      }),
    ]);
    const text = view.getByRole("article", { name: "AI 回答" }).textContent!;
    const places = ["分析过程", "结论在此。", "卡片 run_a", "存为视图", "看哪个范围"].map((part) =>
      text.indexOf(part),
    );
    expect(view.queryByRole("button", { name: "归因拆解" })).toBeNull();
    expect(places).not.toContain(-1);
    expect(places).toEqual(places.toSorted((a, b) => a - b));
  });
});

describe("回答中的卡片", () => {
  test("直接保存 AI 单卡的当前呈现，留在对话中", async () => {
    const card = cardOf("run_a");
    harness.server.answers.saveArtifactFn = () => ({ title: "人员规模" });
    const { view, press, click, opened, visited } = await openThread([
      asked(1, "人数"),
      answered(2, [card]),
    ]);
    await press("卡片操作");
    await click(view.getByRole("menuitemradio", { name: "组合图" }));
    await press("卡片操作");
    await click(view.getByRole("menuitem", { name: "存为视图" }));
    const dialog = harness.rtl.within(view.getByRole("dialog", { name: "存为视图" }));
    await click(dialog.getByRole("button", { name: "存为视图" }));
    expect(harness.called("saveArtifactFn").at(-1)).toMatchObject({
      run_id: "run_a",
      presentation: { default_view: "chart" },
    });
    expect(opened).toEqual([]);
    expect(visited).toEqual([]);
  });

  test("精调把卡片交给宿主，简报中的卡片保持原样", async () => {
    const card = cardOf("run_a");
    card.columns[1]!.drilldown = { kind: "records", dimensions: ["org"] };
    const { opened, press, exhibit, view } = await openThread([
      asked(1, "人数"),
      answered(2, [card]),
    ]);
    expect(view.getByText(/AI 看不到实名明细/)).toBeTruthy();
    await press("在探索中打开");
    expect(opened).toEqual(["run_a"]);
    expect(exhibit("run_a").textContent).toContain("卡片 run_a");
  });

  test("同一指标的多张卡片以分组、对比方式与时点相区分", async () => {
    const byLevel = comparedCardOf("run_b");
    byLevel.columns = byLevel.columns.map((c) => (c.key === "org" ? { ...c, title: "职级" } : c));
    const whole = cardOf("run_c", { rows: [{ headcount: { value: 2000 } }] });
    whole.columns = whole.columns.filter((c) => c.role === "measure");
    const cards = [cardOf("run_a"), byLevel, whole];
    const question = asked(1, "人数");
    const reply = (shown: typeof cards) => answered(2, shown, { content: "结论在此。" });
    const { exhibit, view, client } = await openThread([question, reply(cards.slice(0, 1))]);
    expect(view.queryByRole("button", { name: /本轮 .* 张卡片/ })).toBeNull();
    await harness.rtl.act(async () => {
      client.setQueryData(
        queryKeys.agentSessions.detail("s1"),
        sessionOf("s1", [question, reply(cards)]),
      );
    });
    expect(await view.findByRole("button", { name: "本轮 3 张卡片" })).toBeTruthy();
    const slices = ["run_a", "run_b", "run_c"].map(
      (id) => exhibit(id).querySelector("[data-exhibit-slice]")?.textContent,
    );
    expect(slices).toEqual(["按组织 · 2026年11月", "按职级 · 环比 · 2026年11月", "2026年11月"]);
  });

  test("同名卡片的筛选直接可见，标题与结果之间只显示一次观察时点", async () => {
    const channels = ["校招", "社招"];
    const cards = channels.map((value, index) => {
      const card = cardOf(`run_${index}`, { title: "入职人数" });
      const filter = { column: "hire_channel", op: "eq", value } as const;
      card.view_spec.filters = [filter];
      card.view_spec.description = "默认包含所有招聘渠道";
      card.run_facts.view_filters = [{ filter, title: "招聘渠道" }];
      return card;
    });
    const { exhibit } = await openThread([asked(1, "对比校招和社招入职人数"), answered(2, cards)]);
    for (const [index, value] of channels.entries()) {
      const card = exhibit(`run_${index}`);
      expect(card.textContent).not.toContain("默认包含所有招聘渠道");
      expect(card.querySelector('[aria-label="生效条件"]')?.textContent).toBe(`招聘渠道：${value}`);
      expect(card.textContent?.split("2026年11月")).toHaveLength(2);
      expect(card.querySelector('[aria-label="查询控件"]')).toBeNull();
    }
  });

  test("分组说明不提表格里省去的编码列", async () => {
    const coded = cardOf("run_a", {
      rows: [{ org_code: { value: "rd" }, org: { value: "研发" }, headcount: { value: 1200 } }],
    });
    const org = coded.columns.find((c) => c.key === "org")!;
    coded.columns = [{ ...org, key: "org_code", title: "组织编码" }, ...coded.columns];
    const { exhibit } = await openThread([asked(1, "人数"), answered(2, [coded])]);
    expect(exhibit("run_a").querySelector("[data-exhibit-slice]")?.textContent).toBe(
      "按组织 · 2026年11月",
    );
  });

  test("只有不是官方认证的卡片才说明可信程度", async () => {
    const derived = cardOf("run_b", { trust_badge: "derived" });
    const { exhibit } = await openThread([
      asked(1, "人数"),
      answered(2, [cardOf("run_a"), derived]),
    ]);
    const slice = (id: string) => exhibit(id).querySelector("[data-exhibit-slice]")!.textContent;
    expect(slice("run_a")).not.toContain("官方");
    expect(slice("run_b")).toEndWith(TRUST_BADGE_LABEL.derived);
  });

  test("数据版本已更新时可按最新重跑，新结果在别处打开而不替换原卡片", async () => {
    harness.server.answers.getShownCardFn = () => ({ payload: cardOf("run_a"), stale: true });
    harness.server.answers.rerunCardFn = () => cardOf("run_latest");
    const { opened, press, exhibit } = await openThread([
      asked(1, "人数"),
      answered(2, [cardOf("run_a")]),
    ]);
    await press("查看最新结果");
    expect(harness.called("rerunCardFn")).toEqual([{ run_id: "run_a", pin_mode: "latest" }]);
    expect(opened).toEqual(["run_latest"]);
    expect(exhibit("run_a").textContent).toContain("卡片 run_a");
  });

  test("归因直接展示拆解，可切换维度，并能打开它解释的卡片", async () => {
    const attribution = attributionOf("attr_a", "run_a");
    harness.server.answers.getShownCardFn = () => ({ payload: attribution, stale: true });
    const { opened, press, exhibit } = await openThread([
      asked(1, "为什么涨"),
      answered(2, [attribution]),
    ]);
    const shown = exhibit("attr_a");
    expect(shown.getAttribute("aria-label")).toBe("卡片 · 卡片 run_a · 归因拆解");
    expect(shown.textContent).toContain("1,980 → 2,000");
    expect(shown.querySelector('[data-slice="Org A"]')?.textContent).toContain("+20");
    expect(shown.textContent).toContain("职级 · 受保护");
    expect(shown.textContent).toContain("数据已更新");
    expect(shown.querySelector('[aria-label^="切换拆解维度"]')).not.toBeNull();
    expect(shown.textContent).not.toContain("查看最新结果");
    await press("打开原卡片");
    expect(opened).toEqual(["run_a"]);
  });

  test("打不开的卡片保留标题并说明原因，不影响其余回答", async () => {
    harness.server.answers.getShownCardFn = () => {
      throw new Error("该卡片已过期");
    };
    const { exhibit, view } = await openThread([
      asked(1, "人数"),
      answered(2, [cardOf("run_a")], { content: "结论在此。" }),
    ]);
    expect(exhibit("run_a").textContent).toContain("卡片 run_a");
    expect(exhibit("run_a").textContent).toContain("该卡片已过期");
    expect(view.getByText("结论在此。")).toBeTruthy();
  });
});

describe("一轮的其余部分", () => {
  test("已锁定的对话只说明原因并给出新对话，不能再提问", async () => {
    const reason = "权限或治理策略已变更，该历史对话已锁定，请开启新对话";
    harness.server.answers.getAgentSessionFn = () => ({
      ...sessionOf("s1", []),
      locked: true,
      locked_reason: reason,
    });
    const { view, press } = await openThread([]);
    expect(view.getByText(reason)).toBeTruthy();
    expect(document.querySelector("[data-turn], [data-exhibit]")).toBeNull();
    await harness.rtl.act(async () => copilot.startTurn("继续"));
    expect(harness.server.started).toEqual([]);
    await press("开始新对话");
    expect(copilot.sessionId).toBeUndefined();
    expect(view.queryByText(reason)).toBeNull();
  });

  test("对话过长时不给重试，一步即可开始新对话", async () => {
    const message = "当前对话过长，请开启新对话";
    const { view, press } = await openThread([
      asked(1, "人数"),
      answered(2, [], { status: "failed", error: { code: "CONTEXT_OVERFLOW", message } }),
    ]);
    expect(view.getByRole("alert").textContent).toContain(message);
    for (const name of ["重试", "修改问题"])
      expect(view.queryByRole("button", { name })).toBeNull();
    const { focusKey } = copilot;
    await press("开始新对话");
    expect(copilot.sessionId).toBeUndefined();
    expect(copilot.focusKey).toBe(focusKey + 1);
    expect(view.queryByText(message)).toBeNull();
    expect(harness.server.started).toEqual([]);
  });

  test("单次改稿把完成回执和工具过程合为一行，原件仍可打开", async () => {
    const edit = proposal({
      tool: "board",
      change: undefined,
      status: "executed",
      title: "改写正文",
      result: { board_id: "b1" },
    });
    const turn = answered(2, [], {
      proposals: [edit],
      trace: [
        {
          kind: "tool",
          call_id: "c1",
          tool: "board",
          proposal_id: edit.id,
          title: "修订",
          status: "succeeded",
        },
      ],
      content: "已精简引言。",
    });
    const { view, press, visited } = await openThread([asked(1, "精简引言"), turn]);
    const receipt = view.getByRole("button", { name: /已完成.*改写正文/ });
    expect(receipt.getAttribute("aria-expanded")).toBe("false");
    expect(view.getAllByText("改写正文")).toHaveLength(1);
    await harness.rtl.act(async () => {
      harness.rtl.fireEvent.click(receipt);
    });
    expect(view.getByRole("listitem").textContent).toContain("改写正文已完成");
    await press("打开原件");
    expect(visited).toEqual(["/boards/b1"]);
  });

  test("分析过程默认收起，展开后列出步骤与用时", async () => {
    const turn = answered(2, [cardOf("run_a")], {
      proposals: [proposal()],
      trace: [
        {
          kind: "tool",
          call_id: "c1",
          tool: "query",
          title: "查询人数",
          status: "succeeded",
          duration_ms: 340,
        },
        {
          kind: "tool",
          call_id: "c2",
          tool: "save_view",
          title: "存为视图",
          status: "succeeded",
          duration_ms: 1260,
          proposal_id: "p1",
        },
        { kind: "tool", call_id: "c3", tool: "query", title: "再查一次", status: "failed" },
      ],
      content: "好了",
    });
    const { view, press } = await openThread([asked(1, "人数"), turn]);
    await press("分析过程 · 3 步");
    expect(view.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "查询人数已完成",
      "存为视图「上海在职」待确认1.3 秒",
      "再查一次未成功",
    ]);
  });

  test("分析途中只显示正在做的一步，不展开过程", async () => {
    const { view } = await openThread([asked(1, "人数"), answered(2, [], { status: "running" })]);
    const [turn] = harness.server.followed;
    await turn!.send({ type: "turn_state", turn_id: 2, status: "running", seq: 1 });
    expect(view.getByRole("status").textContent).toBe("正在思考");
    const call = { call_id: "c1", tool: "query", title: "查询数据" };
    await turn!.send({ type: "tool_status", ...call, status: "running", seq: 3 });
    expect(view.getByRole("button", { name: "正在查询数据" })).toBeTruthy();
    await turn!.send({ type: "tool_status", ...call, status: "succeeded", seq: 4 });
    expect(view.getByRole("button", { name: "正在思考" })).toBeTruthy();
    await turn!.send({ type: "text_delta", delta: "上海有", seq: 5 });
    expect(view.getByRole("button", { name: "正在生成" })).toBeTruthy();
  });

  for (const early of [true, false]) {
    test(`卡片先于正文到达，${early ? "可主动查看" : "结束时自动展开"}且不重复挂载`, async () => {
      const { view, press } = await openThread([
        asked(1, "人数"),
        answered(2, [], { status: "running" }),
      ]);
      const [turn] = harness.server.followed;
      await turn!.send({
        type: "card_ref",
        run_id: "run_a",
        title: "人数",
        row_count: 1,
        trust_badge: "certified",
        seq: 1,
      });
      const exhibit = () =>
        view.getByRole("article", { name: "AI 回答" }).querySelector("[data-exhibit]");
      expect(exhibit()).toBeNull();
      if (early) await press("查看 1 张卡片");
      const before = exhibit();
      if (early) expect(document.activeElement === before).toBe(true);
      await turn!.send({ type: "text_delta", delta: "上海有", seq: 2 });
      expect(exhibit() === before).toBe(true);
      await turn!.send({ type: "turn_state", turn_id: 2, status: "completed", seq: 3 });
      expect(
        view.getByRole("article", { name: "AI 回答" }).querySelectorAll("[data-exhibit]"),
      ).toHaveLength(1);
      if (early) expect(exhibit() === before).toBe(true);
    });
  }

  test("澄清选项直接提交所选提问；不是最后一轮的选项不可再选", async () => {
    const question = {
      question: "看哪个范围？",
      options: [
        { label: "上海", prompt: "只看上海的在职人数" },
        { label: "全国", prompt: "看全国的在职人数" },
      ],
    };
    const { view } = await openThread([
      asked(1, "人数"),
      answered(2, [], { clarification: question }),
      asked(3, "看全国的在职人数"),
      answered(4, [], { clarification: question }),
    ]);
    const [old, live] = view.getAllByRole("button", { name: "上海" }) as HTMLButtonElement[];
    expect([old!.disabled, live!.disabled]).toEqual([true, false]);
    // The option taken stays told apart from the others.
    expect(
      view.getAllByRole("button", { name: "全国" }).map((o) => o.getAttribute("aria-pressed")),
    ).toEqual(["true", null]);
    harness.server.receipt = { session_id: "s1", title: "", turn_id: 6, status: "running" };
    await harness.rtl.act(async () => void harness.rtl.fireEvent.click(live!));
    expect(harness.server.started).toMatchObject([
      { session_id: "s1", message: "只看上海的在职人数" },
    ]);
    // The turn now running leaves nothing to answer.
    for (const option of view.getAllByRole("button", { name: "全国" }))
      expect((option as HTMLButtonElement).disabled).toBe(true);
  });

  test("每条下一步建议只有一个向 AI 提问的入口", async () => {
    const followups = [
      {
        kind: "compare_to",
        compare_to: "yoy",
        run_id: "run_a",
        label: "看同比",
        prompt: "同比如何",
      },
      { kind: "explain", run_id: "run_a", label: "归因拆解", prompt: "由什么构成" },
    ] as const;
    const { view, press } = await openThread([
      asked(1, "人数"),
      answered(2, [cardOf("run_a")], { followups: [...followups] }),
    ]);
    const group = view.getByRole("group", { name: "下一步分析" });
    expect(
      harness.rtl
        .within(group)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["看同比", "归因拆解"]);
    expect(view.queryByRole("button", { name: /只看卡片/ })).toBeNull();
    harness.server.receipt = { session_id: "s1", title: "", turn_id: 4, status: "running" };
    await press("看同比");
    expect(harness.server.started).toMatchObject([{ message: "同比如何" }]);
  });
});

test("输入区依次定位屏外提案和待选问题，只交接焦点，保留草稿", async () => {
  const { view, press, type } = await openThread(
    [
      asked(1, "存一下"),
      answered(2, [], {
        proposals: [proposal(), proposal({ id: "p2" })],
        clarification: { question: "看哪个范围？", options: [{ label: "上海", prompt: "上海" }] },
      }),
    ],
    true,
  );
  const draft = view.getByRole("textbox", { name: "向 AI 助手提问" }) as HTMLTextAreaElement;
  await type(draft, "未发送的草稿");
  const [first, second] = view.getAllByRole("region", { name: /提案 · / });
  const question = view.getByRole("group", { name: "需要你确认" });
  const viewport = question.closest<HTMLElement>('[data-slot="scroll-area-viewport"]')!;
  // happy-dom has no layout. The two proposals fit together, the question is a screen below.
  Object.defineProperties(viewport, {
    clientHeight: { value: 300 },
    scrollHeight: { value: 1600 },
  });
  viewport.getBoundingClientRect = () => new window.DOMRect(0, 0, 360, 300);
  for (const [node, top] of [
    [first!, 500],
    [second!, 660],
    [question, 1100],
  ] as const)
    node.getBoundingClientRect = () => new window.DOMRect(0, top - viewport.scrollTop, 340, 120);
  await harness.rtl.act(async () => {
    viewport.scrollTop = 100;
    harness.rtl.fireEvent.scroll(viewport);
  });
  await press("查看待确认提案（2 项）");
  expect(document.activeElement).toBe(first!);
  expect(view.queryByRole("button", { name: /查看待确认/ })).toBeNull();
  await press("查看待选问题");
  expect(document.activeElement).toBe(question);
  await press("查看待确认提案（2 项）");
  expect(document.activeElement).toBe(first!);
  await press("回到最新消息");
  expect(document.activeElement).toBe(draft);
  expect(draft.value).toBe("未发送的草稿");
  expect(harness.called("executeAgentProposalFn")).toEqual([]);
  expect(harness.server.started).toEqual([]);
});

describe("提案", () => {
  const rowsOf = (part: HTMLElement) =>
    [...part.querySelectorAll("li")].map((li) => li.textContent);
  const withProposal = (patch: Partial<AgentProposal>) => [
    asked(1, "存一下"),
    answered(2, [], { proposals: [proposal(patch)] }),
  ];
  const settle = (patch: Partial<AgentProposal>) => {
    harness.server.sessions = [sessionOf("s1", withProposal(patch))];
    return proposal(patch);
  };

  test("已开始执行的提案不再标记待确认，也不能重复提交", async () => {
    const { view } = await openThread(withProposal({ status: "executing" }));
    expect(view.getByRole("status").textContent).toBe("正在执行");
    expect(view.queryByText("待确认")).toBeNull();
    expect((view.getByRole("button", { name: "存为视图" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  test("确认后按服务端结果显示已完成，并可前往新建的视图", async () => {
    harness.server.answers.executeAgentProposalFn = () =>
      settle({ status: "executed", result: { view_id: "view_new" } });
    const { view, press, visited } = await openThread(withProposal({}));
    expect(view.getByText("待确认")).toBeTruthy();
    expect(view.getByText("仅自己")).toBeTruthy();
    await press("存为视图");
    expect(harness.called("executeAgentProposalFn")).toEqual([{ id: "p1", expect_digest: "d1" }]);
    expect(view.getByText("已完成")).toBeTruthy();
    expect(view.queryByText("待确认")).toBeNull();
    expect(view.queryByRole("button", { name: "存为视图" })).toBeNull();
    await press("打开视图");
    expect(visited).toEqual(["/explore?artifact=view_new"]);
  });

  test("只提交改动过的文字；标题不能留空", async () => {
    harness.server.answers.executeAgentProposalFn = () => settle({ status: "executed" });
    const { view, press, type } = await openThread(withProposal({}));
    await press("修改文字");
    await type(view.getByLabelText("标题"), " ");
    expect((view.getByRole("button", { name: "存为视图" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    await type(view.getByLabelText("标题"), "上海在职人数");
    await press("存为视图");
    expect(harness.called("executeAgentProposalFn")).toEqual([
      { id: "p1", expect_digest: "d1", overrides: { title: "上海在职人数" } },
    ]);
  });

  test("执行失败回到待确认并说明原因，可以重试", async () => {
    harness.server.answers.executeAgentProposalFn = () =>
      settle({ error_message: "视图名称已存在" });
    const { view, press } = await openThread(withProposal({}));
    await press("存为视图");
    expect(view.getByRole("alert").textContent).toBe("视图名称已存在");
    harness.server.answers.executeAgentProposalFn = () => {
      throw new Error("网络中断");
    };
    await press("存为视图");
    expect(view.getByRole("alert").textContent).toBe("网络中断");
    harness.server.answers.executeAgentProposalFn = () => settle({ status: "executed" });
    await press("存为视图");
    expect(view.queryByRole("alert")).toBeNull();
    expect(view.getByText("已完成")).toBeTruthy();
  });

  const archive: WriteChange = {
    kind: "archive",
    digest: "d1",
    effect: "destructive",
    title: "旧视图",
    editable: [],
    target_kind: "view",
    target_id: "view_a",
    target_title: "旧视图",
    consequences: ["不再出现在列表里，也不能再添加到看板。"],
  };

  test("忽略后不可再执行；破坏性更改以醒目样式区分并写明后果，执行后不给跳转", async () => {
    harness.server.answers.dismissAgentProposalFn = () => settle({ status: "dismissed" });
    const { view, press } = await openThread(withProposal({ change: archive }));
    expect(view.getByText("待确认")).toBeTruthy();
    expect(view.getByText("不再出现在列表里，也不能再添加到看板。")).toBeTruthy();
    expect(view.queryByRole("button", { name: "修改文字" })).toBeNull();
    expect(view.getByRole("button", { name: "归档" })).toBeTruthy();
    await press("忽略");
    expect(harness.called("dismissAgentProposalFn")).toEqual([{ id: "p1" }]);
    expect(view.getByText("已忽略")).toBeTruthy();
    expect(view.queryByRole("button", { name: "归档" })).toBeNull();
  });

  test("内容已变化时提示并按眼前这份内容确认；无法执行时说明原因且不能确认", async () => {
    harness.server.answers.executeAgentProposalFn = () => settle({ status: "executed" });
    const moved = { ...savedView, digest: "d2", source_title: "最新在职人数" };
    const first = await openThread(withProposal({ change: moved, changed: true }));
    expect(first.view.getByRole("status").textContent).toContain("对象状态已更新");
    expect(first.view.getByText("最新在职人数")).toBeTruthy();
    await first.press("存为视图");
    expect(harness.called("executeAgentProposalFn")).toEqual([{ id: "p1", expect_digest: "d2" }]);
    harness.reset();

    const { view } = await openThread(
      withProposal({ change: undefined, unavailable_reason: "来源卡片已不可见" }),
    );
    expect(view.getByText("暂时无法执行：来源卡片已不可见")).toBeTruthy();
    expect((view.getByRole("button", { name: "确认" }) as HTMLButtonElement).disabled).toBe(true);
    expect(view.getByRole("button", { name: "忽略" })).toBeTruthy();
  });

  test("存视图的提案写明打开时怎样展示，由结果决定时不提", async () => {
    const shown = async (change: WriteChange) => {
      const { view } = await openThread(withProposal({ change }));
      const term = view.queryByText("展示方式");
      const told = term?.nextElementSibling?.textContent;
      harness.reset();
      return told;
    };
    expect(await shown(savedView)).toBeUndefined();
    expect(await shown({ ...savedView, opens: { view: "table" } })).toBe("表格");
    const net = { view: "chart", summary: "排行条（净增）" } as const;
    expect(await shown({ ...savedView, opens: net })).toBe("排行条（净增）");
  });

  test("只有对当前未保存看板的修改需要等待，其他提案仍可处理", async () => {
    for (const id of ["b1", "b2"]) {
      const { view } = await openThread(
        withProposal({
          change: {
            kind: "board.write",
            digest: "d1",
            effect: "mutate",
            title: "月报",
            editable: [],
            mode: "add_tile",
            board_id: id,
            board_title: "月报",
            preset: "dashboard",
            visibility: "private",
            tiles: [{ kind: "markdown", content: "人员月报摘要" }],
          },
        }),
        false,
        "b1",
      );
      expect((view.getByRole("button", { name: "添加" }) as HTMLButtonElement).disabled).toBe(
        id === "b1",
      );
      expect((view.getByRole("button", { name: "忽略" }) as HTMLButtonElement).disabled).toBe(
        false,
      );
      harness.reset();
    }
  });

  const revision = {
    kind: "board.write",
    digest: "revision-7",
    effect: "mutate",
    title: "月报",
    editable: [],
    mode: "revise",
    board_id: "b1",
    revision: 7,
    board_title: "月报",
    preset: "dashboard",
    layout_mode: "document",
    visibility: "shared",
    tiles: [
      {
        kind: "paragraph",
        tile_id: "intro",
        position: 3,
        paragraph: 3,
        before: "人数上升 10 人。",
        after: "人数比上月增加 10 人。",
      },
    ],
    unscoped_text: true,
  } satisfies WriteChange;

  test("长报告先列移动项及其最终位置，展开后仍能核对全部顺序", async () => {
    const order = [1, 2, 4, 3, 5, 6, 7, 8].map((from, i) => ({
      tile_id: String(from),
      title: `图 ${from}`,
      from,
      to: i + 1,
    }));
    const { view, press } = await openThread(
      withProposal({ change: { ...revision, tiles: [], order } }),
    );
    const rows = () => rowsOf(view.getByRole("region", { name: "调整后顺序" }));
    expect(rows()).toEqual(["3.图 4原第 4 项", "4.图 3原第 3 项"]);
    await press("另有 6 项位置不变，查看完整顺序");
    expect(rows()).toHaveLength(8);
    await press("只看位置变化");
    expect(rows()).toHaveLength(2);
  });

  test("改写、同名换图与重排按原位置核对，按最终顺序展示，一次确认整份提案", async () => {
    const change: WriteChange = {
      ...revision,
      replacements: [
        {
          tile_id: "chart",
          position: 2,
          before: {
            kind: "view",
            title: "在职人数",
            view_id: "view_old",
            follows: "live",
            opens: { view: "table" },
          },
          after: {
            kind: "view",
            title: "在职人数",
            run_id: "run_new",
            follows: "pinned",
            opens: { view: "chart", summary: "按部门排行" },
          },
        },
      ],
      order: [
        { tile_id: "chart", title: "在职人数", from: 2, to: 1 },
        { tile_id: "intro", title: "人数比上月增加 10 人。", from: 1, to: 2 },
        { tile_id: "notes", title: "来源说明", from: 3, to: 3 },
      ],
    };
    harness.server.answers.executeAgentProposalFn = () =>
      settle({
        status: "executed",
        change: undefined,
        title: writeHeadline(change),
        result: { board_id: "b1" },
      });
    const { view, press, visited } = await openThread(withProposal({ change }));
    const text = view.getByRole("region", { name: "原正文第 3 段" });
    expect(text.textContent).toContain("原文人数上升 10 人。改为人数比上月增加 10 人。");
    expect(view.getByText(/正文中的数据未重新核对/).textContent).toContain("不随数据权限裁剪");
    expect(view.getByText(/替换仅影响本报告，原视图保持不变/)).toBeTruthy();
    const pair = view.getByRole("region", { name: "原第 2 项 · 替换视图" });
    expect(pair.textContent).toContain("引用已有视图 · 表格 · 随数据更新");
    expect(pair.textContent).toContain("从卡片新建视图（团队共享） · 按部门排行 · 固定不变");
    expect([...pair.querySelectorAll("code")].map((n) => n.textContent)).toEqual([
      "view_old",
      "run_new",
    ]);
    expect(rowsOf(view.getByRole("region", { name: "调整后顺序" }))).toEqual([
      "1.在职人数原第 2 项",
      "2.人数比上月增加 10 人。原第 1 项",
      "3.来源说明",
    ]);
    expect(view.queryByRole("button", { name: "修改文字" })).toBeNull();
    expect(harness.called("executeAgentProposalFn")).toEqual([]);
    await press("应用修改");
    expect(harness.called("executeAgentProposalFn")).toEqual([
      { id: "p1", expect_digest: change.digest },
    ]);
    await press("打开原件");
    expect(visited).toEqual(["/boards/b1"]);
  });

  test("看板重排保留格位，另一个已有视图仍是引用，有本地草稿时不能应用", async () => {
    const change: WriteChange = {
      ...revision,
      layout_mode: "grid",
      tiles: [],
      unscoped_text: undefined,
      replacements: [
        {
          tile_id: "chart",
          position: 2,
          before: { kind: "view", title: "人数", view_id: "v1", follows: "live" },
          after: {
            kind: "view",
            title: "流动率",
            view_id: "v2",
            follows: "custom",
            logic_mode: "pinned",
            vintage_mode: "latest",
            clock_mode: "relative",
          },
        },
      ],
      order: [
        { tile_id: "chart", title: "流动率", from: 2, to: 1 },
        { tile_id: "text", title: "说明", from: 1, to: 2 },
      ],
    };
    const { view } = await openThread(withProposal({ change }), false, "b1");
    expect(view.getByText(/格位大小不变/).textContent).toContain("替换仅影响本看板");
    const pair = view.getByRole("region", { name: "原第 2 项 · 替换视图" });
    expect(pair.textContent).toContain("引用已有视图 · 口径：固定为现在的口径");
    expect(pair.textContent).not.toContain("新建");
    expect(view.queryByText(/正文中的数据/)).toBeNull();
    expect(view.getByText(/当前页有未保存的修改/)).toBeTruthy();
    expect((view.getByRole("button", { name: "应用修改" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect((view.getByRole("button", { name: "忽略" }) as HTMLButtonElement).disabled).toBe(false);
  });

  test("旧版纯正文提案仍按报告中的段落编号确认", async () => {
    const { view } = await openThread(withProposal({ change: { ...revision, mode: "edit_text" } }));
    expect(view.getByRole("region", { name: "正文第 3 段" })).toBeTruthy();
    expect(view.queryByText(/原视图|调整后顺序/)).toBeNull();
    expect(view.getByRole("button", { name: "应用修改" })).toBeTruthy();
  });

  test("看板提案展示每段文字的完整正文；共享看板的文字另作提醒", async () => {
    const board = (patch: object): WriteChange => ({
      kind: "board.write",
      digest: "d1",
      effect: "mutate",
      title: "周会",
      editable: ["title", "description"],
      mode: "create",
      board_title: "周会",
      preset: "dashboard",
      visibility: "shared",
      tiles: [
        { kind: "view", title: "在职人数", view_id: "view_a", follows: "live" },
        {
          kind: "view",
          title: "人员流动",
          follows: "live",
          opens: { view: "chart", summary: "排行条（净增）" },
        },
        {
          kind: "view",
          title: "在职人数",
          follows: "custom",
          logic_mode: "pinned",
          vintage_mode: "latest",
          clock_mode: "relative",
        },
        { kind: "markdown", content: "## 结论\n\n研发**减少** 12 人" },
      ],
      ...patch,
    });
    const { view } = await openThread(withProposal({ change: board({ unscoped_text: true }) }));
    const card = view.getByRole("region", { name: "提案 · 新建看板「周会」" });
    expect(card.querySelector("strong")?.textContent).toBe("减少");
    expect(rowsOf(view.getByRole("region", { name: "内容（4 项）" })).slice(0, 3)).toEqual([
      "视图在职人数第 1 项随数据更新引用",
      "视图人员流动排行条（净增） · 随数据更新新建",
      "视图在职人数第 3 项口径：固定为现在的口径 · 数据版本：始终用最新数据 · 观察时点：随数据往后推新建",
    ]);
    expect(view.getByRole("alert").textContent).toBe(
      "团队共享看板的标题、说明与文字内容会按原文向所有查看者展示，不随权限裁剪，请确认不含越权数据",
    );
    expect(card.textContent).not.toContain("view_a");
    harness.rtl.fireEvent.click(view.getByRole("button", { name: "核对引用的视图标识" }));
    expect(card.textContent).toContain("view_a");
    expect(view.getByRole("button", { name: "新建看板" })).toBeTruthy();
    harness.reset();

    const added = await openThread(
      withProposal({ change: board({ mode: "add_tile", editable: [], visibility: "private" }) }),
    );
    expect(added.view.queryByRole("alert")).toBeNull();
    expect(added.view.getByRole("button", { name: "添加" })).toBeTruthy();
    expect(added.view.queryByRole("button", { name: "修改文字" })).toBeNull();
    harness.reset();

    const dropped = await openThread(
      withProposal({ change: { ...savedView, comparison_dropped: true } }),
    );
    expect(dropped.view.getByRole("alert").textContent).toBe(
      "原卡片的一次性诊断对比无法随视图持久化，保存后仅保留当前侧主结果",
    );
  });

  test("指标提案写明口径与差异；发布为官方指标还列出发布目标与核对基准", async () => {
    const define: WriteChange = {
      kind: "metric.define",
      digest: "d1",
      effect: "mutate",
      title: "在职人数",
      editable: ["title", "description"],
      revised: true,
      domain: "人员规模",
      head: recipe,
      sql: { blocks: [{ text: "SELECT 1;" }] },
      reading,
      revision_diff: diff,
    };
    const defined = await openThread(withProposal({ change: define }));
    const card = () => defined.view.getByRole("region", { name: /^提案/ });
    expect(card().textContent).toContain("人员规模");
    expect(card().textContent).toContain("员工月末快照");
    expect(card().textContent).toContain("与上一版的差异");
    expect(card().textContent).not.toContain("与原指标的差异");
    expect(card().textContent).not.toContain("上一版本当前无权查看");
    expect(defined.view.getByRole("button", { name: "保存修订" })).toBeTruthy();
    await defined.press("完整定义");
    expect(card().querySelector("[data-sql]")?.textContent).toBe("SELECT 1;");
    await defined.press("YAML");
    expect(card().querySelector("[data-recipe]")?.textContent).toContain(recipe.id);
    await defined.press("SQL");
    harness.reset();
    const unseen = await openThread(
      withProposal({ change: { ...define, revision_diff: undefined } }),
    );
    expect(unseen.view.getByText("上一版本当前无权查看，以下为新版本的完整定义")).toBeTruthy();
    harness.reset();

    const figure = {
      clock: { kind: "point", at: "2026-11" },
      params: {},
      column: "headcount",
      org_scope: { kind: "all" },
    } as const;
    const certify: WriteChange = {
      kind: "metric.certify",
      digest: "d1",
      effect: "mutate",
      title: "官方在职人数",
      editable: ["title", "description"],
      subject: { id: "headcount_custom", version: "1", title: "在职人数" },
      as: { id: "official_headcount", version: "2", title: "官方在职人数", domain: "人员规模" },
      head: recipe,
      sql: { blocks: [{ text: "SELECT 1;" }] },
      reading,
      diff,
      evidence: [
        {
          basis: "attested",
          figure: { ...figure, row_where: { org: "Org A" } },
          expect: 1200,
          decimals: 0,
        },
        { basis: "snapshot", figure, value: 2000 },
      ],
    };
    const { view, press } = await openThread(withProposal({ change: certify }));
    expect(view.getByText("official_headcount")).toBeTruthy();
    await press("完整定义");
    expect(
      view.getByRole("region", { name: /^提案/ }).querySelector("[data-sql]")?.textContent,
    ).toBe("SELECT 1;");
    const checks = rowsOf(view.getByRole("region", { name: "核对基准" }));
    expect(checks).toEqual([
      "在职人数1,200外部核对，精确值2026年11月 · Org A · 全部组织",
      "在职人数2,000回归快照2026年11月 · 全部组织",
    ]);
    expect(view.getByRole("button", { name: "发布" })).toBeTruthy();
    // The fields take the place of the lines they edit.
    await press("修改文字");
    expect(view.queryByText("官方在职人数")).toBeNull();
  });
});

describe("存为看板", () => {
  const unnamed = cardOf("run_unnamed", { title: "临时口径", trust_badge: "derived" });
  unnamed.view_spec = {
    ...unnamed.view_spec,
    metrics: [{ unit_id: "local_0a1b2c3d", local: true }],
  };
  const turns = [
    asked(1, "人数如何"),
    answered(2, [cardOf("run_plain"), unnamed, comparedCardOf("run_compared")], {
      content: "结论在此。",
    }),
  ];
  async function openDialog(shown = turns) {
    const boards: string[] = [];
    const page = await harness.mount(
      <modules.CrystallizeBriefDialog
        onOpenBoard={(board) => boards.push(board.id)}
        open
        onClose={() => {}}
        sessionId="s1"
        title="人数简报"
        turns={shown}
      />,
    );
    const piece = (kind: string) => [...document.querySelectorAll(`[data-piece="${kind}"]`)];
    return { ...page, boards, piece };
  }

  const created = () => ({ id: "board_new", title: "人数简报" });

  test("说明每项内容会变成什么，一次提交所选内容的位置，不提交内容本身", async () => {
    harness.server.answers.crystallizeBriefFn = created;
    const { view, piece, press, boards, client } = await openDialog();
    client.setQueryData(queryKeys.personalMetrics, []);
    expect(piece("card").map((li) => li.textContent)).toEqual([
      "卡片 run_plain",
      "临时口径",
      "卡片 run_compared不支持存为视图",
    ]);
    expect(view.getAllByRole("checkbox").map((box) => box.getAttribute("aria-checked"))).toEqual([
      "true",
      "true",
      "false",
      "false",
    ]);
    await press("存为看板");
    expect(client.getQueryState(queryKeys.personalMetrics)?.isInvalidated).toBe(true);
    expect(harness.called("crystallizeBriefFn")).toEqual([
      {
        session_id: "s1",
        title: "人数简报",
        preset: "dashboard",
        layout_mode: "grid",
        visibility: "private",
        items: [
          { kind: "card", turn_id: 2, run_id: "run_plain" },
          { kind: "card", turn_id: 2, run_id: "run_unnamed" },
        ],
      },
    ]);
    expect(boards).toEqual(["board_new"]);
  });

  test("对话可存为持续更新的分析报告，切换排版不会联动定稿", async () => {
    harness.server.answers.crystallizeBriefFn = created;
    const { view, click, press } = await openDialog();
    await click(view.getByRole("checkbox", { name: "结论在此。" }));
    await click(view.getByRole("radio", { name: "分析报告" }));
    expect(view.getAllByRole("checkbox")[0]).toBe(
      view.getByRole("checkbox", { name: "结论在此。" }),
    );
    await press("存为报告");
    expect(harness.called("crystallizeBriefFn")[0]).toMatchObject({
      layout_mode: "document",
      preset: "dashboard",
      items: [
        { kind: "prose", turn_id: 2 },
        { kind: "card", turn_id: 2, run_id: "run_plain" },
        { kind: "card", turn_id: 2, run_id: "run_unnamed" },
      ],
    });
  });

  test("可跳过任一内容；失败说明原因，重试提交同样的选择", async () => {
    harness.server.answers.crystallizeBriefFn = () => {
      throw new Error("服务繁忙");
    };
    const { view, press, click, boards } = await openDialog();
    await click(view.getByRole("checkbox", { name: "临时口径" }));
    await click(view.getByRole("checkbox", { name: "结论在此。" }));
    await press("存为看板");
    expect(view.getByRole("alert").textContent).toBe("服务繁忙");
    expect(boards).toEqual([]);
    harness.server.answers.crystallizeBriefFn = created;
    await press("存为看板");
    const [first, second] = harness.called("crystallizeBriefFn") as { items: object[] }[];
    expect(first!.items).toEqual([
      { kind: "card", turn_id: 2, run_id: "run_plain" },
      { kind: "prose", turn_id: 2 },
    ]);
    expect(second).toEqual(first);
    expect(boards).toEqual(["board_new"]);
  });

  test("同名卡片用已展示的时点区分，不发起额外查询", async () => {
    const cards = ["2026-10", "2026-11"].map((at) =>
      cardOf(`run_${at}`, { title: "人数", clock: { kind: "point", at } }),
    );
    const { client, piece } = await openDialog([asked(1, "人数"), answered(2, cards)]);
    for (const payload of cards)
      client.setQueryData(queryKeys.shownCards.detail(payload.run_id), { payload, stale: false });
    await harness.rtl.waitFor(() => expect(piece("card")[0]?.textContent).toContain("2026年10月"));
    expect(piece("card")[1]?.textContent).toContain("2026年11月");
    expect(harness.called("getShownCardFn")).toHaveLength(0);
  });

  test("完整可读的短正文没有多余的展开操作", async () => {
    const { view } = await openDialog([
      asked(1, "人数"),
      answered(2, [cardOf("run_plain")], { content: "本月人数稳定。" }),
    ]);
    expect(view.getByRole("checkbox", { name: "本月人数稳定。" })).toBeTruthy();
    expect(view.queryByRole("button", { name: "展开查看完整正文" })).toBeNull();
  });

  test("正文可展开核对原文，只有主动选中并共享时才提示权限风险", async () => {
    const content = `${"第一段。".repeat(30)}\n\n**末段** 具体数字 1234`;
    const { view, click, press } = await openDialog([
      asked(1, "人数"),
      answered(2, [cardOf("run_plain")], { content }),
    ]);
    expect(document.body.textContent).not.toContain("末段");
    await press("展开查看完整正文");
    expect(view.getByText("末段").tagName).toBe("STRONG");
    expect(document.body.textContent?.match(/第一段。/g)).toHaveLength(30);
    await press("收起正文");
    expect(document.body.textContent).not.toContain("末段");
    const warning = () => view.queryByRole("alert")?.textContent;
    const prose = view.getByRole("checkbox", { name: /第一段/ });
    await click(view.getByRole("radio", { name: "团队共享" }));
    expect(warning()).toBeUndefined();
    await click(prose);
    expect(warning()).toContain("不会按查看者的组织或数据权限裁剪");
    await click(prose);
    expect(warning()).toBeUndefined();
    await click(prose);
    await click(view.getByRole("radio", { name: "仅自己" }));
    expect(warning()).toBeUndefined();
  });

  test("归因和诊断对比不可选，没有可保存内容时禁用提交", async () => {
    const { view, click } = await openDialog([
      asked(1, "原因"),
      answered(2, [comparedCardOf("run_compared"), attributionOf("attr_a", "run_compared")]),
    ]);
    expect(view.getAllByText("不支持存为视图")).toHaveLength(2);
    for (const box of view.getAllByRole("checkbox")) {
      expect(box.getAttribute("aria-disabled")).toBe("true");
      await click(box);
      expect(box.getAttribute("aria-checked")).toBe("false");
    }
    expect(view.getByRole("status").textContent).toBe("这段对话暂无可保存的内容");
    const submit = view.getByRole("button", { name: "存为看板" });
    expect(submit.getAttribute("aria-disabled")).toBe("true");
    await click(submit);
    expect(harness.called("crystallizeBriefFn")).toHaveLength(0);
  });

  test("带业务对照的视图默认勾选，取消全部选择后禁用提交", async () => {
    const card = comparedCardOf("run_mom");
    card.view_spec.compare_to = "mom";
    const { view, click } = await openDialog([asked(1, "环比"), answered(2, [card])]);
    const box = view.getByRole("checkbox");
    expect(box.getAttribute("aria-checked")).toBe("true");
    await click(box);
    expect(view.getByRole("button", { name: "存为看板" }).getAttribute("aria-disabled")).toBe(
      "true",
    );
  });
});
