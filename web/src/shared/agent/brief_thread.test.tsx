import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { type CrystalBoxPayload, TRUST_BADGE_LABEL } from "@pa/kernel/protocol";
import type { AgentProposal, AgentTurnView, BriefBlock } from "@pa/server/console-protocol";
import { useEffect } from "react";
import {
  agentHarness,
  answered,
  asked,
  attributionOf,
  cardOf,
  comparedCardOf,
  sessionOf,
} from "../../../tests/agent_harness";
import type { BriefHost } from "./brief_host";

let harness: Awaited<ReturnType<typeof agentHarness>>;
let modules: typeof import("./BriefThread") &
  typeof import("./copilot_context") &
  typeof import("./CrystallizeBriefDialog");

beforeAll(async () => {
  harness = await agentHarness();
  modules = {
    ...(await import("./BriefThread")),
    ...(await import("./copilot_context")),
    ...(await import("./CrystallizeBriefDialog")),
  };
});
afterEach(() => harness.reset());
afterAll(() => harness.close());

const proposal = (patch: Partial<AgentProposal> = {}): AgentProposal => ({
  id: "p1",
  turn_id: 2,
  tool: "save_view",
  effect: "mutate",
  title: "存为视图「上海在职」",
  preview: [{ label: "谁能看", value: "仅自己" }],
  input: { title: "上海在职", run_id: "run_a" },
  status: "pending",
  created_at: "2026-12-01T00:00:00Z",
  ...patch,
});

/** The thread of one stored conversation, with what its host was asked to do. */
async function openThread(turns: AgentTurnView[], rerun?: BriefHost["rerun"]) {
  harness.server.sessions = [sessionOf("s1", turns)];
  const opened: [string, CrystalBoxPayload | undefined][] = [];
  const visited: string[] = [];
  const host: BriefHost = {
    inspect: (runId, payload) => void opened.push([runId, payload]),
    navigate: (href) => void visited.push(href),
    ...(rerun && { rerun }),
  };
  function Thread() {
    const { selectSession } = modules.useAgentCopilot();
    useEffect(() => selectSession("s1"), [selectSession]);
    return <modules.BriefThread host={host} />;
  }
  const page = await harness.mount(<Thread />);
  const exhibit = (id: string) => document.querySelector<HTMLElement>(`[data-exhibit="${id}"]`)!;
  return { ...page, opened, visited, exhibit };
}

const prose = (markdown: string, patch: Partial<Extract<BriefBlock, { kind: "prose" }>> = {}) =>
  ({ kind: "prose", markdown, citations: [], numbers: [], ...patch }) satisfies BriefBlock;
const exhibitOf = (evidence_id: string) => ({ kind: "exhibit", evidence_id }) satisfies BriefBlock;

describe("简报正文与证据", () => {
  const markdown = "Org A 有 1,200 人，占比 77%。";
  const grounded = prose(markdown, {
    citations: [{ evidence_id: "E1", offset: markdown.indexOf("，") }],
    numbers: [
      {
        start: markdown.indexOf("1,200"),
        end: markdown.indexOf("1,200") + 5,
        status: "verified",
        evidence_id: "E1",
        cell: { row_index: 0, col_key: "headcount" },
      },
      { start: markdown.indexOf("77%"), end: markdown.indexOf("77%") + 3, status: "unverified" },
    ],
  });
  const turns = [
    asked(1, "人数"),
    answered(2, [cardOf("run_a")], { brief: [grounded, exhibitOf("E1")] }),
  ];
  /** Every cell lit in the page, with the exhibit that holds it. */
  const litCells = () =>
    Array.from(document.querySelectorAll('[data-highlighted-cell="true"]')).map((cell) => [
      cell.closest<HTMLElement>("[data-exhibit]")!.dataset.exhibit,
      cell.textContent,
    ]);

  test("悬停或点击已核对的数字，突出对应证据并指出单元格；移开后复原", async () => {
    const { view, exhibit, click } = await openThread([
      turns[0]!,
      answered(2, [cardOf("run_a"), cardOf("run_b")], {
        brief: [grounded, exhibitOf("E1"), exhibitOf("E2")],
      }),
    ]);
    // An exhibit goes by its id only where the text calls it by that.
    expect(exhibit("E1").querySelector("header")!.textContent).toContain("E1");
    expect(exhibit("E2").querySelector("header")!.textContent).not.toContain("E2");
    const number = view.getByRole("button", { name: "1,200" });
    expect(number.dataset.number).toBe("verified");
    expect(exhibit("E1").dataset.highlighted).toBeUndefined();

    await harness.rtl.act(async () => void harness.rtl.fireEvent.mouseEnter(number));
    expect(exhibit("E1").dataset.highlighted).toBe("true");
    expect(exhibit("E1").querySelector("[data-bound-cell]")?.textContent).toBe(
      "Org A · 在职人数 = 1,200",
    );
    expect(litCells()).toEqual([["E1", "1,200"]]);
    await harness.rtl.act(async () => void harness.rtl.fireEvent.mouseLeave(number));
    expect(exhibit("E1").dataset.highlighted).toBeUndefined();
    expect(litCells()).toEqual([]);

    await click(number);
    expect(document.activeElement).toBe(exhibit("E1"));
    expect(exhibit("E1").dataset.highlighted).toBe("true");
    expect(litCells()).toEqual([["E1", "1,200"]]);
    await harness.rtl.act(async () => exhibit("E1").blur());
    expect(exhibit("E1").dataset.highlighted).toBeUndefined();
    expect(litCells()).toEqual([]);
  });

  test("未核对的数字只作弱提示，不指向任何证据", async () => {
    const { view, exhibit, click } = await openThread(turns);
    const number = view.getByRole("button", { name: "77%" });
    expect(number.dataset.number).toBe("unverified");
    expect(number.getAttribute("aria-description")).toContain("没有在引用的卡片里直接找到");
    await click(number);
    expect(view.getByText("这个数字没有在引用的卡片里直接找到，请以卡片为准")).toBeDefined();
    expect(exhibit("E1").dataset.highlighted).toBeUndefined();
  });

  test("引用标记定位到同一轮的卡片；没有展示的证据改为直接打开那次运行", async () => {
    const hidden = answered(4, [cardOf("run_b")], { brief: [], cards: [] });
    hidden.evidence![0]!.evidence_id = "E2";
    hidden.evidence![0]!.presented = false;
    hidden.brief = [
      prose("另见。", {
        citations: [
          { evidence_id: "E1", offset: 2 },
          { evidence_id: "E2", offset: 2 },
        ],
      }),
    ];
    const { view, exhibit, click, opened } = await openThread([
      ...turns,
      asked(3, "还有吗"),
      hidden,
    ]);
    const [first, second] = view.getAllByRole("button", { name: "查看证据 E1" });
    await click(first!);
    expect(document.activeElement).toBe(exhibit("E1"));
    await click(second!);
    expect(exhibit("E1").dataset.highlighted).toBe("true");
    expect(opened).toEqual([]);
    await click(view.getByRole("button", { name: "查看证据 E2" }));
    expect(opened).toEqual([["run_b", undefined]]);
  });

  test("原始 HTML 只作文字，外链与图片不生效，宽表可横向滚动", async () => {
    const text =
      "<img src=x onerror=alert(1)> [外链](https://evil.example/a) ![图](https://evil.example/b)\n\n| 列 |\n| - |\n| 1 |";
    const { view } = await openThread([asked(1, "?"), answered(2, [], { brief: [prose(text)] })]);
    const brief = view.getByRole("article", { name: "AI 回答" });
    expect(brief.querySelector("img, a, script")).toBeNull();
    expect(brief.textContent).toContain("<img src=x onerror=alert(1)>");
    expect(brief.querySelector("table")?.parentElement?.className).toContain("overflow-x-auto");
  });
});

describe("证据卡片", () => {
  test("精调把卡片交给宿主，简报中的卡片保持原样", async () => {
    const card = cardOf("run_a", { can_drilldown: true });
    const { opened, press, exhibit, view } = await openThread([
      asked(1, "人数"),
      answered(2, [card]),
    ]);
    expect(view.getByRole("img", { name: /AI 看不到/ })).toBeTruthy();
    await press("调整");
    expect(opened.map(([id]) => id)).toEqual(["run_a"]);
    expect(exhibit("E1").textContent).toContain("卡片 run_a");
  });

  test("同一指标的多张卡片以分组、对比方式与时点相区分", async () => {
    const byLevel = comparedCardOf("run_b");
    byLevel.columns = byLevel.columns.map((c) => (c.key === "org" ? { ...c, title: "职级" } : c));
    const whole = cardOf("run_c", { rows: [{ headcount: { value: 2000 } }] });
    whole.columns = whole.columns.filter((c) => c.role === "measure");
    const cards = [cardOf("run_a"), byLevel, whole];
    const { exhibit } = await openThread([asked(1, "人数"), answered(2, cards)]);
    const slices = ["E1", "E2", "E3"].map(
      (id) => exhibit(id).querySelector("[data-exhibit-slice]")?.textContent,
    );
    expect(slices).toEqual(["按组织 · 2026年11月", "按职级 · 环比 · 2026年11月", "2026年11月"]);
  });

  test("分组说明不提表格里省去的编码列", async () => {
    const coded = cardOf("run_a", {
      rows: [{ org_code: { value: "rd" }, org: { value: "研发" }, headcount: { value: 1200 } }],
    });
    const org = coded.columns.find((c) => c.key === "org")!;
    coded.columns = [{ ...org, key: "org_code", title: "组织编码" }, ...coded.columns];
    const { exhibit } = await openThread([asked(1, "人数"), answered(2, [coded])]);
    expect(exhibit("E1").querySelector("[data-exhibit-slice]")?.textContent).toBe(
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
    expect(slice("E1")).not.toContain("官方");
    expect(slice("E2")).toEndWith(TRUST_BADGE_LABEL.derived);
  });

  test("数据版本已更新时可按最新重跑，新结果在别处打开而不替换证据", async () => {
    const turn = answered(2, [cardOf("run_a")]);
    turn.cards = turn.cards.map((card) => ({ ...card, stale_publication: true }) as typeof card);
    harness.server.answers.rerunCardFn = () => cardOf("run_latest");
    const { opened, press, exhibit } = await openThread([asked(1, "人数"), turn]);
    await press("查看最新结果");
    expect(harness.called("rerunCardFn")).toEqual([{ run_id: "run_a", pin_mode: "latest" }]);
    expect(opened.map(([id]) => id)).toEqual(["run_latest"]);
    expect(exhibit("E1").textContent).toContain("卡片 run_a");
  });

  test("归因作为证据直接展示拆解，可切换维度，并能打开它解释的卡片", async () => {
    const attribution = attributionOf("attr_a", "run_a");
    const turn = answered(2, [attribution]);
    turn.cards = turn.cards.map((card) => ({ ...card, stale_publication: true }) as typeof card);
    const { opened, press, exhibit } = await openThread([asked(1, "为什么涨"), turn]);
    const shown = exhibit("E1");
    expect(shown.getAttribute("aria-label")).toBe("证据 E1 · 卡片 run_a · 归因拆解");
    expect(shown.textContent).toContain("1,980 → 2,000");
    expect(shown.querySelector('[data-slice="Org A"]')?.textContent).toContain("+20");
    expect(shown.textContent).toContain("职级：受隐私保护，不可分解");
    expect(shown.textContent).toContain("数据已更新");
    // Shown as it was cited: neither its measure nor its data can be changed here.
    expect(shown.querySelector('[aria-label="归因指标"]')).toBeNull();
    expect(shown.textContent).not.toContain("查看最新结果");
    await press("打开原卡片");
    expect(opened).toEqual([["run_a", undefined]]);
  });

  test("没有展示的归因从引用处打开它解释的卡片", async () => {
    const turn = answered(2, [attributionOf("attr_a", "run_a")], {
      cards: [],
      brief: [prose("见此。", { citations: [{ evidence_id: "E1", offset: 2 }] })],
    });
    const { opened, press } = await openThread([asked(1, "为什么涨"), turn]);
    await press("查看证据 E1");
    expect(opened).toEqual([["run_a", undefined]]);
  });

  test("不可用的卡片说明原因", async () => {
    const turn = answered(2, [cardOf("run_a")], {
      cards: [{ run_id: "run_a", unavailable: true, reason: "该卡片已过期" }],
    });
    const { view } = await openThread([asked(1, "人数"), turn]);
    expect(view.getByText(/该卡片已过期/).textContent).toBe("E1该卡片已过期");
  });
});

describe("一轮的其余部分", () => {
  test("已隐藏的轮次只显示提示，不泄露过程、正文、证据与提案", async () => {
    const turn = answered(2, [cardOf("run_secret")], {
      content: "当前账号权限已变更，该历史回复已隐藏",
      redacted: true,
      trace: [{ kind: "narration", text: "机密过程" }],
      brief: [prose("机密正文"), exhibitOf("E1")],
      proposals: [proposal({ title: "机密提案" })],
    });
    await openThread([asked(1, "人数"), turn]);
    const notice = document.querySelector('[data-redacted="true"]')!;
    expect(notice.textContent).toBe("当前账号权限已变更，该历史回复已隐藏");
    expect(document.body.textContent).not.toMatch(/机密|run_secret/);
    expect(document.querySelector("[data-trace], [data-exhibit], [data-proposal]")).toBeNull();
  });

  test("分析过程默认收起，展开后列出步骤、证据与用时，不含模型的思考草稿", async () => {
    const turn = answered(2, [cardOf("run_a")], {
      proposals: [proposal()],
      trace: [
        { kind: "reasoning", text: "先看目录" },
        {
          kind: "tool",
          call_id: "c1",
          tool: "query",
          title: "查询人数",
          status: "succeeded",
          duration_ms: 340,
          evidence_id: "E1",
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
      brief: [prose("好了")],
    });
    const { view, press } = await openThread([asked(1, "人数"), turn]);
    await press("分析过程 · 3 步");
    expect(view.queryByText("先看目录")).toBeNull();
    expect(view.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "查询人数卡片 run_aE1已完成",
      "提议存为视图「上海在职」已完成1.3 秒",
      "再查一次未成功",
    ]);
  });

  test("分析途中只显示正在做的一步，不展开过程", async () => {
    const { view } = await openThread([asked(1, "人数"), answered(2, [], { status: "running" })]);
    const [turn] = harness.server.followed;
    await turn!.send(
      { type: "turn_state", turn_id: 2, status: "running", seq: 1 },
      { type: "reasoning_delta", delta: "先看目录", seq: 2 },
    );
    expect(view.getByRole("status").textContent).toBe("正在思考");
    const call = { call_id: "c1", tool: "query", title: "查询数据" };
    await turn!.send({ type: "tool_status", ...call, status: "running", seq: 3 });
    expect(view.getByRole("button", { name: "正在查询数据" })).toBeTruthy();
    await turn!.send({ type: "tool_status", ...call, status: "succeeded", seq: 4 });
    expect(view.getByRole("button", { name: "正在思考" })).toBeTruthy();
    await turn!.send({ type: "text_delta", delta: "上海有", seq: 5 });
    expect(view.getByRole("button", { name: "正在回答" })).toBeTruthy();
    expect(view.queryByText("先看目录")).toBeNull();
  });

  test("澄清选项直接提交所选提问；不是最后一轮的选项不可再选", async () => {
    const question = {
      kind: "clarification" as const,
      question: "看哪个范围？",
      options: [
        { label: "上海", prompt: "只看上海的在职人数" },
        { label: "全国", prompt: "看全国的在职人数" },
      ],
    };
    const { view } = await openThread([
      asked(1, "人数"),
      answered(2, [], { brief: [question] }),
      asked(3, "看全国的在职人数"),
      answered(4, [], { brief: [question] }),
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

  test("下一步分析只在最后一轮出现：可交给 AI，也可只看重算后的卡片", async () => {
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
    const reruns: string[] = [];
    const { view, press } = await openThread(
      [asked(1, "人数"), answered(2, [cardOf("run_a")], { followups: [...followups] })],
      async (followup) => void reruns.push(followup.label),
    );
    // An attribution yields no card to tune, so it is only asked of the agent.
    expect(view.getByRole("button", { name: "归因拆解" })).toBeTruthy();
    expect(view.queryByRole("button", { name: "只看卡片：归因拆解" })).toBeNull();
    await press("只看卡片：看同比");
    expect(reruns).toEqual(["看同比"]);
    expect(harness.server.started).toEqual([]);
    harness.server.receipt = { session_id: "s1", title: "", turn_id: 4, status: "running" };
    await press("看同比");
    expect(harness.server.started).toMatchObject([{ message: "同比如何" }]);
  });
});

describe("提案", () => {
  const withProposal = (patch: Partial<AgentProposal>) => [
    asked(1, "存一下"),
    answered(2, [], {
      brief: [{ kind: "proposal", proposal_id: "p1" }],
      proposals: [proposal(patch)],
    }),
  ];
  const settle = (patch: Partial<AgentProposal>) => {
    harness.server.sessions = [sessionOf("s1", withProposal(patch))];
    return proposal(patch);
  };

  test("确认后按服务端结果显示已完成，并可前往新建的视图", async () => {
    harness.server.answers.executeAgentProposalFn = () =>
      settle({ status: "executed", result: { view_id: "view_new" } });
    const { view, press, visited } = await openThread(withProposal({}));
    expect(view.getByText("待确认")).toBeTruthy();
    expect(view.getByText("仅自己")).toBeTruthy();
    await press("存为视图");
    expect(harness.called("executeAgentProposalFn")).toEqual([{ id: "p1" }]);
    expect(view.getByText("已完成")).toBeTruthy();
    expect(view.queryByText("待确认")).toBeNull();
    expect(view.queryByRole("button", { name: "存为视图" })).toBeNull();
    await press("打开视图");
    expect(visited).toEqual(["/studio?artifact=view_new"]);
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
      { id: "p1", overrides: { title: "上海在职人数" } },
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

  test("忽略后不可再执行；破坏性更改以醒目样式区分，执行后不给跳转", async () => {
    harness.server.answers.dismissAgentProposalFn = () => settle({ status: "dismissed" });
    const { view, press } = await openThread(
      withProposal({ effect: "destructive", input: { action: "archive", view_id: "view_a" } }),
    );
    expect(view.getByText("待确认")).toBeTruthy();
    expect(view.queryByRole("button", { name: "修改文字" })).toBeNull();
    expect(view.getByRole("button", { name: "归档" })).toBeTruthy();
    await press("忽略");
    expect(harness.called("dismissAgentProposalFn")).toEqual([{ id: "p1" }]);
    expect(view.getByText("已忽略")).toBeTruthy();
    expect(view.queryByRole("button", { name: "归档" })).toBeNull();
  });
});

describe("存为看板", () => {
  const unnamed = cardOf("run_unnamed", { title: "临时口径", trust_badge: "derived" });
  unnamed.view_spec = { ...unnamed.view_spec, metrics: [{ unit_id: "metric_0a1b2c3d" }] };
  const turns = [
    asked(1, "人数如何"),
    answered(2, [cardOf("run_plain"), unnamed, comparedCardOf("run_compared")], {
      brief: [prose("结论在此。"), exhibitOf("E1"), exhibitOf("E2"), exhibitOf("E3")],
    }),
  ];
  async function openDialog(shown = turns) {
    const boards: string[] = [];
    let saves = 0;
    harness.server.answers.saveArtifactFn = () => ({ id: `view_${++saves}` });
    const page = await harness.mount(
      <modules.CrystallizeBriefDialog
        onOpenBoard={(id) => boards.push(id)}
        onOpenChange={() => {}}
        open
        title="人数简报"
        turns={shown}
      />,
    );
    const piece = (kind: string) => [...document.querySelectorAll(`[data-piece="${kind}"]`)];
    return { ...page, boards, piece };
  }

  test("普通与临时配方卡片存为视图，对比卡片默认转为静态摘要，叙述成为文本", async () => {
    harness.server.answers.createBoardFn = () => ({ id: "board_new", title: "人数简报" });
    const { view, piece, press, boards } = await openDialog();
    expect(piece("card").map((li) => li.textContent)).toEqual([
      "卡片 run_plain",
      "临时口径同时存为我的指标",
    ]);
    expect(piece("comparison")[0]!.textContent).toBe("卡片 run_compared保留为文字摘要");
    for (const box of view.getAllByRole("checkbox"))
      expect(box.getAttribute("aria-checked")).toBe("true");
    await press("存为看板");
    expect(harness.called("saveArtifactFn")).toMatchObject([
      { run_id: "run_plain", visibility: "private", vintage_mode: "latest" },
      { run_id: "run_unnamed", title: "临时口径" },
    ]);
    const [created] = harness.called("createBoardFn") as {
      preset: string;
      tiles: { kind: string; artifact_id?: string; markdown_text?: string }[];
    }[];
    expect(created).toMatchObject({
      title: "人数简报",
      preset: "dashboard",
      visibility: "private",
    });
    expect(created!.tiles.map((t) => t.artifact_id ?? t.kind)).toEqual([
      "markdown",
      "view_1",
      "view_2",
      "markdown",
    ]);
    expect(created!.tiles[3]!.markdown_text).toContain("对比 2026年10月");
    expect(boards).toEqual(["board_new"]);
  });

  test("可跳过对比卡片与任一内容；建板失败后重试不重复存视图", async () => {
    harness.server.answers.createBoardFn = () => {
      throw new Error("服务繁忙");
    };
    const { view, press, click, boards } = await openDialog();
    await click(view.getByRole("checkbox", { name: "卡片 run_compared" }));
    await click(view.getByRole("checkbox", { name: "结论在此。" }));
    await press("存为看板");
    expect(view.getByRole("alert").textContent).toContain("服务繁忙");
    expect(boards).toEqual([]);
    harness.server.answers.createBoardFn = () => ({ id: "board_new", title: "人数简报" });
    await press("存为看板");
    expect(harness.called("saveArtifactFn")).toHaveLength(2);
    const [attempt] = harness.called("createBoardFn") as { tiles: unknown[] }[];
    expect(attempt!.tiles).toHaveLength(2);
    expect(boards).toEqual(["board_new"]);
  });

  test("归因同样保留为文字摘要，也可以不放入看板；全部不选则不能保存", async () => {
    harness.server.answers.createBoardFn = () => ({ id: "board_new", title: "人数简报" });
    const { view, piece, press, click } = await openDialog([
      asked(1, "为什么涨"),
      answered(2, [cardOf("run_plain"), attributionOf("attr_a", "run_plain")]),
    ]);
    expect(piece("attribution")[0]!.textContent).toContain("保留为文字摘要");
    const boxes = view.getAllByRole("checkbox");
    for (const box of boxes) await click(box);
    const submit = view.getByRole("button", { name: "存为看板" }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    for (const box of boxes) await click(box);
    await press("存为看板");
    expect(harness.called("saveArtifactFn")).toHaveLength(1);
    expect(harness.called("createBoardFn")).toMatchObject([
      {
        tiles: [{ artifact_id: "view_1" }, { markdown_text: expect.stringContaining("Org A +20") }],
      },
    ]);
  });

  test("某张视图保存失败时指明是哪一张", async () => {
    const { view, press } = await openDialog();
    harness.server.answers.saveArtifactFn = ({ run_id }: { run_id: string }) => {
      if (run_id === "run_unnamed") throw new Error("运行已过期");
      return { id: "view_1" };
    };
    await press("存为看板");
    expect(view.getByRole("alert").textContent).toBe("存为视图「临时口径」失败：运行已过期");
    expect(harness.called("createBoardFn")).toEqual([]);
  });
});
