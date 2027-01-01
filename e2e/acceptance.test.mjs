import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { Database } from "bun:sqlite";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { startSmtpFixture } from "./smtp_fixture.mjs";

const { DuckDBInstance } = createRequire(new URL("../server/package.json", import.meta.url))(
  "@duckdb/node-api",
);

const root = new URL("../", import.meta.url);
const password = randomBytes(24).toString("hex");
const adminEmail = "admin@example.test";
const zeroPackAdminEmail = "zero-pack@example.test";
const viewerEmail = "viewer@example.test";
const savedTitle = "验收卡片 · 在职人数";
const derivedCardTitle = "上海在职人数";
const certifiedUnitId = "shanghai_active_headcount";
const certifiedUnitTitle = "上海在职人数（验收积木）";
const agentAnswerText = "已完成上海地区在职人数派生分析，并展示与官方全量口径的基线对比。";
const briefBoardTitle = "验收对话看板";
const proposedViewTitle = "验收提案视图";
const ASK_DERIVED = "请帮我查看上海在职人数并与官方口径对比";
const ASK_PROPOSAL = "给出最新一期并帮我存成视图";
const ASK_DIRECT_EDIT = "把说明改成：";
const ASK_REPORT_EDIT = "月报里这两段重复了，只精简第二段，保留数字";
const reportOriginal = "本月末在职人数与上月末相比增加了六人。";
const reportRevision = "本月末在职人数净增六人。";
const originalView = "各组织在职人数";
const replacementView = "近 12 个月人员流动";
const ASK_REPORT_REVISE = `把「${originalView}」换成已存视图「${replacementView}」，并把图移到文字之前`;
const ASK_UNKNOWN = "有没有现成的离职风险评分口径";
const ASK_DRIVERS = "年初至今主动离职率同比变化由什么驱动";
const turnoverRate = "ytd_voluntary_turnover_rate";
const unknownMetric = "attrition_risk_score";
const unmatchedSearch = "不存在的组织甲";
const attributionLead = "主动离职率同比变化 ";
const ASK_RECORDS = "请直接列出最新一期的在职员工名单";
const ASK_LONG = "请分段说明观察范围和对比时点";
const longOpening = Array.from(
  { length: 18 },
  (_, i) =>
    `## 分析段落 ${i + 1}\n\n按所选组织和观察期查看结果。筛选条件发生变化时，指标的计算范围也会变化。`,
).join("\n\n");
const heldLead = "目录中没有离职风险评分这一口径。";
const heldRest = "建议先与业务方确认定义，再登记为个人指标。";

const MODEL_TOOLS = [
  "board",
  "catalog",
  "certify_metric",
  "create_export",
  "define_metric",
  "explain",
  "lookup",
  "query",
  "save_view",
];
const APP_TOOLS = [
  "compare_baseline",
  "explain_card",
  "export_csv",
  "list_dimension_values",
  "metric_recipe",
  "rerun_card",
];

const button = (scope, name) => scope.getByRole("button", { name, exact: true });
/** A whole number as cards and records write it. */
const grouped = (count) => count.toLocaleString("en-US");

/** The dictionary row of the asset called `title`. */
const assetRow = (page, title) => page.getByRole("row").filter({ has: button(page, title) });
/** Picks an action from a dictionary row's menu, which shows while the row is hovered. */
async function rowAction(page, row, name) {
  await row.hover();
  await row.getByRole("button", { name: /操作：/ }).click();
  await page.getByRole("menuitem", { name, exact: true }).click();
}

/** A CrystalBox card that finished (re)computing inside `scope`. */
const readyCard = (scope) => scope.locator('article[aria-busy="false"]').first();

/** Opens the menu a board keeps its less frequent actions in, and picks one. */
const boardAction = async (page, name) => {
  await button(page, "看板操作").click();
  await page.getByRole("menuitem", { name, exact: true }).click();
};
async function openSavedViews(page) {
  await page.goto("/explore");
  await page.getByRole("tab", { name: "已存视图" }).click();
}
/** Opens the menu a conversation keeps its less frequent actions in, and picks one. */
const sessionAction = async (page, name) => {
  await button(page, "对话操作").click();
  await page.getByRole("menuitem", { name, exact: true }).click();
};
const offersFreezing = async (page) => {
  await button(page, "看板操作").click();
  await page.getByRole("menuitem", { name: "看板设置" }).waitFor();
  const offered = await page.getByRole("menuitem", { name: "定稿" }).count();
  await page.keyboard.press("Escape");
  await page.getByRole("menu").waitFor({ state: "hidden" });
  return offered === 1;
};

/** One query control of the finished card inside `scope`, by the name its pill shows. */
const controlPill = (scope, name) =>
  readyCard(scope).getByRole("region", { name: "查询控件" }).getByRole("button", { name });

/** Opens a query control of the card and returns its popup. */
async function openControl(page, scope, name, popup) {
  await controlPill(scope, name).click();
  const dialog = page.getByRole("dialog", { name: popup, exact: true });
  await dialog.waitFor();
  return dialog;
}

/** The editor has a tool strip; the embedded widget has a single query menu. */
async function addControl(page, scope, name, popup) {
  const card = readyCard(scope);
  if (await card.getAttribute("data-workspace")) {
    const direct = button(card.getByRole("toolbar", { name: "卡片操作" }), popup);
    if (await direct.count()) await direct.click();
    else await cardAction(page, card, name);
  } else {
    await button(card, "调整查询").click();
    const offers = page.getByRole("dialog", { name: "调整查询", exact: true });
    await button(offers, name).click();
  }
  const dialog = page.getByRole("dialog", { name: popup, exact: true });
  await dialog.waitFor();
  return dialog;
}

/** Waits for the finished card to go without a query control: one that is unset takes no room. */
const withoutControl = (page, scope, name) =>
  readyCard(scope)
    .getByRole("region", { name: "查询控件" })
    .filter({ hasNot: page.getByRole("button", { name }) })
    .waitFor();

/** The finished card inside `scope`, of the trust its caliber has. */
const trustedCard = (scope, trust) =>
  scope.locator(`article[aria-busy="false"][data-trust="${trust}"]`).first();

/** Opens the menu a card keeps its less frequent actions in. */
async function cardMenu(page, card, action) {
  const save =
    ["存为视图", "添加到看板"].includes(action) &&
    (await card.getAttribute("data-workspace")) !== null;
  const compact = await card.getAttribute("data-compact-tools");
  const name = save ? "保存" : compact ? "调整查询" : "更多操作";
  await button(save || compact ? page : card, name).click();
  const drawer = name === "调整查询";
  const menu = page.getByRole(drawer ? "dialog" : "menu", { name, exact: true });
  await menu.waitFor();
  return {
    menu,
    item: menu.getByRole(drawer ? "button" : "menuitem", { name: action, exact: true }),
  };
}
/** Runs an action of the card, be it named in its header or kept in its menu. */
async function cardAction(page, card, name) {
  if ((await button(card, name).count()) > 0) return button(card, name).click();
  const { item } = await cardMenu(page, card, name);
  await item.click();
}
async function offersCardAction(page, card, name) {
  if ((await button(card, name).count()) > 0) return true;
  const { menu, item } = await cardMenu(page, card, name);
  const offered = await item.count();
  await menu.page().keyboard.press("Escape");
  await menu.waitFor({ state: "hidden" });
  return offered > 0;
}
/** The menu lists eligible chart forms directly. Revisit the last one the card was drawing. */
async function selectDisplay(root, card, name) {
  if ((await card.getAttribute("data-workspace")) !== null) {
    const tabs = root.getByRole("radiogroup", { name: "结果视图" });
    const direct = tabs.getByRole("radio", { name, exact: true });
    if (await direct.count()) return direct.click();
    if (await button(card, name).count()) return button(card, name).click();
    await tabs.getByRole("radio", { name: "图表" }).click();
    await button(card, "图表类型").click();
    return root.getByRole("menuitemradio", { name, exact: true }).click();
  }
  const trigger = button(card, "显示方式");
  const form = await trigger.locator("[data-mode]").getAttribute("data-form");
  await trigger.click();
  const menu = root.getByRole("menu", { name: "显示方式" });
  if (name === "图表" && form) await menu.locator(`[data-action="form:${form}"]`).click();
  else
    await menu
      .getByRole(["分组对比", "显示差值"].includes(name) ? "menuitem" : "menuitemradio", {
        name,
        exact: true,
      })
      .click();
  await menu.waitFor({ state: "hidden" });
}

/** Reads another measure in `scope`, picked from the menu under the name of the current one. */
async function switchMeasure(page, scope, name) {
  await scope.getByRole("button", { name: /^切换指标/ }).click();
  await page.getByRole("menuitemradio", { name }).click();
}

/** The card may never fall back to a native control, on any surface. */
async function assertNoNativeControls(scope, surface) {
  assert.equal(
    await scope.locator('select, input[type="month"], details').count(),
    0,
    `${surface} must not render native select, month input or details`,
  );
}

const derivedRecipe = {
  based_on: { unit_id: "active_headcount" },
  title: derivedCardTitle,
  steps: [
    { id: "base", op: "scan", source: "employee_snapshot", time: "at(clock)" },
    {
      id: "shanghai_only",
      op: "filter",
      from: "base",
      where: "work_location = '上海'",
      label: "仅保留工作地点为上海的员工",
    },
    {
      id: "by_org",
      op: "aggregate",
      from: "shanghai_only",
      by: ["group_by"],
      measures: {
        active_headcount: {
          op: "count_distinct",
          column: "employee_id",
          title: "在职人数",
          quantity: "stock",
        },
      },
    },
  ],
};

/** The latest Shanghai headcount read straight from the published file, past the service. */
async function shanghaiHeadcount({ semanticDir }) {
  const file = join(semanticDir, "current", "employee_month_snapshot_fact.parquet");
  const duck = await DuckDBInstance.create(":memory:");
  const conn = await duck.connect();
  try {
    const reader = await conn.runAndReadAll(
      `SELECT organization_name AS org, count(DISTINCT employee_id)::INTEGER AS people
       FROM read_parquet('${file}')
       WHERE work_location = '上海'
         AND period_month = (SELECT max(period_month) FROM read_parquet('${file}'))
       GROUP BY ROLLUP (organization_name) ORDER BY people DESC, org NULLS FIRST`,
    );
    const [whole, largest] = reader.getRowObjectsJson();
    assert.equal(whole.org, null);
    return { whole: whole.people, largest };
  } finally {
    conn.closeSync();
    duck.closeSync();
  }
}

function inspectReport(_, prompt) {
  const id = prompt.match(/board_id=([^）]+)）/)?.[1];
  assert.ok(id, "改写须使用随问题发送的报告引用");
  return { calls: [["catalog", { inspect: { boards: [id] } }]] };
}

/**
 * What the model does in each turn, by the question it answers: one entry per step, given the tool
 * results of the turn so far and the prompt. `hold` keeps the stream open after the first piece of its text.
 */
const MODEL_TURNS = {
  [ASK_DIRECT_EDIT]: [
    inspectReport,
    (
      [
        {
          boards: [board],
        },
      ],
      prompt,
    ) => {
      const text = board.tiles.find((tile) => tile.kind === "markdown");
      const after = prompt.split("\n")[0].slice(ASK_DIRECT_EDIT.length);
      return {
        calls: [
          [
            "board",
            {
              action: "revise",
              board_id: board.id,
              revision: board.revision,
              edits: [{ tile_id: text.id, paragraph: 1, before: text.markdown_text.trim(), after }],
            },
          ],
        ],
      };
    },
    ([, outcome]) => {
      assert.equal(outcome.status, "executed", JSON.stringify(outcome));
      return { text: "已更新图下方的说明。" };
    },
  ],
  [ASK_REPORT_EDIT]: [
    inspectReport,
    ([{ boards }]) => {
      const [board] = boards;
      const text = board.tiles.find((tile) => tile.kind === "markdown");
      assert.deepEqual(text.paragraphs, [
        { paragraph: 1, line: 1 },
        { paragraph: 2, line: 3 },
      ]);
      assert.equal(text.markdown_text.trim(), [reportOriginal, reportOriginal].join("\n\n"));
      return {
        calls: [
          [
            "board",
            {
              action: "revise",
              board_id: board.id,
              revision: board.revision,
              edits: [
                { tile_id: text.id, paragraph: 2, before: reportOriginal, after: reportRevision },
              ],
            },
          ],
        ],
      };
    },
    ([, proposed]) => {
      assert.equal(proposed.status, "pending_user_confirmation", JSON.stringify(proposed));
      return { text: "请确认第二段的改写。" };
    },
  ],
  [ASK_REPORT_REVISE]: [
    inspectReport,
    () => ({ calls: [["catalog", { search: replacementView }]] }),
    ([{ boards }, { saved_views }]) => {
      const [board] = boards;
      const [text, figure] = board.tiles;
      assert.equal(text.kind, "markdown");
      assert.equal(figure.kind, "artifact");
      const view = saved_views.find((item) => item.title === replacementView);
      assert.ok(view, "替换须使用目录中可见的已存视图");
      return {
        calls: [
          [
            "board",
            {
              action: "revise",
              board_id: board.id,
              revision: board.revision,
              replacements: [{ tile_id: figure.id, view_id: view.id }],
              order: [figure.id, text.id],
            },
          ],
        ],
      };
    },
    ([, , proposed]) => {
      assert.equal(proposed.status, "pending_user_confirmation", JSON.stringify(proposed));
      return { text: "请确认视图替换与顺序调整。" };
    },
  ],
  [ASK_RECORDS]: [
    () => ({
      calls: [
        [
          "query",
          {
            metrics: ["active_headcount"],
            group_by: [],
            present: { records: true, kind: "people" },
          },
        ],
      ],
    }),
    ([result]) => {
      assert.equal(result.record_actions[0].kind, "people");
      assert.notEqual(result.presentation.mode, "records");
      return { text: "已按月末在职口径查询。" };
    },
  ],
  [ASK_LONG]: [
    () => ({ text: `${longOpening}\n\n## 收尾\n\n已全部生成。`, hold: longOpening.length }),
  ],
  [ASK_DERIVED]: [
    () => ({ text: "先核对目录中的官方口径。", calls: [["catalog", {}]] }),
    () => ({
      calls: [
        [
          "query",
          {
            metrics: [{ inline: derivedRecipe }],
            group_by: ["organization_name"],
            limit: 5,
            compare_to: "mom",
          },
        ],
      ],
    }),
    ([, analyzed]) => {
      assert.ok(analyzed.run_id, JSON.stringify(analyzed).slice(0, 400));
      const top = analyzed.rows.reduce((a, b) => (b.active_headcount > a.active_headcount ? b : a));
      return {
        text: `上海在职人数最多的组织是${top.organization_name}，共 ${top.active_headcount} 人。\n\n${agentAnswerText}`,
      };
    },
  ],
  [ASK_PROPOSAL]: [
    () => ({
      calls: [
        [
          "query",
          { metrics: [{ inline: derivedRecipe }], group_by: ["organization_name"], limit: 5 },
        ],
      ],
    }),
    ([{ run_id }]) => ({
      calls: [["save_view", { run_id, intent: "live", title: "助手草拟的视图名" }]],
    }),
    ([, proposed]) => {
      assert.equal(proposed.status, "pending_user_confirmation", JSON.stringify(proposed));
      return { text: "已查到最新一期，保存视图等待你确认。" };
    },
  ],
  [ASK_DRIVERS]: [
    () => ({ calls: [["query", { metrics: [turnoverRate], group_by: [], compare_to: "yoy" }]] }),
    ([{ run_id }]) => ({ calls: [["explain", { run_id }]] }),
    ([, explained]) => {
      const [dimension] = explained.dimensions ?? [];
      assert.ok(dimension?.slices.length, JSON.stringify(explained).slice(0, 400));
      const points = (explained.delta * 100).toFixed(2);
      return { text: `${attributionLead}${points} 个百分点，按${dimension.title}拆解。` };
    },
  ],
  [ASK_UNKNOWN]: [
    () => ({
      calls: [
        ["query", { metrics: [unknownMetric] }],
        ["lookup", { orgs: { search: unmatchedSearch } }],
      ],
    }),
    ([unknown]) => {
      assert.equal(unknown.diagnostics?.[0]?.code, "REFERENCE_UNKNOWN", JSON.stringify(unknown));
      return { text: heldLead + heldRest, hold: heldLead.length };
    },
  ],
};

/** In-process OpenAI-compatible `/chat/completions` SSE server that plays `MODEL_TURNS`. */
async function startMockOpenAiServer() {
  let requestCount = 0;
  let prompt = "";
  let release = () => {};

  const answer = async (req, res) => {
    requestCount += 1;
    const chunks = [];
    for await (const part of req) chunks.push(part);
    const { messages } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    assert.equal(messages[1]?.role, "user", "First non-system message must be a user message");
    const asking = messages.findLastIndex((m) => m.role === "user");
    prompt = messages[asking].content;
    // Earlier turns come back with their own calls and results, and the host's opening catalog call
    // heads the first turn without counting as a model step.
    const turn = messages
      .slice(asking + 1)
      .filter(
        (m) =>
          m.tool_call_id !== "host_catalog" &&
          !(m.role === "assistant" && m.tool_calls?.[0]?.id === "host_catalog"),
      );
    const results = turn.filter((m) => m.role === "tool").map((m) => JSON.parse(m.content));
    const steps = Object.entries(MODEL_TURNS).find(([question]) =>
      prompt.startsWith(question),
    )?.[1];
    const asked = turn.filter((m) => m.role === "assistant" && m.tool_calls).length;
    assert.ok(steps?.[asked], `No scripted step ${asked} for: ${prompt.slice(0, 200)}`);
    const { text = "", calls = [], hold } = steps[asked](results, prompt);

    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache",
    });
    const send = (delta, finish_reason = null) =>
      res.write(`data: ${JSON.stringify({ choices: [{ delta, finish_reason }] })}\n\n`);
    const split = hold ?? Math.ceil(text.length / 2);
    if (text) send({ content: text.slice(0, split) });
    if (hold !== undefined)
      await new Promise((resolve) => {
        release = resolve;
      });
    if (text.length > split) send({ content: text.slice(split) });
    const tool_calls = calls.map(([name, args], index) => ({
      index,
      id: `call_${asked}_${index}`,
      function: { name, arguments: JSON.stringify(args) },
    }));
    send(calls.length > 0 ? { tool_calls } : {}, calls.length > 0 ? "tool_calls" : "stop");
    res.end("data: [DONE]\n\n");
  };
  const server = createHttpServer((req, res) => {
    if (req.method !== "POST" || req.url !== "/chat/completions") {
      res.writeHead(404).end();
      return;
    }
    // Thrown out of here, a failed check would end the process before `main` has cleaned up.
    answer(req, res).catch((error) => {
      console.error("[MOCK MODEL]", error);
      if (!res.headersSent) res.writeHead(400);
      res.end();
    });
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    getRequestCount: () => requestCount,
    /** The newest user message, with what the host adds of the page and the objects named. */
    getPrompt: () => prompt,
    release: () => release(),
    close: () => {
      release();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

async function verifyAppIcons(page) {
  const manifestUrl = await page.locator('link[rel="manifest"]').getAttribute("href");
  const response = await page.request.get(manifestUrl);
  assert.equal(response.status(), 200);
  const manifest = await response.json();
  assert.equal(
    manifest.name,
    await page.locator('meta[name="application-name"]').getAttribute("content"),
  );
  const icons = await page
    .locator('link[rel="icon"], link[rel="apple-touch-icon"]')
    .evaluateAll((links) => links.map((link) => ({ src: link.href, sizes: link.sizes.value })));
  assert.ok(icons.some(({ sizes }) => sizes === "180x180"));
  assert.ok(icons.some(({ sizes }) => sizes === "any"));
  assert.ok(manifest.icons.some(({ purpose }) => purpose?.includes("maskable")));
  for (const { src, sizes } of [...icons, ...manifest.icons]) {
    const size = await page.evaluate(async (url) => {
      const img = new Image();
      img.src = url;
      await img.decode();
      return `${img.naturalWidth}x${img.naturalHeight}`;
    }, new URL(src, response.url()).href);
    assert.ok(sizes === "any" || sizes.split(" ").includes(size), src);
  }
}

async function login(page, path, email) {
  await page.goto(path);
  await page.waitForURL(
    (url) => url.pathname === "/login" && url.searchParams.get("redirect") === path,
  );
  await page.getByLabel("邮箱", { exact: true }).fill(email);
  await page.getByLabel("密码", { exact: true }).fill(password);
  await button(page, "登录").click();
  await page.waitForURL((url) => url.pathname + url.search === path);
}

const columnButton = (card, title) =>
  card.locator('[data-stage="table"] thead button').filter({ hasText: title });

async function verifyOfficialOverviews(page) {
  const stage = page.getByRole("region", { name: "探索结果" });
  const card = readyCard(stage);
  for (const [id, count] of Object.entries({
    headcount_plan_overview: 6,
    workforce_structure_by_level: 6,
    org_health_snapshot: 8,
    q12_engagement_overview: 7,
    ytd_turnover_overview: 8,
    monthly_workforce_flow: 7,
  })) {
    await page.goto(`/explore?view=${id}`);
    await card.locator('[data-stage="table"] thead').waitFor();
    assert.equal(await card.locator("thead th").count(), count, id);
    assert.equal(
      (await card.locator("tbody [data-drilldown-cell]").count()) > 0,
      id !== "q12_engagement_overview",
      id,
    );
    assert.equal(await button(card, "口径说明").count(), 0);
  }

  const query = card.getByRole("group", { name: "查询摘要" });
  const display = page.getByRole("radiogroup", { name: "结果视图" });
  await display.waitFor();
  const tools = card.getByRole("toolbar", { name: "卡片操作" });
  const settings = button(tools, "选择分组维度");
  await button(tools, "选择观察时点").press("ArrowRight");
  await settings.and(page.locator(":focus")).waitFor();
  assert.equal(await tools.locator('button[tabindex="0"]').count(), 1);
  assert.ok(await tools.evaluate((el) => el.scrollWidth <= el.clientWidth), "All query tools fit");
  await addControl(page, stage, "筛选", "添加筛选");
  await page.keyboard.press("Escape");
  await button(tools, "添加筛选").and(page.locator(":focus")).waitFor();
  const compare = await addControl(page, stage, "对比", "选择对比方式");
  await button(compare, "返回更多操作").press("Enter");
  await page
    .getByRole("menuitem", { name: "对比", exact: true })
    .and(page.locator(":focus"))
    .waitFor();
  await page.keyboard.press("Escape");
  await button(tools, "更多操作").and(page.locator(":focus")).waitFor();

  const description = card.getByText(/离职总数包含其他离职/);
  assert.equal(await description.count(), 0);
  await button(card, "运行依据").click();
  await description.waitFor();
  await button(card, "运行依据").click();
  await description.waitFor({ state: "hidden" });
  const sheet = page.getByRole("dialog", { name: "构成记录" });
  const customer = card.locator("tbody tr").filter({ hasText: "客户解决方案事业部" });
  for (const [name, count] of [
    ["当月离职人数", 14],
    ["当月主动离职人数", 9],
  ]) {
    const cell = customer.locator(`[data-drilldown-cell][title="查看「${name}」构成记录"]`);
    assert.equal(await cell.evaluate((el) => getComputedStyle(el).textDecorationStyle), "dotted");
    await cell.click();
    await sheet.getByText(`共 ${count} 条`, { exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await sheet.waitFor({ state: "hidden" });
  }
  assert.equal(await customer.locator('[data-drilldown-cell][title*="净增"]').count(), 0);
  const net = columnButton(card, "当月净增人数");
  const order = () => card.locator("tbody td:first-child").allTextContents();
  const before = await order();
  await net.press("Enter");
  const panel = page.getByRole("dialog", { name: "「当月净增人数」的口径", exact: true });
  await panel.waitFor();
  assert.equal(await panel.locator("[data-step]").count(), 0);
  await panel.locator("[data-reading]").waitFor();
  await button(panel, "完整定义").click();
  const netSql = panel.locator("pre[data-sql]");
  await netSql.waitFor();
  assert.match(await netSql.textContent(), /FULL OUTER JOIN/);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await button(panel, "复制 SQL").click();
  await panel.locator("[data-copied]").waitFor();
  assert.equal(
    await page.evaluate(() => navigator.clipboard.readText()),
    await netSql.textContent(),
  );
  await button(panel, "YAML").click();
  await panel.locator("pre[data-recipe]").waitFor();
  await button(panel, "复制 YAML").click();
  await panel.locator("[data-copied]").waitFor();
  assert.equal(
    await page.evaluate(() => navigator.clipboard.readText()),
    await panel.locator("pre[data-recipe]").textContent(),
  );
  await button(panel, "完整定义").click();
  await button(panel, "完整定义").click();
  await panel.locator("pre[data-recipe]").waitFor();
  await button(panel, "SQL").click();
  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "hidden" });
  assert.ok(await net.evaluate((node) => document.activeElement === node));
  assert.deepEqual(await order(), before);
  await card
    .locator("thead th")
    .filter({ hasText: "当月净增人数" })
    .getByRole("button", { name: /排序/ })
    .click();
  await card.locator("thead th[aria-sort]").filter({ hasText: "当月净增人数" }).waitFor();
  assert.equal(await panel.count(), 0);

  await button(await openControl(page, stage, /^分组/, "选择分组维度"), "整体（不分组）").click();
  await controlPill(stage, /^分组\s*整体$/).waitFor();
  await button(await openControl(page, stage, /^观察时点/, "选择观察时点"), "近 6 月").click();
  await controlPill(stage, /^观察时点.* – /).waitFor();
  await card.locator('[data-stage="table"]').waitFor();

  const plot = button(card, "选列绘图");
  const createPlot = () => plot.press("Enter");
  await createPlot();
  const plotPicker = page.getByRole("dialog", { name: "选择指标绘图", exact: true });
  await plotPicker.waitFor();
  await page.keyboard.press("Escape");
  await plot.and(page.locator(":focus")).waitFor();
  const measures = query.getByRole("button", { name: /^指标\s*6 项$/ });
  await measures.waitFor();
  const position = await measures.boundingBox();
  await createPlot();
  assert.ok(await button(plotPicker, "绘图").isDisabled());
  for (const col of ["当月入职人数", "当月离职人数", "在职人数"]) {
    await button(plotPicker, col).click();
  }
  await button(plotPicker, "绘图").press("Enter");
  await plotPicker.waitFor({ state: "hidden" });
  await button(card, "图表类型").and(page.locator(":focus")).waitFor();
  assert.equal(await plot.count(), 0);
  const chartStage = card.locator('[data-stage="chart"]');
  await chartStage.waitFor();
  await button(card, "切换指标，当前为已绘制 3/6 项").waitFor();
  await measures.waitFor();
  assert.equal((await measures.boundingBox()).x, position.x);
  const legend = card.locator('[data-slot="chart-legend"]');
  await legend.waitFor();
  for (const col of ["当月入职人数", "当月离职人数", "在职人数"]) {
    assert.ok((await legend.textContent()).includes(col), `Legend must render ${col}`);
  }
  assert.equal(await chartStage.getAttribute("data-chart-form"), "combo");
  await chartStage.locator('[data-slot="chart-canvas"][data-tracks="2"]').waitFor();
  const period = chartStage.getByRole("slider", { name: "读数时点" });
  await period.press("Home");
  assert.equal(await period.getAttribute("aria-valuenow"), "1");
  await button(chartStage, "下一期").click();
  assert.equal(await period.getAttribute("aria-valuenow"), "2");
  await button(card, "切换指标，当前为已绘制 3/6 项").click();
  await button(page, "将「在职人数」设为柱状").click();
  await page.keyboard.press("Escape");
  assert.equal(await chartStage.getAttribute("data-chart-form"), "bar");
  await selectDisplay(page, card, "表格");
  await card.locator('[data-stage="table"]').waitFor();
  assert.equal(await card.locator("thead th").count(), 7);
  await selectDisplay(page, card, "图表");
  await button(card, "切换指标，当前为已绘制 3/6 项").waitFor();
  await measures.waitFor();
  assert.equal((await measures.boundingBox()).x, position.x);
  assert.equal(await chartStage.getAttribute("data-chart-form"), "bar");

  await page.goto("/explore?view=headcount_plan_overview");
  await card.locator('[data-stage="table"]').waitFor();
  await selectDisplay(page, card, "图表");
  const nestedChart = card.locator('[data-stage="chart"]');
  await nestedChart.waitFor();
  const graphic = nestedChart.locator('svg path[fill]:not([fill="none"]), [data-bar]');
  await graphic.first().waitFor();
  const nestedText = await nestedChart.evaluate((el) => el.textContent ?? "");
  assert.ok(
    nestedText.includes("/"),
    `Nested 2D chart must render composite ' / ' category labels, got: ${nestedText.slice(0, 300)}`,
  );
  assert.ok((await graphic.count()) > 0, "Nested 2D chart must render graphic elements");
}

async function verifyUnitsExploreAndDrilldown(page) {
  await page.getByRole("tablist", { name: "指标范围" }).waitFor();
  await rowAction(page, assetRow(page, "在职人数"), "查看数据");
  await page.waitForURL("/explore?unit=active_headcount");
  await button(page, "返回指标字典").click();
  await page.waitForURL(
    (url) =>
      url.pathname === "/units" &&
      url.searchParams.get("metric") === "active_headcount" &&
      url.searchParams.has("version"),
  );
  const reader = page.getByRole("region", { name: "指标详情" });
  await button(reader, "查看数据").focus();
  await page.keyboard.press("Escape");
  await button(page.getByRole("table", { name: "指标列表" }), "在职人数")
    .and(page.locator(":focus"))
    .waitFor();
  await reader.getByRole("heading", { name: "在职人数", exact: true }).waitFor();
  await page.goBack();
  await page.waitForURL(
    (url) => url.pathname === "/explore" && url.searchParams.get("unit") === "active_headcount",
  );
  const stage = page.getByRole("region", { name: "探索结果" });
  const card = readyCard(stage);
  await card.getByRole("heading", { name: "在职人数", exact: true }).waitFor();
  await trustedCard(stage, "certified").waitFor();

  await controlPill(stage, /^分组\s*整体$/).waitFor();
  const group = await openControl(page, stage, /^分组/, "选择分组维度");
  const search = group.getByRole("searchbox", { name: "搜索分组字段" });
  await waitForOverlay(group);
  await search.fill("事业部");
  const filled = await search.boundingBox();
  await search.press("Escape");
  assert.equal(await search.inputValue(), "");
  assert.ok(await search.evaluate((el) => el === document.activeElement));
  assert.deepEqual(await search.boundingBox(), filled);
  await search.fill("事业部");
  await button(group, "事业部（一级组织）").click();
  await controlPill(stage, /^分组\s*事业部/).waitFor();
  await selectDisplay(page, card, "表格");
  await columnButton(card, "在职人数").click();
  const definition = page.getByRole("dialog", { name: "「在职人数」的口径", exact: true });
  await definition.locator("[data-reading]").waitFor();
  await page.keyboard.press("Escape");
  await definition.waitFor({ state: "hidden" });
  const download = page.waitForEvent("download");
  await cardAction(page, card, "导出 CSV");
  assert.match((await download).suggestedFilename(), /\.csv$/);

  // Reading the definition leaves the drill targets in place.
  const drillable = card.locator('button[data-drilldown-cell="true"]');
  await drillable.first().waitFor();
  assert.ok(
    (await drillable.count()) > 0,
    "Certified active_headcount must expose drillable cells",
  );
  await drillable.first().click();
  const sheet = page.getByRole("dialog", { name: "人员名单" });
  await sheet.locator("tbody tr").first().waitFor();
  assert.ok(
    (await sheet.locator("tbody tr").count()) > 0,
    "Drilldown sheet must render employee rows",
  );
  await sheet.getByText(/共 [\d,]+ 条/).waitFor();
  await sheet.getByText(/每次查阅都会记入/).waitFor();
  await sheet.locator("thead button").first().click();
  await sheet.locator('th[aria-sort="ascending"]').waitFor();
  await sheet.getByLabel("跳至页码").fill("2");
  await sheet.getByLabel("跳至页码").press("Enter");
  await sheet.locator('button[aria-label="上一页"]:enabled').waitFor();
  await sheet.getByLabel("搜索明细").fill("no-such-record-00000");
  await sheet.getByText("没有匹配「no-such-record-00000」的记录").waitFor();
  await sheet.getByLabel("搜索明细").clear();
  await sheet.locator("tbody tr").first().waitFor();
  await page.keyboard.press("Escape");
  await sheet.waitFor({ state: "hidden" });

  const overall = card.locator("tfoot [data-drilldown-cell]").first();
  const total = await overall.textContent();
  await overall.click();
  await sheet.getByText(/整体/).first().waitFor();
  await sheet.getByText(`共 ${total} 条`, { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await sheet.waitFor({ state: "hidden" });
  await cardAction(page, readyCard(stage), "存为视图");
  const dialog = page.getByRole("dialog", { name: "存为视图", exact: true });
  await dialog.getByLabel("名称", { exact: true }).fill(savedTitle);
  assert.ok(
    await dialog.getByRole("radio", { name: "持续跟踪（随数据更新）", exact: true }).isChecked(),
    "A saved view must keep up with its data by default",
  );
  await dialog.getByRole("radio", { name: "保存当前结果（固定不变）", exact: true }).click();
  assert.ok(
    await dialog.getByRole("radio", { name: "保存当前结果（固定不变）", exact: true }).isChecked(),
  );
  assert.equal(
    await dialog.getByRole("radiogroup", { name: "更新方式" }).getByRole("radio").count(),
    2,
  );
  assert.equal(await button(dialog, "分别设置口径、数据和月份").count(), 0);
  await dialog.getByRole("radio", { name: "团队共享" }).click();
  await button(dialog, "存为视图").click();
  await dialog.waitFor({ state: "hidden" });

  await openSavedViews(page);
  const artifactRow = page.getByRole("row").filter({ hasText: savedTitle });
  await artifactRow.getByText(/固定不变/).waitFor();
  await button(artifactRow, savedTitle).click();
  await page.waitForURL((url) => url.pathname === "/explore" && url.searchParams.has("artifact"));
  await readyCard(stage).getByRole("heading").first().waitFor();
  await readyCard(stage).locator('[data-stage="table"]').waitFor();
  await page.getByRole("button", { name: /^固定不变/ }).click();
  await page.getByRole("dialog", { name: "更新方式" }).getByText("口径", { exact: true }).waitFor();
  await page.keyboard.press("Escape");

  await page.goto("/units?tab=sources");
  await page.getByText("员工月末快照").first().waitFor();
}

async function verifyAgentDefinitionBaselineAndCertify(page, baseURL, publication) {
  const anonymous = await fetch(`${baseURL}/api/agent/turns`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message: "在职人数是多少？" }),
  });
  assert.equal(anonymous.status, 401);

  await page.goto("/chat");
  const chat = page.getByRole("region", { name: "AI 对话" });
  const stage = page.getByRole("region", { name: "探索结果" });
  await chat.waitFor();

  assert.equal(await page.getByLabel("向 AI 助手提问").count(), 1);

  await chat.getByLabel("向 AI 助手提问").fill(ASK_DERIVED);
  await button(chat, "发送").click();

  // Read the answer before its supporting evidence.
  await chat.getByText(agentAnswerText).waitFor();
  const brief = chat.getByRole("article", { name: "AI 回答" });
  const nextSteps = brief.getByRole("group", { name: "下一步分析" });
  await nextSteps.waitFor();
  assert.equal(await nextSteps.getByRole("button", { name: /只看卡片/ }).count(), 0);
  const trace = brief.getByRole("button", { name: /^分析过程 · \d+ 步$/ });
  assert.equal(await trace.getAttribute("aria-expanded"), "false");
  const copyAnswer = button(brief, "复制回答");
  const copyBefore = await copyAnswer.boundingBox();
  await trace.click();
  await brief.getByText("先核对目录中的官方口径。").waitFor();
  await brief.locator("[data-trace]").getByText("查询数据").waitFor();
  assert.ok(
    Math.abs((await copyAnswer.boundingBox()).y - copyBefore.y) < 2,
    "展开分析过程时，复制回答留在原位",
  );
  await trace.click();

  const exhibit = chat.getByRole("region", { name: `卡片 · ${derivedCardTitle}` });
  await readyCard(exhibit).waitFor();
  const [cardTop, proseTop] = await Promise.all(
    [exhibit, brief.getByText(agentAnswerText)].map(async (part) => (await part.boundingBox()).y),
  );
  assert.ok(proseTop < cardTop, "The answer must come before its supporting card");
  assert.equal(await exhibit.getByLabel("筛选表内数据").count(), 0);
  const desktop = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 844 });
  const table = exhibit.locator('[data-stage="table"]');
  assert.ok(
    await table.evaluate((pane) => pane.scrollWidth <= pane.clientWidth),
    "Short month comparison must fit in a phone conversation",
  );
  await page.setViewportSize(desktop);
  assert.doesNotMatch(await brief.innerText(), /\[?E\d\]?|run_|call_/);

  await page.waitForURL((url) => url.pathname.startsWith("/chat/"));
  const answeredSession = new URL(page.url()).pathname.split("/").at(-1);
  assert.equal(new URL(page.url()).searchParams.has("run"), false);

  await page.getByTitle("切换对话", { exact: true }).click();
  const row = page.locator('[data-session][aria-current="true"]');
  await row.hover();
  const timestamp = row.locator("time");
  await timestamp.waitFor();
  const remove = page
    .getByRole("dialog", { name: "对话列表" })
    .getByRole("button", { name: /^删除对话：/ })
    .first();
  assert.ok(
    (await timestamp.boundingBox()).x + (await timestamp.boundingBox()).width <=
      (await remove.boundingBox()).x,
  );
  await page.keyboard.press("Escape");
  await button(exhibit, `放大查看：${derivedCardTitle}`).click();
  const fullBrief = page.getByRole("dialog", { name: `${derivedCardTitle} · 全屏预览` });
  await button(fullBrief, "在探索中打开").waitFor();
  assert.equal(await fullBrief.getByRole("region", { name: "查询控件" }).count(), 0);
  assert.equal(await button(fullBrief, "对比官方指标").count(), 0);
  await button(fullBrief, "退出全屏").click();
  await button(exhibit, "在探索中打开").click();
  await page.waitForURL((url) => url.searchParams.has("run"));
  assert.equal(new URL(page.url()).searchParams.has("session"), false);
  const presentedRun = new URL(page.url()).searchParams.get("run");
  const derivedCard = readyCard(stage);
  await derivedCard.getByRole("heading", { name: derivedCardTitle }).waitFor();
  await trustedCard(stage, "derived").waitFor();
  const dock = page.getByRole("complementary", { name: "AI 助手" });
  const companion = dock.getByRole("region", { name: `卡片 · ${derivedCardTitle}` });
  const disclosure = companion.getByRole("button", { name: /已在左侧打开/ });
  await disclosure.waitFor();
  assert.equal(await disclosure.getAttribute("aria-expanded"), "false");
  assert.equal(await readyCard(companion).isVisible(), false);
  await disclosure.click();
  await readyCard(companion).waitFor();
  await disclosure.click();

  await derivedCard.locator('[data-stage="table"] [data-delta]').first().waitFor();
  assert.equal(await derivedCard.locator("[data-comparison] table").count(), 0);
  // Compare derived card against its certified baseline and verify real delta rows render.
  await button(derivedCard, "对比官方指标").click();
  const baselinePanel = derivedCard.locator('[data-baseline="panel"]');
  await baselinePanel.locator("tbody tr").first().waitFor();
  assert.ok(
    (await baselinePanel.locator("tbody tr").count()) > 0,
    "Baseline comparison panel must render numeric delta rows",
  );
  await baselinePanel.getByText(/官方指标「在职人数」/).waitFor();

  // Editing the card keeps both the conversation and the comparison the assistant asked for.
  const clockMenu = await openControl(page, stage, /^观察时点/, "选择观察时点");
  await button(clockMenu, "最新一期").click();
  await controlPill(stage, /^观察时点\s*最新/).waitFor();
  await controlPill(stage, /^对比\s*环比$/).waitFor();
  await readyCard(stage).locator('section[data-comparison="mom"]').waitFor({ state: "attached" });
  assert.equal(new URL(page.url()).searchParams.has("session"), false);

  // The conversation still presents the card it showed: an edit is another card, listed beside it.
  await button(await openControl(page, stage, /^对比/, "选择对比方式"), "无对比").click();
  await withoutControl(page, stage, /^对比/);
  assert.notEqual(new URL(page.url()).searchParams.get("run"), presentedRun);
  await readyCard(companion).waitFor();
  assert.equal(await disclosure.count(), 0);
  await dock.getByText(agentAnswerText).waitFor();
  assert.equal(await page.getByLabel("向 AI 助手提问").count(), 1);
  await button(page, "最近打开").click();
  await page.getByRole("menu", { name: "最近打开" }).getByRole("menuitem").first().click();
  await controlPill(stage, /^对比\s*环比$/).waitFor();
  await disclosure.waitFor();
  assert.equal(await disclosure.getAttribute("aria-expanded"), "false");
  await page.waitForURL((url) => url.searchParams.get("run") === presentedRun);
  await button(page, "返回探索").waitFor();
  const analysisUrl = page.url();
  await button(dock, "展开全屏").click();
  assert.equal(page.url(), analysisUrl);
  await button(page, "切回右侧边栏").click();
  await page.waitForURL(analysisUrl);
  await page.getByRole("link", { name: "AI 助手", exact: true }).click();
  await page.waitForURL(`/chat/${answeredSession}`);
  await page.setViewportSize({ width: 390, height: 812 });
  await button(exhibit, "卡片操作").click();
  await page.getByRole("menuitem", { name: "在探索中打开" }).click();
  await page.waitForURL(analysisUrl);
  await readyCard(stage).getByRole("heading", { name: derivedCardTitle }).waitFor();
  assert.equal(await dock.count(), 0);
  await page.setViewportSize(desktop);
  await button(readyCard(stage), "更多操作").waitFor();

  // A run-local metric card can be saved as a view (keeping local_units on the view without
  // silently registering a personal metric) or explicitly extracted into "My Metrics", and cannot
  // be certified until it is extracted as a named personal metric.
  assert.equal(await offersCardAction(page, readyCard(stage), "发布为官方指标"), false);
  assert.equal(await offersCardAction(page, readyCard(stage), "存为视图"), true);
  assert.equal(await offersCardAction(page, readyCard(stage), "存为个人指标"), true);
  await cardAction(page, readyCard(stage), "存为视图");
  const saveDialog = page.getByRole("dialog", { name: "存为视图", exact: true });
  await saveDialog.getByLabel("名称", { exact: true }).fill(derivedCardTitle);
  await button(saveDialog, "存为视图").click();
  await saveDialog.waitFor({ state: "hidden" });

  await openSavedViews(page);
  await button(
    page.getByRole("row").filter({ hasText: derivedCardTitle }),
    derivedCardTitle,
  ).click();
  await page.waitForURL((url) => url.pathname === "/explore" && url.searchParams.has("artifact"));
  await readyCard(stage).getByRole("heading", { name: derivedCardTitle }).waitFor();
  await trustedCard(stage, "derived").waitFor();
  assert.equal(await offersCardAction(page, readyCard(stage), "发布为官方指标"), false);
  assert.equal(await offersCardAction(page, readyCard(stage), "存为个人指标"), true);
  const savedDerivedViewUrl = page.url();

  // Saving a view that carries a local metric must NOT pollute "My Metrics".
  await page.goto("/units?tab=personal");
  await page.getByText("还没有自己的指标").waitFor();
  assert.equal(
    await assetRow(page, derivedCardTitle).count(),
    0,
    "Saving a local-metric view must not silently register a personal metric",
  );

  // Explicitly extract the local metric into "My Metrics", then smoothly inspect the personal
  // metric card where certification becomes available.
  await page.goto(savedDerivedViewUrl);
  await readyCard(stage).getByRole("heading", { name: derivedCardTitle }).waitFor();

  if ((await page.getByRole("radio", { name: "表格", exact: true }).count()) > 0) {
    await selectDisplay(page, readyCard(stage), "表格");
  }
  await readyCard(stage).locator('[data-stage="table"] thead').waitFor();
  await columnButton(readyCard(stage), "在职人数").click();
  const localCaliber = page.getByRole("dialog", { name: "「在职人数」的口径", exact: true });
  await localCaliber.waitFor();
  await localCaliber.locator("[data-reading]").waitFor();
  await page.keyboard.press("Escape");
  await localCaliber.waitFor({ state: "hidden" });

  // Adding a view filter temporarily hides "存为个人指标" because filters belong to the view,
  // and removing it restores extraction eligibility.
  const filterEditor = await addControl(page, stage, "筛选", "添加筛选");
  await button(filterEditor, "工作地点").click();
  await button(filterEditor, "上海").click();
  await button(filterEditor, "应用筛选").click();
  await readyCard(stage).locator('[data-filter-chip="work_location"]').waitFor();
  assert.equal(
    await offersCardAction(page, readyCard(stage), "存为个人指标"),
    false,
    "Filtered local-metric card must not offer saving as a personal metric",
  );
  await controlPill(stage, "移除筛选 工作地点").press("Enter");
  await readyCard(stage)
    .locator('[data-filter-chip="work_location"]')
    .waitFor({ state: "detached" });
  await button(readyCard(stage), "添加筛选").and(page.locator(":focus")).waitFor();
  assert.equal(await offersCardAction(page, readyCard(stage), "存为个人指标"), true);

  const sourceUrl = page.url();
  const sourceRun = new URL(sourceUrl).searchParams.get("run");
  assert.ok(sourceRun);
  await controlPill(stage, /^分组\s*事业部/).waitFor();
  await controlPill(stage, /^排名.*前 5 项$/).waitFor();
  await cardAction(page, readyCard(stage), "存为个人指标");
  const saveMetricDialog = page.getByRole("dialog", { name: "存为个人指标", exact: true });
  await saveMetricDialog.waitFor();
  await assertNoNativeControls(saveMetricDialog, "SaveMetricDialog");
  assert.equal(
    await saveMetricDialog.getByLabel("名称", { exact: true }).inputValue(),
    derivedCardTitle,
  );
  const personalTitle = "上海地区在职人数";
  await saveMetricDialog.getByLabel("名称", { exact: true }).fill(personalTitle);
  await button(saveMetricDialog, "存为个人指标").click();
  await saveMetricDialog.waitFor({ state: "hidden" });
  await page.waitForURL(
    (url) =>
      url.pathname === "/explore" &&
      url.searchParams.has("run") &&
      url.searchParams.get("run") !== sourceRun,
  );
  const personalUrl = page.url();
  assert.deepEqual([...new URL(personalUrl).searchParams.keys()], ["run"]);
  await readyCard(stage).getByRole("heading", { name: personalTitle, exact: true }).waitFor();
  await page.goBack();
  await page.waitForURL(sourceUrl);
  await readyCard(stage).getByRole("heading", { name: derivedCardTitle, exact: true }).waitFor();
  assert.equal(await offersCardAction(page, readyCard(stage), "存为个人指标"), true);
  await page.goForward();
  await page.waitForURL(personalUrl);
  await readyCard(stage).getByRole("heading", { name: personalTitle, exact: true }).waitFor();
  await controlPill(stage, /^分组\s*事业部/).waitFor();
  await page.reload();
  await controlPill(stage, /^排名.*前 5 项$/).waitFor();
  await readyCard(stage).getByRole("heading", { name: personalTitle }).waitFor();
  await trustedCard(stage, "derived").waitFor();
  assert.equal(await offersCardAction(page, readyCard(stage), "存为个人指标"), false);
  assert.equal(await offersCardAction(page, readyCard(stage), "发布为官方指标"), true);

  await controlPill(stage, /^分组\s*事业部/).waitFor();

  await cardAction(page, readyCard(stage), "发布为官方指标");
  const certifyDialog = page.getByRole("dialog", { name: "发布为官方指标" });
  await certifyDialog.getByLabel("名称", { exact: true }).fill(certifiedUnitTitle);
  assert.equal(await button(certifyDialog, "让 AI 起草").count(), 0);
  await certifyDialog.getByLabel("业务域", { exact: true }).fill("区域专题");
  await certifyDialog.getByLabel("说明（可选）").fill("基于官方在职人数派生的上海地区在职人数");
  const idField = certifyDialog.getByLabel("业务标识", { exact: true });
  assert.equal(await idField.inputValue(), "", "the identifier must never be silently defaulted");
  assert.ok(await button(certifyDialog, "发布").isDisabled());
  await idField.fill("view_1234abcd");
  assert.ok(await button(certifyDialog, "发布").isDisabled());
  await idField.fill("local_1234abcd");
  assert.ok(await button(certifyDialog, "发布").isDisabled());
  await certifyDialog.getByRole("button", { name: /采用建议/ }).click();
  assert.doesNotMatch(await idField.inputValue(), /^(?:view_[0-9a-f]{8}|local_)/);
  await idField.fill(certifiedUnitId);
  // What is published is read first, then what the server computed for the record: the figure the
  // published file holds, with its point in time, every parameter and whom it covers.
  await certifyDialog.locator("[data-reading]").waitFor();
  await button(certifyDialog, "完整定义").click();
  await certifyDialog.locator("pre[data-sql]").waitFor();
  await button(certifyDialog, "YAML").click();
  const official = certifyDialog.locator("pre[data-recipe]");
  await certifyDialog.getByRole("button", { name: "发布", exact: true, disabled: false }).waitFor();
  const definition = await official.textContent();
  assert.ok(definition.startsWith(`id: ${certifiedUnitId}\n`));
  assert.match(definition, /^status: certified$/m);
  await button(certifyDialog, "复制 YAML").click();
  await certifyDialog.locator("[data-copied]").waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), definition);
  await button(certifyDialog, "SQL").click();
  await button(certifyDialog, "完整定义").click();
  const { whole, largest } = await shanghaiHeadcount(publication);
  const snapshot = certifyDialog.locator('[data-evidence="snapshot"]');
  await snapshot.waitFor();
  const told = await snapshot.innerText();
  for (const part of ["在职人数", grouped(whole), "回归快照", "分组维度 整体", "全部组织"])
    assert.ok(told.includes(part), `The snapshot must state ${part}: ${told}`);
  assert.match(told, /\d{4}年\d{1,2}月/);
  assert.equal(await certifyDialog.locator("[data-certify-check]").count(), 0);
  // It can be published once the plan is of the identifier typed, not of the one it stood in for.
  await certifyDialog.getByRole("button", { name: "发布", exact: true, disabled: false }).waitFor();

  // A figure vouched for is typed in by hand, for a group of the card, and has to hold.
  await button(certifyDialog, "添加核对数值").click();
  const check = certifyDialog.locator("[data-certify-check]");
  const verified = check.getByLabel("已核实的值", { exact: true });
  assert.equal(await verified.inputValue(), "", "no figure may be vouched for beforehand");
  assert.ok(await button(certifyDialog, "发布").isDisabled());
  await check.getByRole("combobox", { name: "核对对象" }).click();
  await page.getByRole("option", { name: largest.org, exact: true }).click();
  await verified.fill(String(largest.people + 1));
  await certifyDialog
    .getByRole("status")
    .getByText(/第 1 项核对没有对上/)
    .waitFor();
  assert.equal(await verified.getAttribute("aria-invalid"), "true");
  assert.ok(await button(certifyDialog, "发布").isDisabled());
  await verified.fill(String(largest.people));
  assert.equal(await verified.getAttribute("aria-invalid"), null);
  await assertNoNativeControls(certifyDialog, "Certify dialog");
  await button(certifyDialog, "发布").click();
  await certifyDialog.waitFor({ state: "hidden" });

  // The record keeps both, each for what it is; a metric of the package has none of its own.
  const certificationRecord = async (title) => {
    await button(page.getByRole("table", { name: "指标列表" }), title).click();
    const details = page.getByRole("region", { name: "指标详情" });
    await details.getByRole("heading", { name: title, exact: true }).waitFor();
    await button(details, "更多操作").click();
    await page.getByRole("menuitem", { name: "查看认证记录", exact: true }).click();
    return page.getByRole("dialog", { name: "认证记录", exact: true });
  };
  await page.goto("/units?tab=certified");
  const record = await certificationRecord(certifiedUnitTitle);
  const attested = await record.locator('[data-evidence="attested"]').innerText();
  for (const part of [largest.org, grouped(largest.people), "外部核对，精确值", "全部组织"])
    assert.ok(attested.includes(part), `The attested figure must state ${part}: ${attested}`);
  assert.equal(await record.locator('[data-evidence="snapshot"]').innerText(), told);
  await page.goto("/units?tab=certified");
  const bundled = await certificationRecord("在职人数");
  await bundled.getByText("该指标随语义包发布并由包回归套件校验").waitFor();

  // One's own metric is published from the dictionary as well, without opening its card first.
  await page.goto("/units?tab=personal");
  assert.equal(
    await page.getByRole("table", { name: "指标列表" }).locator("tbody tr").count(),
    1,
    "Only the explicitly extracted personal metric should appear in My Metrics",
  );
  await rowAction(page, assetRow(page, personalTitle), "发布为官方指标");
  const fromList = page.getByRole("dialog", { name: "发布为官方指标" });
  await fromList.locator('[data-evidence="snapshot"]').waitFor();
  assert.equal(await fromList.locator('[data-evidence="snapshot"]').innerText(), told);
  await button(fromList, "取消").click();

  await rowAction(page, assetRow(page, personalTitle), "查看数据");
  await page.waitForURL((url) => url.pathname === "/explore" && url.searchParams.has("unit"));
  const personalUnitId = new URL(page.url()).searchParams.get("unit");
  assert.ok(
    personalUnitId && !personalUnitId.startsWith("local_"),
    `Extracted personal metric id must not use reserved local_ prefix, got: ${personalUnitId}`,
  );
  await button(page, "返回指标字典").click();
  await page.waitForURL(
    (url) =>
      url.pathname === "/units" &&
      url.searchParams.get("tab") === "personal" &&
      url.searchParams.get("metric") === personalUnitId,
  );
  await page.goto("/units");
  // Metric references are available even while the full recipe is folded.
  await button(page.getByRole("table", { name: "指标列表" }), "在职人数").click();
  const headcount = page.getByRole("region", { name: "指标详情" });
  await headcount.getByRole("heading", { name: "上下游", exact: true }).waitFor();
  const graph = headcount.getByRole("figure", { name: "上下游关系图" });
  await button(graph, "员工月末快照").waitFor();
  assert.doesNotMatch(await graph.innerText(), /v1\b/);
  const current = graph.locator('[aria-current="true"]');
  const related = button(graph, "年末编制达成率");
  assert.ok((await current.boundingBox()).x < (await related.boundingBox()).x);
  await related.focus();
  await graph.locator("svg > g:nth-child(2) path").first().waitFor({ state: "attached" });
  const expand = button(headcount, "放大关系图");
  await expand.click();
  const enlarged = page.getByRole("dialog", { name: "在职人数 · 上下游" });
  await button(enlarged, "年末编制达成率").waitFor();
  assert.doesNotMatch(await enlarged.innerText(), /v1\b/);
  await page.keyboard.press("Escape");
  await expand.and(page.locator(":focus")).waitFor();
  const viewport = page.viewportSize();
  await page.setViewportSize({ width: 320, height: 640 });
  await page.waitForFunction(() => {
    const figure = document.querySelector('figure[aria-label="上下游关系图"]');
    if (!figure) return false;
    const nodes = figure.querySelectorAll("[data-node]");
    return (
      nodes.length > 1 &&
      nodes[0].offsetTop < nodes[1].offsetTop &&
      figure.scrollWidth <= figure.clientWidth
    );
  });
  await page.setViewportSize(viewport);
  assert.equal(await headcount.getByText(/拆分与参数|计算参数/).count(), 0);
  await headcount.getByText("按员工编号去重计数", { exact: true }).first().waitFor();
  const recipeToggle = headcount.getByRole("button", { name: /完整定义/ });
  assert.equal(await recipeToggle.getAttribute("aria-expanded"), "false");
  await recipeToggle.click();
  assert.equal(await recipeToggle.getAttribute("aria-expanded"), "true");
  await headcount.locator("[data-step]").first().waitFor();
  await headcount.locator("pre[data-sql]").waitFor();
  assert.match(await headcount.locator("pre[data-sql]").textContent(), /FROM employee_snapshot/);
  await button(headcount, "YAML").click();
  assert.match(await headcount.locator("pre[data-recipe]").textContent(), /id: active_headcount/);
  await button(headcount, "SQL").click();
  assert.equal(await headcount.getByText("校验用例", { exact: true }).count(), 0);

  await headcount.getByText("下游指标", { exact: true }).waitFor();
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await button(headcount, "复制链接").click();
  const link = await page.evaluate(() => navigator.clipboard.readText());
  assert.equal(new URL(link).searchParams.get("metric"), "active_headcount");
  await page.goto(link);
  await headcount.getByRole("heading", { name: "在职人数", exact: true }).waitFor();

  // Whatever is reached from an official view has a page of its own, and the way back is kept.
  await page.goto("/explore");
  const viewTitle = "部门编制达成总览";
  await rowAction(page, assetRow(page, viewTitle), "查看定义");
  const planView = page.getByRole("dialog", { name: viewTitle, exact: true });
  await button(planView, "复制分析链接").click();
  const viewLink = await page.evaluate(() => navigator.clipboard.readText());
  assert.equal(new URL(viewLink).pathname, "/explore");
  assert.ok(new URL(viewLink).searchParams.has("view"));
  await button(planView, "在职人数").click();
  const linkedMetric = page.getByRole("dialog", { name: "在职人数", exact: true });
  const lineage = linkedMetric
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: "上下游", exact: true }) });
  const outside = "年末编制达成率";
  await button(lineage, "放大关系图").click();
  await button(page.getByRole("dialog", { name: "在职人数 · 上下游" }), outside).click();
  const metric = page.getByRole("dialog", { name: outside, exact: true });
  await button(metric, "返回「在职人数」").click();
  await button(linkedMetric, `返回「${viewTitle}」`).click();
  await planView.waitFor();
  await page.keyboard.press("Escape");
  await page.goto(viewLink);
  await readyCard(page).getByRole("heading", { name: viewTitle }).waitFor();

  await page.goto("/units");
  await page.getByRole("combobox", { name: "业务域" }).click();
  await page.getByRole("option", { name: "区域专题", exact: true }).click();
  // The reader can still link to an upstream metric outside the filtered directory.
  await button(page, "清除业务域筛选：区域专题").waitFor();
  await button(page.getByRole("table", { name: "指标列表" }), "在职人数").waitFor({
    state: "detached",
  });
  await rowAction(page, assetRow(page, certifiedUnitTitle), "查看数据");
  await page.waitForURL((url) => url.searchParams.get("unit") === certifiedUnitId);
  return answeredSession;
}

/** A write the agent asks for runs only once its user confirms it, in the words they settled on. */
async function verifyProposalAndBriefBoard(page, session) {
  await page.goto(`/chat/${session}`);
  const chat = page.getByRole("region", { name: "AI 对话" });
  await chat.getByText(agentAnswerText).waitFor();
  const viewport = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 685 });
  await chat.getByLabel("向 AI 助手提问").fill(ASK_PROPOSAL);
  await button(chat, "发送").click();
  await chat.getByText("已查到最新一期，保存视图等待你确认。").waitFor();
  const proposal = chat.locator("[data-proposal]");
  await proposal.getByText("待确认", { exact: true }).waitFor();
  assert.equal(await proposal.getAttribute("data-proposal"), "pending");
  assert.equal(await chat.getByRole("group", { name: "下一步分析" }).count(), 0);
  await button(chat, "查看待确认视图").click();
  await proposal.and(page.locator(":focus")).waitFor();
  assert.equal(await proposal.getAttribute("data-proposal"), "pending");
  await page.setViewportSize(viewport);
  await page.reload();
  await button(proposal, "修改文字").click();
  await proposal.getByLabel("标题").fill(proposedViewTitle);
  await button(proposal, "存为视图").click();
  await proposal.getByText("已完成").waitFor();
  await button(proposal, "打开视图").click();
  await page.waitForURL((url) => url.pathname === "/explore" && url.searchParams.has("artifact"));
  const stage = page.getByRole("region", { name: "探索结果" });
  await readyCard(stage).getByRole("heading", { name: proposedViewTitle, exact: true }).waitFor();
  await button(page, "展开全屏").click();
  await chat.waitFor();

  // Business comparisons replay with the board.
  await sessionAction(page, "整理为看板或报告");
  const dialog = page.getByRole("dialog", { name: "整理为看板或报告", exact: true });
  await dialog.getByLabel("名称", { exact: true }).fill(briefBoardTitle);
  const comparison = dialog
    .locator('[data-piece="card"]')
    .filter({ hasText: derivedCardTitle })
    .first();
  await comparison.waitFor();
  assert.ok(await comparison.getByRole("checkbox").isEnabled());
  assert.ok(await comparison.getByRole("checkbox").isChecked());
  await assertNoNativeControls(dialog, "Save as board dialog");
  const prose = dialog.locator('[data-piece="prose"]');
  assert.equal(await prose.getByRole("checkbox", { checked: true }).count(), 0);
  const first = prose.first();
  await button(first, "展开查看完整正文").click();
  assert.equal((await first.innerText()).split(agentAnswerText).length, 2);
  await first.getByRole("checkbox").click();
  const pieces = await dialog.getByRole("checkbox", { checked: true }).count();
  await button(dialog, "存为看板").click();
  await page.waitForURL(/\/boards\/[^/?]+$/);
  await page.getByRole("heading", { name: briefBoardTitle, exact: true }).waitFor();
  await readyCard(page.getByRole("region", { name: derivedCardTitle })).waitFor();
  await page.getByRole("region", { name: "文本" }).getByText(agentAnswerText).waitFor();
  const dock = page.getByRole("complementary", { name: "AI 助手" });
  const source = dock.getByRole("button", { name: /已整理到看板/ });
  await source.waitFor();
  assert.equal(await source.getAttribute("aria-expanded"), "false");
  assert.equal(await dock.getByText(agentAnswerText).count(), 0);
  await dock.locator("[data-context-chip]").filter({ hasText: briefBoardTitle }).waitFor();
  assert.equal(await button(dock, "直接修改").getAttribute("aria-pressed"), "false");
  await source.click();
  await dock.getByText(agentAnswerText).waitFor();
  await readyCard(dock.getByRole("region", { name: `卡片 · ${derivedCardTitle}` })).waitFor();
  await source.click();
  assert.equal(await source.getAttribute("aria-expanded"), "false");
  await dock.getByText("已查到最新一期，保存视图等待你确认。").waitFor();
  assert.equal(await page.locator("[data-board-grid] > section").count(), pieces);
  assert.equal(
    await page.locator('[data-slot="stale-narrative"]').count(),
    0,
    "Text written about the data on screen is not out of date",
  );
  const boardPath = new URL(page.url()).pathname;
  await openSavedViews(page);
  await page.getByRole("row").filter({ hasText: proposedViewTitle }).waitFor();
  // Confirming an agent save_view proposal on a local metric must not add another personal metric.
  await page.goto("/units?tab=personal");
  assert.equal(
    await page.getByRole("table", { name: "指标列表" }).locator("tbody tr").count(),
    1,
    "Agent save_view proposal on a local metric must not register a personal metric",
  );
  return boardPath;
}

/** What moved a figure: asked of the card itself, then of the agent, over the same computation. */
async function verifyAttribution(page, mockLlm) {
  const callsBefore = mockLlm.getRequestCount();
  const stage = page.getByRole("region", { name: "探索结果" });
  await page.goto(`/explore?metrics=active_headcount,${turnoverRate}`);
  await readyCard(stage).getByRole("heading").first().waitFor();
  await button(await addControl(page, stage, "对比", "选择对比方式"), "同比").click();
  await readyCard(stage).locator('section[data-comparison="yoy"]').waitFor({ state: "attached" });
  const result = readyCard(stage).locator('[data-slot="receipt-body"] [data-stage]');
  await result.waitFor();
  const stageBefore = await result.getAttribute("data-stage");
  await cardAction(page, readyCard(stage), "归因拆解");

  // Headcount sums up; its groups' changes are therefore the change itself.
  const panel = stage.getByRole("region", { name: "归因拆解" });
  const chooseHeadcount = () =>
    panel
      .getByRole("group", { name: "选择拆解指标" })
      .getByRole("button", { name: /在职人数/ })
      .click();
  await chooseHeadcount();
  const current = (dimension) => panel.locator(`[data-dimension="${dimension}"]`);
  await panel.locator('[data-breakdown="additive_change"]').waitFor();
  await current("organization_name").waitFor();
  await panel.getByText(/维度之间不能相加/).waitFor();
  assert.equal(await result.getAttribute("data-stage"), stageBefore);
  await readyCard(stage)
    .locator('[data-slot="receipt-analysis"] [data-attribution="panel"]')
    .waitFor();
  assert.ok((await panel.locator("[data-slice] [data-bar]").count()) > 0);
  const chooseDimension = async (label, key) => {
    await panel.getByRole("button", { name: /^切换拆解维度/ }).click();
    await page.getByRole("menuitemradio", { name: label, exact: true }).click();
    await current(key).waitFor();
  };
  await chooseDimension("职级", "job_level_band");
  await chooseDimension("部门", "department_name");
  const slices = panel.locator("[data-slice]");
  const expand = button(panel, /^展开全部 \d+ 项$/);
  await expand.waitFor();
  assert.equal(await slices.count(), 10);
  const total = Number(/\d+/.exec(await expand.innerText())[0]);
  await expand.click();
  assert.equal(await slices.count(), total);
  await button(panel, "收起至前 10 项").click();
  assert.equal(await slices.count(), 10);
  await button(panel, "扫描各维度").click();
  const clues = panel.getByRole("group", { name: "各维度线索" });
  await clues.getByRole("button", { name: /^职族/ }).click();
  await current("job_family_name").waitFor();
  await switchMeasure(page, panel, /离职率/);
  await panel.locator('[data-breakdown="weighted_change"]').waitFor();
  await panel.getByText(/自身贡献合计/).waitFor();
  await panel.getByText(/构成贡献合计/).waitFor();
  await button(panel, "怎么算的").click();
  await panel.getByText(/高于整体中点.*%/).waitFor();
  await panel.getByRole("columnheader", { name: "自身贡献" }).waitFor();
  await panel.getByRole("columnheader", { name: "构成贡献" }).waitFor();
  await assertNoNativeControls(panel, "Attribution panel");
  await button(panel, "关闭归因拆解").click();
  await panel.waitFor({ state: "detached" });
  await button(readyCard(stage), "归因拆解").click();
  await chooseHeadcount();
  await chooseDimension("职级", "job_level_band");
  await button(panel, "按此维度查看主卡").click();
  await controlPill(stage, /^分组\s*职级$/).waitFor();
  await button(readyCard(stage), "归因拆解").click();
  await chooseHeadcount();
  await current("job_level_band").waitFor();
  await panel
    .getByRole("button", { name: /^只看这个群体/ })
    .first()
    .click();
  await button(readyCard(stage), "返回原范围").click();
  await button(readyCard(stage), "返回原范围").waitFor({ state: "detached" });
  await controlPill(stage, /^分组\s*职级$/).waitFor();
  await panel.waitFor({ state: "detached" });
  await button(readyCard(stage), "归因拆解").focus();
  const viewport = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 812 });
  const adjust = button(page, "调整查询");
  await adjust.and(page.locator(":focus")).waitFor();
  await adjust.click();
  const sheet = page.getByRole("dialog", { name: "调整查询" });
  await button(sheet, "分组").click();
  const group = page.getByRole("dialog", { name: "选择分组维度" });
  const search = group.getByRole("searchbox");
  await waitForOverlay(group);
  const bounds = await search.boundingBox();
  await search.fill("没有这个字段");
  await group.getByText("没有匹配的字段").waitFor();
  assert.deepEqual(await search.boundingBox(), bounds);
  await search.fill("性别");
  await button(group, "性别").waitFor();
  // Crossing the toolbar breakpoint while typing must keep this editor and its draft.
  await page.setViewportSize(viewport);
  await page.waitForFunction(() => document.querySelector("[data-workspace]")?.clientWidth >= 580);
  await search.and(page.locator(":focus")).waitFor();
  assert.equal(await search.inputValue(), "性别");
  await page.setViewportSize({ width: 390, height: 812 });
  await page.waitForFunction(() => document.querySelector("[data-workspace]")?.clientWidth < 580);
  await search.press("Escape");
  assert.equal(await search.inputValue(), "");
  await button(group, "交叉分组").click();
  await button(group, "应用").waitFor();
  assert.deepEqual(await search.boundingBox(), bounds);
  await button(group, "返回调整查询").click();
  await button(sheet, "分组").and(page.locator(":focus")).waitFor();
  await button(sheet, "对比").click();
  const compareEditor = page.getByRole("dialog", { name: "选择对比方式" });
  await button(compareEditor, "指定对照时间…").click();
  await button(compareEditor, "返回对比方式").and(page.locator(":focus")).waitFor();
  assert.equal(await compareEditor.getByRole("button", { name: /^返回/ }).count(), 1);
  await button(compareEditor, "返回对比方式").click();
  await button(compareEditor, "指定对照时间…").and(page.locator(":focus")).waitFor();
  await button(compareEditor, "返回调整查询").click();
  await button(sheet, "对比").and(page.locator(":focus")).waitFor();
  await button(sheet, "筛选").click();
  const filterEditor = page.getByRole("dialog", { name: "添加筛选" });
  await button(filterEditor, "工作地点").click();
  await button(filterEditor, "返回筛选字段").and(page.locator(":focus")).waitFor();
  assert.equal(await filterEditor.getByRole("button", { name: /^返回/ }).count(), 1);
  await button(filterEditor, "返回筛选字段").click();
  await button(filterEditor, "工作地点").and(page.locator(":focus")).waitFor();
  await button(filterEditor, "返回调整查询").click();
  await button(sheet, "归因拆解").click();
  await chooseHeadcount();
  await slices.first().waitFor();
  await chooseDimension("部门", "department_name");
  assert.equal(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth), true);
  await button(panel, "关闭归因拆解").click();
  await panel.waitFor({ state: "detached" });
  await adjust.and(page.locator(":focus")).waitFor();
  // Direct summary edits use the same drawer and search field as the toolbar.
  const editor = await openControl(page, stage, /^指标/, "增减指标");
  await waitForOverlay(editor);
  await editor.getByRole("searchbox", { name: "搜索可添加指标" }).waitFor();
  await editor
    .getByRole("button", { name: /^下移 / })
    .first()
    .waitFor();
  await page.keyboard.press("Escape");
  await editor.waitFor({ state: "hidden" });
  await page.setViewportSize(viewport);
  await button(readyCard(stage), "归因拆解").waitFor();
  assert.equal(
    mockLlm.getRequestCount(),
    callsBefore,
    "Explaining a card from its own button must take no LLM call",
  );

  await page.goto("/chat");
  const chat = page.getByRole("region", { name: "AI 对话" });
  await chat.getByLabel("向 AI 助手提问").fill(ASK_DRIVERS);
  await button(chat, "发送").click();
  const exhibit = chat.getByRole("region", { name: /^卡片 · .*归因拆解$/ });
  await exhibit.locator('[data-breakdown="weighted_change"]').waitFor();
  assert.equal(await exhibit.locator(".pa-result-sheet").count(), 0);
  assert.ok((await exhibit.locator("[data-slice]").count()) > 0);
  const brief = chat.getByRole("article", { name: "AI 回答" });
  await brief.getByText(attributionLead).waitFor();
  await assertNoNativeControls(exhibit, "Attribution exhibit");
  await brief.getByRole("button", { name: /本轮 .* 张卡片/ }).click();
  const index = page.getByRole("dialog", { name: "本轮卡片" });
  await index.getByRole("button", { name: /归因拆解/ }).click();
  await index.waitFor({ state: "hidden" });
  await exhibit.evaluate((element) => {
    if (!element.contains(document.activeElement))
      throw Error("本轮卡片菜单没有把焦点交给归因卡片");
  });

  await sessionAction(page, "整理为看板或报告");
  const dialog = page.getByRole("dialog", { name: "整理为看板或报告", exact: true });
  const unsupported = dialog
    .locator('[data-piece="card"]')
    .filter({ hasText: /归因拆解.*不支持存为视图/ })
    .getByRole("checkbox");
  assert.ok(await unsupported.isDisabled());
  assert.ok(!(await unsupported.isChecked()));
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });

  await exhibit.getByRole("button", { name: /放大查看/ }).click();
  const zoom = page.getByRole("dialog", { name: /全屏预览/ });
  await zoom.locator('[data-breakdown="weighted_change"]').waitFor();
  await button(zoom, "在探索中打开").click();
  await page.waitForURL((url) => url.searchParams.get("run")?.startsWith("attr_"));
  await stage.locator('[data-breakdown="weighted_change"]').waitFor();
  await button(stage, "打开原卡片").click();
  await page.waitForURL((url) => url.searchParams.get("run")?.startsWith("attr_") === false);
  await readyCard(stage).locator('section[data-comparison="yoy"]').waitFor({ state: "attached" });
}

async function verifyInlineRecords(page) {
  await page.goto("/chat");
  const chat = page.getByRole("region", { name: "AI 对话" });
  await chat.getByLabel("向 AI 助手提问").fill(ASK_RECORDS);
  await button(chat, "发送").click();
  const list = chat.getByRole("region", { name: "人员名单", exact: true });
  await list.locator("tbody tr").first().waitFor();
  await list.locator("thead").getByText("员工姓名").waitFor();
  assert.equal(await list.locator("thead").getByText("全职当量").count(), 0);
  await button(list, "调整字段").click();
  const picker = page.getByRole("dialog", { name: "显示字段" });
  const search = picker.getByRole("searchbox", { name: "搜索可显示的字段" });
  await search.fill("当量");
  assert.equal(await picker.getByRole("checkbox").count(), 1);
  await picker.getByRole("checkbox", { name: "全职当量", exact: true }).click();
  await search.press("Escape");
  assert.equal(await search.inputValue(), "");
  await search.and(page.locator(":focus")).waitFor();
  await page.keyboard.press("Escape");
  await list.locator("thead").getByText("全职当量").waitFor();
  await chat
    .locator("[data-exhibit]")
    .getByRole("button", { name: /放大查看/ })
    .click();
  const zoom = page.getByRole("dialog", { name: /全屏预览/ });
  await zoom
    .getByRole("region", { name: "人员名单" })
    .locator("thead")
    .getByText("全职当量")
    .waitFor();
  await zoom.locator("[data-drilldown-cell]").first().click();
  assert.equal(await page.getByRole("dialog", { name: "人员名单" }).count(), 0);
  await page.keyboard.press("Escape");
  await zoom.waitFor({ state: "hidden" });
  await button(list, "收起人员名单").click();
  assert.equal(await list.locator("tbody tr").count(), 0);
  await button(list, "展开人员名单").click();
  await list.locator("tbody tr").first().waitFor();
  await chat.getByText("已按月末在职口径查询。").waitFor();
  await page.reload();
  await list.locator("tbody tr").first().waitFor();
  assert.equal(await list.locator("thead").getByText("全职当量").count(), 0);
  assert.equal(
    await page.getByRole("dialog", { name: /^(人员名单|构成记录|分母记录)$/ }).count(),
    0,
  );
  await chat
    .locator("[data-exhibit]")
    .getByRole("button", { name: /放大查看/ })
    .click();
  await button(zoom, "在探索中打开").click();
  const result = page.getByRole("region", { name: "探索结果" });
  await result
    .getByRole("region", { name: "人员名单", exact: true })
    .locator("tbody tr")
    .first()
    .waitFor();
  assert.equal(await page.getByRole("dialog", { name: "人员名单" }).count(), 0);
}

async function verifyLongReply(page, mockLlm) {
  await page.goto("/chat");
  const chat = page.getByRole("region", { name: "AI 对话" });
  await chat.getByLabel("向 AI 助手提问").fill(ASK_LONG);
  await button(chat, "发送").click();
  const answer = chat.locator("[data-turn]").last();
  await answer.getByText("分析段落 18", { exact: true }).waitFor();
  const measure = () =>
    answer.evaluate(async (element) => {
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const viewport = element.closest('[data-slot="scroll-area-viewport"]');
      return {
        offset: element.getBoundingClientRect().top - viewport.getBoundingClientRect().top,
        remaining: viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop,
      };
    });
  assert.ok(Math.abs((await measure()).offset) < 2, "长回答从开头读起");
  await answer.evaluate((element) =>
    element.closest('[data-slot="scroll-area-viewport"]').scrollBy(0, 210),
  );
  assert.ok((await measure()).remaining > 48);
  const paragraph = page.locator("[data-turn]").last().getByText("分析段落 9", { exact: true });
  const baseline = () =>
    paragraph.evaluate(async (node) => {
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return (
        node.getBoundingClientRect().top -
        node.closest('[data-slot="scroll-area-viewport"]').getBoundingClientRect().top
      );
    });
  await paragraph.evaluate((el) => el.scrollIntoView({ block: "start" }));
  const before = await baseline();
  await page.getByRole("link", { name: "看板", exact: true }).click();
  await button(page, "展开全屏").waitFor();
  assert.ok(Math.abs((await baseline()) - before) < 3, "在边栏保留同一段落");
  await button(page, "展开全屏").click();
  await chat.waitFor();
  assert.ok(Math.abs((await baseline()) - before) < 3, "回到全屏保留同一段落");
  await button(chat, "回到最新消息").click();
  assert.ok((await measure()).remaining < 2);
  await answer.evaluate((element) =>
    element.closest('[data-slot="scroll-area-viewport"]').scrollBy(0, -32),
  );
  const reading = await measure();
  assert.ok(Math.abs(reading.remaining - 32) < 2);
  mockLlm.release();
  await answer.getByText("已全部生成。").waitFor();
  await button(answer, "复制回答").waitFor({ state: "attached" });
  assert.ok(Math.abs((await measure()).offset - reading.offset) < 2, "流式回答完成时保留阅读位置");
  await button(chat, "回到最新消息").click();
  assert.ok((await measure()).remaining < 2);
  assert.equal(await answer.getByRole("button", { name: /本轮 .* 张卡片/ }).count(), 0);
}

async function verifyRecalculation(page) {
  await page.goto("/explore?view=ytd_turnover_overview");
  const stage = page.getByRole("region", { name: "探索结果" });
  await controlPill(stage, /^分组\s*事业部/).waitFor();
  const card = stage.locator("article").first();
  const trigger = card.getByRole("button", { name: /^分组/ });
  const popup = page.getByRole("dialog", { name: "选择分组维度" });
  const focused = trigger.and(page.locator(":focus"));
  await trigger.press("Enter");
  await popup.waitFor();
  await page.keyboard.press("Escape");
  await popup.waitFor({ state: "hidden" });
  await focused.waitFor();

  // Capture the same result before and during recomputation. Its heading can change on success.
  const positions = () =>
    card.evaluate((el) => {
      return ["h2", "[data-capsules=live]", "[data-stage=table]"].map((selector) => {
        const { top, height } = el.querySelector(selector).getBoundingClientRect();
        return [top - el.getBoundingClientRect().top, height];
      });
    });
  // Hold each recomputation until we have observed both layout and keyboard focus.
  let pending;
  await page.route("**/_serverFn/*", async (route) => {
    if (route.request().method() === "POST") await pending;
    await route.continue();
  });
  await page.evaluate(() => document.fonts.ready);
  async function regroup(next, moveFocus = false) {
    // A modal drawer hides the underlying result from the accessibility tree.
    const before = await positions();
    await trigger.press("Enter");
    await popup.waitFor();
    const gate = Promise.withResolvers();
    pending = gate.promise;
    const status = stage.getByRole("status", { name: "重算进度" });
    let active;
    try {
      await button(popup, next).press("Enter");
      await stage.locator('article[aria-busy="true"]').waitFor();
      await focused.waitFor();
      assert.equal((await status.innerText()).trim(), `正在按${next}重算，仍显示上次结果`);
      assert.equal(await trigger.getAttribute("aria-disabled"), "true");
      await page.keyboard.press("Enter");
      assert.equal(await popup.count(), 0);
      assert.deepEqual(
        await positions(),
        before,
        "Recalculating must leave title, controls and table in place",
      );
      if (moveFocus) await page.keyboard.press("Tab");
      active = await page.evaluateHandle(() => document.activeElement);
      assert.ok(await active.evaluate((el) => el !== document.body && el !== null));
      if (moveFocus) assert.equal(await focused.count(), 0);
    } finally {
      gate.resolve();
    }
    await controlPill(stage, new RegExp(`^分组\\s*${next}$`)).waitFor();
    assert.ok(
      await active.evaluate((el) => el === document.activeElement),
      "Completing a query must preserve the current focus",
    );
    await active.dispose();
    assert.equal((await status.innerText()).trim(), "");
    const heading = await card.locator("h2").innerText();
    const titlebar = page.locator('[data-slot="titlebar"]');
    // Keep the page heading for assistive technology, without a second visible title.
    await titlebar
      .getByRole("heading", { level: 1, name: heading, exact: true })
      .waitFor({ state: "attached" });
    assert.equal(
      await titlebar
        .getByText(heading, { exact: true })
        .evaluateAll(
          (elements) => elements.filter((el) => el.getBoundingClientRect().width > 1).length,
        ),
      0,
      "Card title should not be repeated in the titlebar",
    );
  }
  await regroup("职级");
  await regroup("事业部（一级组织）", true);
  await page.setViewportSize({ width: 390, height: 844 });
  await card.and(page.locator("[data-compact-tools]")).waitFor();
  await regroup("职级");
  const table = card.locator('[data-stage="table"]');
  await page.waitForFunction(
    (el) =>
      el.tabIndex === 0 &&
      el.scrollWidth > el.clientWidth &&
      parseFloat(el.style.scrollPaddingTop) > 0 &&
      parseFloat(el.style.scrollPaddingLeft) > 0,
    await table.elementHandle(),
  );
  await table.focus();
  await page.keyboard.press("ArrowRight");
  await page.waitForFunction((el) => el.scrollLeft > 0, await table.elementHandle());
}

async function verifyReleaseTools(page) {
  const group = page.getByRole("group", { name: "发布与保护" });
  const trigger = button(group, "发布详情");
  const popup = page.getByRole("dialog", { name: "当前发布详情" });
  await trigger.click();
  await waitForOverlay(popup);
  await page.keyboard.press("Escape");
  await popup.waitFor({ state: "hidden" });
  await trigger.and(page.locator(":focus")).waitFor();
}

async function waitForOverlay(panel) {
  await panel.evaluate(async (node) => {
    while (node.isConnected && node.hasAttribute("data-starting-style")) {
      await new Promise(requestAnimationFrame);
    }
    await Promise.all(node.getAnimations().map((animation) => animation.finished));
  });
}

async function verifyWorkspaceKeys(page, dashboardId, mockLlm) {
  const calls = mockLlm.getRequestCount();
  const toggle = button(page, "打开 AI 助手侧栏");
  const side = page.locator("aside[data-presentation]");
  for (const [path, name] of [
    ["/boards", "新建看板或报告"],
    ["/admin/terms", "新建术语"],
    ["/admin/packs", "新建权限包"],
    ["/admin/users", "新建成员"],
  ]) {
    await page.goto(path);
    await button(page, name).first().click();
    const form = page.getByRole("dialog").first();
    await waitForOverlay(form);
    const field = form.getByRole("textbox").first();
    await field.fill("草稿");
    for (const key of ["j", "k"]) {
      await page.keyboard.press(`ControlOrMeta+${key}`);
      await page.keyboard.insertText(key);
      assert.ok(await field.evaluate((el) => document.activeElement === el), path);
    }
    assert.equal(await field.inputValue(), "草稿jk");
    assert.equal(await page.getByRole("combobox", { name: "全局搜索" }).count(), 0);
    if (path === "/boards") {
      const notes = form.getByRole("textbox").last();
      await notes.fill("说明");
      await page.keyboard.press("ControlOrMeta+j");
      await page.keyboard.insertText("内容");
      await page.keyboard.press("Enter");
      assert.equal(await notes.inputValue(), "说明内容\n");
    }
    await page.keyboard.press("Escape");
    await form.waitFor({ state: "hidden" });
  }
  assert.equal(mockLlm.getRequestCount(), calls);

  // History navigation can still leave a modal even when shell shortcuts cannot.
  await page.goto("/boards");
  await page.getByRole("button", { name: /全局搜索/ }).click();
  const search = page.getByRole("combobox", { name: "全局搜索" });
  await search.fill("业务术语管理");
  await page
    .getByRole("option", { name: /业务术语管理/ })
    .first()
    .click();
  await button(page, "新建术语").click();
  const term = page.getByRole("dialog", { name: "新建术语" }).getByRole("textbox").first();
  await term.fill("保留术语");
  await page.goBack();
  const leave = button(page, "放弃并离开");
  await waitForOverlay(page.getByRole("alertdialog"));
  await button(page.getByRole("alertdialog"), "取消").and(page.locator(":focus")).waitFor();
  await page.keyboard.press("Escape");
  await leave.waitFor({ state: "hidden" });
  assert.equal(await term.inputValue(), "保留术语");
  await page.goBack();
  await leave.click();
  await page.waitForURL("/boards");

  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 840 });
    await page.goto(`/boards/${dashboardId}`);
    const tile = page.getByRole("region", { name: originalView });
    await readyCard(tile).waitFor();
    const zoom = button(tile, `放大查看：${originalView}`);
    if (await zoom.isVisible()) await zoom.click();
    else {
      await button(tile, `卡片操作：${originalView}`).click();
      await page.getByRole("menuitem", { name: "放大查看" }).click();
    }
    const preview = page.getByRole("dialog", { name: `${originalView} · 全屏预览` });
    await preview.and(page.locator(":focus")).waitFor();
    for (const key of ["j", "k"]) {
      await page.keyboard.press(`ControlOrMeta+${key}`);
      await page.keyboard.insertText("仅供预览");
      assert.ok(await preview.evaluate((node) => node.contains(document.activeElement)));
    }
    await page.keyboard.press("Enter");
    await page.keyboard.press("Escape");
    await preview.waitFor({ state: "hidden" });
    await toggle.waitFor();
    assert.equal(mockLlm.getRequestCount(), calls);

    await boardAction(page, "演示");
    const exit = page.getByRole("button", { name: /退出演示/ });
    await exit.waitFor();
    await page.keyboard.press("Shift+Tab");
    assert.ok(
      await page.evaluate(
        () =>
          document.activeElement === document.body ||
          !!document.activeElement.closest('[data-mode="present"]'),
      ),
      "演示时焦点进入了被遮住的工作区",
    );
    await exit.focus();
    const fold = () => page.evaluate(() => document.documentElement.dataset.sidebar);
    const initialFold = await fold();
    for (const key of ["b", "["]) {
      await page.keyboard.press(`ControlOrMeta+${key}`);
      assert.equal(await fold(), initialFold);
    }
    await page.keyboard.press("ControlOrMeta+j");
    await exit.click();
    await toggle.waitFor();
    await button(page, "编辑").click();
    await toggle.click();
    await waitForOverlay(side);
    if (width === 1440) {
      await side.getByTitle("切换对话").click();
      const sessions = page.locator('[aria-label="对话列表"]');
      await sessions.waitFor();
      await page.keyboard.press("ControlOrMeta+j");
      await toggle.waitFor();
      await toggle.click();
      await waitForOverlay(side);
      assert.equal(await sessions.isVisible(), false);
      await button(side, "展开全屏").click();
    }
    await page.locator("[data-page-measure][inert]").waitFor();
    const outer =
      width === 1440
        ? page.locator(".cromma-shell-sidebar button[aria-expanded]").first()
        : button(page, "收起 AI 助手侧栏");
    await outer.focus();
    await page.keyboard.press("Escape");
    await button(page, "完成").waitFor();
    assert.equal(
      await side.getAttribute("data-presentation"),
      width === 1440 ? "docked" : "hidden",
    );
  }
}

async function verifyDraftNavigation(page, dashboard) {
  const confirmation = page.getByRole("alertdialog");
  const create = page.getByRole("dialog", { name: "新建看板或报告" });
  async function leaveForm(field) {
    await field.fill("待处理的修改");
    await page.goBack();
    await waitForOverlay(confirmation);
    await button(confirmation, "取消").click();
    await confirmation.waitFor({ state: "hidden" });
    assert.equal(await field.inputValue(), "待处理的修改");
    await page.goBack();
    await button(confirmation, "放弃并离开").click();
    await field.waitFor({ state: "hidden" });
  }
  for (const label of ["看板", "探索"]) {
    await page.goto("/units");
    await page.getByRole("link", { name: label, exact: true }).click();
    await page.waitForURL(label === "看板" ? "/boards" : "/explore");
    await page.keyboard.press("ControlOrMeta+k");
    await page.getByRole("combobox", { name: "全局搜索" }).fill("新建看板");
    await page.getByRole("option", { name: /新建看板或报告/ }).click();
    await leaveForm(create.getByRole("textbox").first());
    await page.waitForURL("/units");
  }
  await page.goto("/boards?scope=shared&create=true");
  await waitForOverlay(create);
  await button(create, "取消").click();
  await page.waitForURL("/boards?scope=shared");
  await page
    .getByRole("list", { name: "看板列表" })
    .getByRole("link", { name: dashboard.title })
    .click();
  await boardAction(page, "看板设置");
  await leaveForm(
    page.getByRole("dialog", { name: "看板设置" }).getByLabel("名称", { exact: true }),
  );
  await page.waitForURL("/boards?scope=shared");
}

async function verifyWorkspaceReturns(page, dashboardId) {
  const board = `/boards/${dashboardId}`;
  const toggle = button(page, "打开 AI 助手侧栏");
  const side = page.locator("aside[data-presentation]");
  async function ask() {
    await toggle.click();
    await side.getByLabel("向 AI 助手提问").fill(ASK_DERIVED);
    await button(side, "发送").click();
  }
  async function inspectAndReturn() {
    const card = side.getByRole("region", { name: `卡片 · ${derivedCardTitle}` });
    await readyCard(card).waitFor();
    const inspect = button(card, "在探索中打开");
    if (await inspect.isVisible()) await inspect.click();
    else {
      await button(card, "卡片操作").click();
      await page.getByRole("menuitem", { name: "在探索中打开" }).click();
    }
    await button(page, "返回上页").click();
  }
  await page.setViewportSize({ width: 1440, height: 840 });
  await page.goto(board);
  await ask();
  const tile = page.getByRole("region", { name: "各组织在职人数" });
  await readyCard(tile).waitFor();
  await button(tile, "卡片操作：各组织在职人数").click();
  await page.getByRole("menuitem", { name: "在探索中打开" }).click();
  await button(page, "返回看板").waitFor();
  const original = page.url();
  await inspectAndReturn();
  await page.waitForURL(original);
  await button(page, "返回看板").click();
  await page.waitForURL(board);

  await page.setViewportSize({ width: 1715, height: 840 });
  await page.goto("/units");
  const query = page.getByLabel("搜索指标字典");
  const reader = page.getByRole("region", { name: "指标详情" });
  await button(reader, "查看数据").waitFor();
  await button(page.getByRole("table", { name: "指标列表" }), "在职人数")
    .first()
    .click();
  await query.fill("离职");
  await page.getByText("正在阅读的指标不在筛选结果中").waitFor();
  await reader.getByRole("heading", { name: "在职人数", exact: true }).waitFor();
  await page.getByRole("tab", { name: "我的指标" }).click();
  await page.waitForURL(/tab=personal/);
  assert.equal(await query.inputValue(), "离职");
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByRole("combobox", { name: "全局搜索" }).fill("指标字典");
  await page
    .getByRole("option", { name: /指标字典/ })
    .first()
    .click();
  await page.waitForURL("/units");
  await button(reader, "查看数据").waitFor();
  assert.equal(await query.inputValue(), "");
  await query.fill("离职");
  await button(page.getByRole("table", { name: "指标列表" }), "在职 FTE").waitFor({
    state: "hidden",
  });
  await button(page.getByRole("table", { name: "指标列表" }), "当月离职人数").click();
  await button(reader, "查看数据").waitFor();
  await ask();
  await inspectAndReturn();
  await reader.getByRole("heading", { name: "当月离职人数" }).first().waitFor();
  assert.equal(await query.inputValue(), "离职");
  await page.goto("/units?metric=active_headcount");
  await button(reader, "查看数据").waitFor();
  await query.fill("离职");
  await button(page.getByRole("table", { name: "指标列表" }), "在职 FTE").waitFor({
    state: "hidden",
  });
  await button(page.getByRole("table", { name: "指标列表" }), "当月离职人数").waitFor();
  await reader.getByRole("heading", { name: "在职人数" }).first().waitFor();

  // Hold the first receipt across the board's leave confirmation.
  await page.goto(board);
  const release = Promise.withResolvers();
  const turns = "**/api/agent/turns";
  const hold = async (route) => {
    const response = await route.fetch();
    await release.promise;
    await route.fulfill({ response });
  };
  await page.route(turns, hold);
  try {
    const started = page.waitForRequest(turns);
    await ask();
    await started;
    await button(page, "编辑").click();
    await button(page, "添加文本").click();
    await page.getByLabel("内容（支持 Markdown）").fill("只放弃这段草稿");
    await page.getByRole("link", { name: "AI 助手", exact: true }).click();
    const leave = button(page, "放弃并离开");
    await leave.waitFor();
    release.resolve();
    const answer = side.getByText(agentAnswerText).first();
    await answer.waitFor();
    await leave.click();
    await page.waitForURL(/\/chat\/[^/]+$/);
    await answer.waitFor();
  } finally {
    release.resolve();
    await page.unroute(turns, hold);
  }
}

// A successful write can offer a next action. It must not steal it.
async function verifyBoardFeedback(page) {
  await page.setViewportSize({ width: 690, height: 840 });
  await page.goto("/boards");
  const create = page.getByRole("dialog", { name: "新建看板或报告" });
  await button(page, "新建看板或报告").first().click();
  await create.getByRole("textbox").first().fill("双栏操作验收");
  await button(create, "创建").click();
  await page.waitForURL(/\/boards\/[^/?]+$/);
  const original = page.url();
  await button(page, "打开 AI 助手侧栏").click();
  await page.locator('aside[data-presentation="docked"]').waitFor();
  await button(page, "添加文本").click();
  const form = page.getByRole("form", { name: "添加文本" });
  const text = form.getByLabel("内容（支持 Markdown）");
  await text.fill("保留在当前页的文字");
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByRole("combobox", { name: "全局搜索" }).fill("新建看板");
  await page.getByRole("option", { name: /新建看板或报告/ }).click();
  await create.getByRole("textbox").first().fill("另外一份看板");
  await button(create, "创建").click();
  const notice = page.getByRole("dialog").filter({ hasText: "已创建「另外一份看板」" });
  await button(notice, "打开").waitFor();
  assert.equal(page.url(), original);
  assert.equal(await page.getByRole("alertdialog").count(), 0);
  assert.equal(await text.innerText(), "保留在当前页的文字");
  await button(notice, "打开").click();
  await button(page.getByRole("alertdialog"), "取消").click();
  await page.getByRole("alertdialog").waitFor({ state: "hidden" });
  assert.equal(page.url(), original);
  await button(form, "保存").click();
  await form.waitFor({ state: "hidden" });
  const undo = page.getByRole("dialog").filter({ hasText: "已更新看板" });
  await button(undo, "撤销").waitFor();
  const done = button(page, "完成");
  assert.ok(
    await done.evaluate((node) => {
      const r = node.getBoundingClientRect();
      return node.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    }),
    "成功通知挡住了编辑操作",
  );
  await done.click();
  await button(page, "编辑").waitFor();
}

async function verifyDraftSignOut(page) {
  await page.setViewportSize({ width: 1440, height: 840 });
  let signOuts = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/api/auth/sign-out")) signOuts++;
  });
  const form = page.getByRole("form", { name: "添加文本" });
  const confirm = page.getByRole("alertdialog");
  await button(page, "编辑").click();
  for (const action of ["取消", "放弃并离开"]) {
    await button(page, "添加文本").click();
    await form.getByLabel("内容（支持 Markdown）").fill("退出前的草稿");
    await page.getByRole("button", { name: /验收管理员.*admin@example/ }).click();
    await page.getByRole("menuitem", { name: "退出登录" }).click();
    await waitForOverlay(confirm);
    assert.equal(signOuts, 0);
    await button(confirm, action).click();
    if (action === "取消") {
      await button(form, "保存").click();
      await form.waitFor({ state: "hidden" });
      await page.getByText("退出前的草稿", { exact: true }).first().waitFor();
    }
  }
  await page.waitForURL("/login");
  await button(page, "登录").waitFor();
  assert.equal(signOuts, 1);
  assert.equal(await confirm.count(), 0);
}

async function verifyWorkspaceMotion(page) {
  await page.goto("/chat");
  const side = page.locator("aside[data-presentation]");
  await page.getByRole("region", { name: "AI 对话" }).waitFor();
  assert.equal(
    await side.getByRole("button", { name: /在看板旁打开|切回右侧边栏|展开全屏/ }).count(),
    0,
  );
  const fullWidth = (await side.boundingBox()).width;
  const trace = async (action) => {
    const recorder = await page.evaluateHandle(() => {
      const shell = document.querySelector(".cromma-shell");
      const nav = shell.querySelector(".cromma-shell-sidebar");
      const pane = shell.querySelector("[data-page-measure]");
      const widths = [];
      const positions = [];
      let shifted = false;
      let frame;
      function sample() {
        shifted ||= shell.scrollLeft !== 0 || nav.getBoundingClientRect().left !== 0;
        const width = pane.getBoundingClientRect().width;
        if (width) {
          if (widths.at(-1) !== width) widths.push(width);
          const panel = shell.querySelector("aside[data-presentation]")?.getBoundingClientRect();
          if (panel?.width && panel.left < innerWidth && panel.left !== positions.at(-1)) {
            positions.push(panel.left);
          }
        }
        frame = requestAnimationFrame(sample);
      }
      sample();
      return () => {
        cancelAnimationFrame(frame);
        return { shifted, widths, positions };
      };
    });
    await action();
    const result = await recorder.evaluate(async (stop) => {
      await new Promise(requestAnimationFrame);
      return stop();
    });
    await recorder.dispose();
    assert.ok(!result.shifted, "助手开合时外壳与左侧导航原地不动");
    return result;
  };

  async function leaveChat() {
    const navigation = await trace(async () => {
      await page.getByRole("link", { name: "看板", exact: true }).click();
      await page.getByLabel("看板列表", { exact: true }).waitFor();
    });
    assert.deepEqual(navigation.widths, [fullWidth], "从空白对话进入看板首帧即占满工作区");
    assert.deepEqual(navigation.positions, [], "切页时助手不在右栏退场");
  }
  await leaveChat();

  const toggle = button(page, "打开 AI 助手侧栏");
  const enter = await trace(async () => {
    await toggle.click();
    await waitForOverlay(side);
  });
  const exit = await trace(async () => {
    await button(page, "收起 AI 助手侧栏").click();
    await side.waitFor({ state: "hidden" });
  });
  assert.equal(enter.widths.length, 2, "打开助手时看板只改变一次宽度");
  assert.deepEqual(exit.widths, enter.widths.toReversed(), "关闭助手直接恢复看板宽度");
  const path = enter.positions;
  assert.ok(path.length > 1 && path.every((x, i) => !i || x < path[i - 1]), "助手入场无回跳");
  assert.ok(path[0] - path.at(-1) < 32, "停靠助手在栏内出现，保留页面底色");
  assert.deepEqual(exit.positions, path.slice(-1), "停靠栏关闭时直接释放占位");
  await toggle.click();
  await waitForOverlay(side);
  const zoom = await button(side, "展开全屏").boundingBox();
  await button(side, "展开全屏").click();
  assert.deepEqual(
    await button(side, "切回右侧边栏").boundingBox(),
    zoom,
    "放大后原位置仍是还原操作",
  );
  assert.equal(new URL(page.url()).pathname, "/boards");
  await page.keyboard.press("Escape");
  await button(side, "展开全屏").waitFor();
  await page.keyboard.press("Escape");
  await toggle.and(page.locator(":focus")).waitFor();
  await toggle.click();
  await page.getByRole("link", { name: "AI 助手", exact: true }).click();
  await page.waitForURL("/chat");
  await leaveChat();
}

async function verifyInitialShell(newPage, storageState) {
  // The browser must be able to lay out the shell before hydration or any resize callbacks.
  const page = await newPage({ javaScriptEnabled: false, storageState });
  await page.goto("/boards");
  for (const width of [390, 900, 916, 1200]) {
    await page.setViewportSize({ width, height: 790 });
    const pane = await page.locator("[data-page-measure]").boundingBox();
    assert.equal(pane.width, width < 916 ? width - 12 : Math.max(678, width - 282));
  }
  await page.context().close();
}

async function verifyShellAndOverlays(page) {
  const desktop = page.viewportSize();
  await verifyWorkspaceMotion(page);
  await page.goto("/admin/users");
  const toggle = button(page, "打开 AI 助手侧栏");
  const create = button(page, "新建成员");
  const pane = page.locator("[data-page-measure]");
  const table = page.getByRole("table").first();
  await table.getByRole("row").nth(1).waitFor();
  for (const width of [1720, 1280, 900, 390, 320]) {
    await page.setViewportSize({ width, height: 790 });
    const key = await toggle.boundingBox();
    const main = await create.boundingBox();
    assert.ok(
      key.x >= main.x + main.width && key.x + key.width <= width,
      "Page actions remain reachable",
    );
  }
  const side = page.locator("aside[data-presentation]");
  const nav = page.locator(".cromma-shell-sidebar");
  for (const width of [390, 689, 690, 768, 900, 916, 1024, 1100, 1200, 1440]) {
    await page.setViewportSize({ width, height: 790 });
    await (width < 916 ? page.locator(".cromma-shell-strip") : nav).waitFor();
    const before = await pane.boundingBox();
    const anchor = await toggle.boundingBox();
    const left = await nav.boundingBox();
    await toggle.click();
    await waitForOverlay(side);
    const opened = await pane.boundingBox();
    const assistant = await side.boundingBox();
    assert.deepEqual(await button(page, "收起 AI 助手侧栏").boundingBox(), anchor);
    assert.equal(await page.getByRole("button", { name: /^收起 AI 助手/ }).count(), 1);
    assert.equal(await button(side, "展开全屏").count(), width < 690 ? 0 : 1);
    assert.deepEqual(await nav.boundingBox(), left, "打开助手不改变导航");
    if (width < 690) {
      assert.deepEqual(opened, before);
      assert.deepEqual(assistant, before, "只覆盖工作区，保留导航");
      assert.ok(await pane.evaluate((el) => el.inert));
    } else {
      assert.ok(opened.width >= 352 && assistant.width >= 320);
      assert.equal(opened.x + opened.width + 6, assistant.x);
      assert.equal(assistant.x + assistant.width, before.x + before.width);
      assert.ok(!(await pane.evaluate((el) => el.inert)));
      await create.click({ trial: true });
    }
    await page.keyboard.press("Escape");
    await side.waitFor({ state: "hidden" });
    assert.deepEqual(await pane.boundingBox(), before);
    assert.deepEqual(await nav.boundingBox(), left, "关闭助手不改变导航");
    await toggle.and(page.locator(":focus")).waitFor();
  }
  const navEdge = nav.getByRole("separator");
  const agentEdge = page.getByRole("separator", { name: "调整 AI 助手宽度" });
  await page.setViewportSize({ width: 1440, height: 960 });
  await toggle.click();
  await waitForOverlay(side);
  await navEdge.press("End");
  // The left resize changes the keyboard limits of the opposite edge at layout.
  const constrainedEdge = agentEdge.and(page.locator('[aria-valuemax="544"]'));
  await constrainedEdge.press("End");
  assert.equal((await pane.boundingBox()).width, 352);
  const wide = await Promise.all([nav.boundingBox(), side.boundingBox()]);
  await page.setViewportSize({ width: 1024, height: 790 });
  await agentEdge.waitFor({ state: "hidden" });
  assert.equal((await pane.boundingBox()).width, 352);
  assert.equal((await side.boundingBox()).width, 320);
  await create.click();
  const member = page.getByRole("dialog", { name: "新建成员", exact: true });
  await waitForOverlay(member);
  await page.keyboard.press("Escape");
  await member.waitFor({ state: "hidden" });
  assert.ok(await side.isVisible(), "业务页操作不关闭助手");
  await page.setViewportSize({ width: 1440, height: 960 });
  await constrainedEdge.waitFor();
  assert.deepEqual(await Promise.all([nav.boundingBox(), side.boundingBox()]), wide);
  await navEdge.dblclick();
  await agentEdge.dblclick();
  await page.setViewportSize({ width: 390, height: 790 });
  await page.locator(".cromma-shell-strip button").click();
  await page.getByRole("dialog").getByRole("link", { name: "看板", exact: true }).click();
  await page.waitForURL("/boards");
  await side.waitFor({ state: "hidden" });
  await page.setViewportSize(desktop);

  for (const [path, label, title] of [
    ["/admin/users", "新建成员", "新建成员"],
    ["/admin/packs", "新建权限包", "新建数据权限包"],
    ["/explore", "选择指标分析", "选择指标分析"],
  ]) {
    await page.goto(path);
    const trigger = button(page, label);
    const dialog = page.getByRole("dialog", { name: title, exact: true });
    for (const reducedMotion of ["no-preference", "reduce"]) {
      await page.emulateMedia({ reducedMotion });
      await trigger.click();
      await dialog.waitFor();
      if (reducedMotion === "reduce") {
        assert.ok(
          await dialog.evaluate((el) =>
            el.getAnimations().every((animation) => animation.playState !== "running"),
          ),
        );
      }
      await waitForOverlay(dialog);
      if (path === "/admin/packs" && reducedMotion === "no-preference") {
        const name = dialog.getByRole("textbox").first();
        await name.fill("未提交的草稿");
        await page.keyboard.press("Escape");
        await trigger.press("Enter");
        await dialog.and(page.locator("[data-open]")).waitFor();
        await waitForOverlay(dialog);
        assert.equal(await name.inputValue(), "");
      }
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      await trigger.and(page.locator(":focus")).waitFor();
    }
    await page.emulateMedia({ reducedMotion: "no-preference" });
  }
}

async function verifyRecordLayouts(page) {
  const desktop = page.viewportSize();
  await page.goto("/boards");
  await page.getByRole("button", { name: /验收管理员/ }).click();
  await page.getByRole("menuitem", { name: "账户", exact: true }).click();
  const account = page.getByRole("dialog", { name: "账户" });
  const grant = button(account, "员工月末快照");
  await waitForOverlay(account);
  const before = await account.boundingBox();
  await grant.click();
  await account.getByText(/员工编号、员工姓名/).waitFor();
  assert.deepEqual(await account.boundingBox(), before);
  await grant.click();
  assert.equal(await grant.getAttribute("aria-expanded"), "false");

  await page.goto("/admin/packs");
  await button(page, "新建权限包").click();
  const pack = page.getByRole("dialog", { name: "新建数据权限包" });
  await pack.getByRole("checkbox", { name: /员工月末快照/ }).click();
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 640 });
    const field = (name) => pack.getByRole("radiogroup", { name, exact: true }).boundingBox();
    const required = await field("事业部（一级组织）");
    const optional = await field("部门");
    assert.equal(required.x, optional.x);
    assert.equal(required.width, optional.width);
  }

  await page.goto("/explore?view=monthly_workforce_flow");
  await page.locator('button[data-drilldown-cell="true"]').first().click();
  const sheet = page.getByRole("dialog", { name: "人员名单" });
  await waitForOverlay(sheet);
  const cells = sheet.locator("tbody tr").first().locator("td");
  const group = await cells.nth(1).innerText();
  const pager = sheet.getByLabel("跳至页码");
  const top = (await pager.boundingBox()).y;
  await sheet.getByLabel("搜索明细").fill(group);
  await sheet.getByText(/^匹配 [\d,]+ 条$/).waitFor();
  assert.equal((await pager.boundingBox()).y, top);
  const first = await cells.first().boundingBox();
  const viewport = sheet
    .locator('[data-slot="scroll-area-viewport"]')
    .filter({ has: page.locator("tbody") });
  const left = await viewport.evaluate((el) => {
    el.scrollLeft = el.scrollWidth;
    return el.scrollLeft;
  });
  assert.ok(left > 0);
  assert.equal((await cells.first().boundingBox()).x, first.x);
  await page.setViewportSize(desktop);

  const nextCell = page.locator('button[data-drilldown-cell="true"]').nth(1);
  await button(sheet, "关闭").click();
  await nextCell.press("Enter");
  const records = page.getByRole("dialog", { name: "构成记录" });
  await waitForOverlay(records);
  await page.keyboard.press("Escape");
  await records.waitFor({ state: "hidden" });
  await nextCell.and(page.locator(":focus")).waitFor();
}

async function verifyListLayouts(page) {
  const desktop = page.viewportSize();
  await page.goto("/units");
  const list = page.getByRole("table", { name: "指标列表" });
  const search = page.getByLabel("搜索指标字典");
  const edge = page.getByRole("separator", { name: "调整列表宽度" });
  await edge.waitFor();
  const directory = page.locator('[data-slot="list-pane"]');
  const reader = page.locator('[data-slot="reader-pane"]');
  const frame = await directory.boundingBox();
  const content = await reader.boundingBox();
  assert.equal(frame.y, content.y);
  assert.equal(frame.height, content.height);
  assert.equal(content.x - frame.x - frame.width, 6);
  assert.equal(frame.y, (await page.locator('[data-slot="titlebar"]').first().boundingBox()).y);
  const category = page.getByRole("combobox", { name: "业务域" });
  await category.click();
  await page.getByRole("option", { name: "人员规模", exact: true }).click();
  await button(page, "清除业务域筛选：人员规模").click();
  await category.and(page.locator(":focus")).waitFor();
  await search.fill("不存在的指标-验收");
  await button(reader, "清空搜索").waitFor();
  assert.deepEqual(await directory.boundingBox(), frame);
  assert.deepEqual(await reader.boundingBox(), content);
  await button(reader, "清空搜索").click();
  await search.and(page.locator(":focus")).waitFor();
  const initial = (await list.boundingBox()).width;
  await edge.press("ArrowRight");
  const resized = (await list.boundingBox()).width;
  assert.ok(resized > initial);
  await button(list, "在职人数").click();
  const details = page.getByRole("region", { name: "指标详情" });
  await details.getByRole("heading", { name: "在职人数", exact: true }).waitFor();
  const searchBox = await search.boundingBox();
  assert.equal(await button(page, "多选").count(), 0);
  await search.fill("当月离职人数");
  await button(list, "当月离职人数").click();
  await details.getByRole("heading", { name: "当月离职人数", exact: true }).waitFor();
  await search.fill("");
  assert.deepEqual(await search.boundingBox(), searchBox);
  await page.reload();
  await edge.waitFor();
  assert.equal((await list.boundingBox()).width, resized);
  await edge.dblclick();
  assert.equal((await list.boundingBox()).width, initial);

  await search.fill("在职");
  const current = button(list, "在职人数");
  await current.click();
  await page.setViewportSize({ width: 680, height: 740 });
  await button(details, "返回指标列表").click();
  await current.and(page.locator(":focus")).waitFor();
  assert.equal(await search.inputValue(), "在职");
  await page.setViewportSize(desktop);
  await edge.waitFor();
  assert.equal(await search.inputValue(), "在职");

  await page.goto("/admin/users");
  const links = page.getByRole("region", { name: "系统管理模块" });
  for (const name of ["成员与权限", "数据权限包", "数据与发布", "业务术语管理", "使用记录"]) {
    await links.getByRole("link", { name, exact: true }).click();
    await page.getByRole("heading", { name, exact: true, level: 1 }).waitFor();
    const table = page.getByRole("table").first();
    await table.getByRole("row").nth(1).waitFor();
    if (name === "成员与权限") {
      const filters = page.getByRole("group", { name: "成员筛选与排序" });
      const role = filters.getByRole("combobox", { name: "角色" });
      await role.click();
      const choices = page.getByRole("listbox", { includeHidden: true });
      await choices.waitFor();
      await page.keyboard.press("Escape");
      await choices.waitFor({ state: "hidden" });
      await role.and(page.locator(":focus")).waitFor();
      const sort = button(table, "成员");
      await sort.press("Enter");
      await table.locator("tbody:not([inert])").waitFor();
      await sort.and(page.locator(":focus")).waitFor();
      await page.getByRole("combobox", { name: "排序" }).filter({ hasText: "姓名升序" }).waitFor();
    }
    if (name === "数据与发布") await verifyReleaseTools(page);
    await page.setViewportSize({ width: 320, height: 740 });
    if (name === "数据与发布") await verifyReleaseTools(page);
    if (name === "使用记录") {
      const firstRow = table.locator("tbody tr").first();
      const stamp = await firstRow.locator("td").first().boundingBox();
      const action = await firstRow.getByRole("button").first().boundingBox();
      assert.ok(stamp.y > action.y, "Compact records put the time and actor below the action");
      await page.setViewportSize({ width: 540, height: 480 });
      const scroller = page.locator('[data-slot="list-scroll-body"]');
      await scroller.evaluate((node) => {
        node.scrollTop = 160;
      });
      assert.ok(await scroller.evaluate((node) => node.scrollTop > 0));
      assert.equal(
        (await table.locator("thead").boundingBox()).y,
        (await scroller.boundingBox()).y,
      );
      await page.setViewportSize({ width: 320, height: 740 });
      await page.getByRole("combobox", { name: "成员" }).click();
      await page.getByRole("option", { name: "验收管理员", exact: true }).click();
      await page.waitForFunction(
        () => document.querySelector('[data-slot="list-scroll-body"]')?.scrollTop === 0,
      );
      await button(page, "清除筛选").click();
      await page.getByRole("combobox", { name: "成员" }).and(page.locator(":focus")).waitFor();
    }
    await table.waitFor();
    assert.ok(
      await table.evaluate((element) => {
        const bounds = element.getBoundingClientRect();
        return (
          bounds.left >= 0 &&
          bounds.right <= window.innerWidth &&
          element.scrollWidth <= element.parentElement.clientWidth + 1
        );
      }),
      name,
    );
    await page.setViewportSize(desktop);
  }
}

async function verifyExploreContinuity(page) {
  const viewport = page.viewportSize();
  await page.setViewportSize({ width: 1280, height: 338 });
  await page.goto("/explore");
  const open = button(page, "年初至今离职率总览");
  const stage = page.getByRole("region", { name: "探索结果" });
  await open.waitFor();
  const list = page.locator('[data-slot="list-scroll-body"]');
  const top = await list.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
    return el.scrollTop;
  });
  assert.ok(top > 0);
  await open.click();
  await readyCard(stage).waitFor();
  await button(page, "返回探索").click();
  await open.and(page.locator(":focus")).waitFor();
  assert.equal(await list.evaluate((el) => el.scrollTop), top);

  await page.setViewportSize({ width: 1280, height: 760 });
  const search = page.getByLabel("搜索官方视图");
  await search.fill("离职率");
  await page.getByRole("tab", { name: "已存视图" }).click();
  assert.equal(await page.getByLabel("搜索已存视图").inputValue(), "");
  await page.getByRole("tab", { name: "官方视图" }).click();
  assert.equal(await search.inputValue(), "离职率");
  await search.clear();
  const domain = page
    .getByRole("tabpanel", { name: "官方视图" })
    .getByRole("combobox", { name: "业务域" });
  await domain.click();
  await page.getByRole("option", { name: "人员流动", exact: true }).click();
  await open.press("Enter");
  await readyCard(stage).waitFor();
  await stage.and(page.locator(":focus")).waitFor();

  await page.setViewportSize({ width: 320, height: 640 });
  const table = stage.locator('[data-stage="table"]');
  const firstValue = await table.locator("tbody tr").first().locator("td").nth(1).boundingBox();
  const bounds = await table.boundingBox();
  assert.ok(firstValue.x + firstValue.width <= bounds.x + bounds.width + 1);
  await page.setViewportSize({ width: 1280, height: 760 });

  if (await button(page, "返回探索").count()) await button(page, "返回探索").click();
  await button(page, "选择指标分析").click();
  const catalog = page.getByRole("region", { name: "指标目录" });
  const metric = button(catalog, "在职人数");
  await metric.click();
  await readyCard(stage).getByRole("heading", { name: "在职人数", exact: true }).waitFor();
  await button(page, "最近打开").click();
  const prior = page.getByRole("menuitem", { name: /年初至今离职率总览/ }).first();
  await prior.waitFor();
  const pending = Promise.withResolvers();
  const hold = async (route) => {
    await pending.promise;
    await route.continue();
  };
  await page.route("**/_serverFn/*", hold);
  try {
    await prior.click();
    await stage
      .getByRole("status", { name: "打开进度" })
      .filter({ hasText: /当前显示上一张卡片/ })
      .waitFor();
    await stage.getByRole("heading", { name: "在职人数", exact: true }).waitFor();
  } finally {
    pending.resolve();
  }
  await readyCard(stage).getByRole("heading", { name: "年初至今离职率总览" }).waitFor();
  await page.unroute("**/_serverFn/*", hold);
  await button(page, "返回探索").click();
  await open.and(page.locator(":focus")).waitFor();
  assert.equal(await domain.innerText(), "人员流动");
  await page.keyboard.press("ControlOrMeta+j");
  await page.getByLabel("向 AI 助手提问").and(page.locator(":focus")).waitFor();
  await page.keyboard.press("Escape");
  await open.and(page.locator(":focus")).waitFor();
  await page.setViewportSize(viewport);
}

async function verifyCompactControls(page) {
  const viewport = page.viewportSize();
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/chat");
  const switcher = page.getByTitle("切换对话");
  await switcher.click();
  const sessions = page.getByRole("dialog", { name: "对话列表" });
  const box = await sessions.boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= 320 && box.y + box.height <= 640);
  await page.keyboard.press("Escape");
  await switcher.and(page.locator(":focus")).waitFor();
  await page.goto("/explore");
  if (await button(page, "返回探索").count()) await button(page, "返回探索").click();
  await button(page, "选择指标分析").click();
  const catalog = page.getByRole("region", { name: "指标目录" });
  const search = catalog.getByRole("searchbox");

  const category = catalog.getByRole("combobox", { name: "业务域" });
  await category.click();
  await page.getByRole("option", { name: "人员规模", exact: true }).click();
  await button(catalog, "清除业务域筛选：人员规模").click();
  await category.and(page.locator(":focus")).waitFor();
  await search.fill("不存在的指标");
  await search.press("Escape");
  assert.equal(await search.inputValue(), "");
  await search.press("Escape");
  await catalog.waitFor({ state: "hidden" });
  await button(page, "选择指标分析").and(page.locator(":focus")).waitFor();

  await page.goto("/boards");
  const filter = button(page, "看板筛选与排序");
  const librarySearch = page.getByRole("searchbox", { name: "搜索看板" });
  await filter.waitFor();
  const rect = await filter.boundingBox();
  const searchRect = await librarySearch.boundingBox();
  assert.ok(Math.abs(rect.y + rect.height / 2 - searchRect.y - searchRect.height / 2) < 2);
  await filter.click();
  await page.getByRole("menuitemradio", { name: "分析报告" }).click();
  await page.keyboard.press("Escape");
  await button(page, /看板筛选与排序，分析报告/).waitFor();
  await button(page, /看板筛选与排序，分析报告/).click();
  await page.getByRole("menuitemradio", { name: "全部类型" }).click();
  await page.keyboard.press("Escape");
  await filter.waitFor();
  await button(page, "新建看板或报告").first().click();
  const form = page.getByRole("dialog", { name: "新建看板或报告" });
  const layout = form.getByRole("radiogroup", { name: "类型" });
  const visibility = form.getByRole("radiogroup", { name: "谁能看" });
  await layout.getByRole("radio", { name: "经营看板" }).hover();
  const frame = await layout.boundingBox();
  const audience = await visibility.boundingBox();
  assert.equal(frame.x, audience.x);
  assert.equal(frame.width, audience.width);
  await layout.getByRole("radio", { name: "经营看板" }).press("ArrowRight");
  assert.ok(await layout.getByRole("radio", { name: "分析报告" }).isChecked());
  await visibility.getByRole("radio", { name: "团队共享" }).click();
  await form.getByText(/文字则按原文向所有查看者展示/).waitFor();
  assert.equal(await form.getByText("请填写名称").count(), 0);
  assert.deepEqual(await layout.boundingBox(), frame);
  assert.deepEqual(await visibility.boundingBox(), audience);
  await button(form, "取消").click();
  await form.waitFor({ state: "hidden" });
  await page.setViewportSize(viewport);
}

async function verifyMobileNavigation(page) {
  await page.goto("/units");
  await page.getByRole("tablist", { name: "指标范围" }).waitFor();
  const list = page.getByRole("table", { name: "指标列表" });
  const searchMetric = page.getByLabel("搜索指标字典");
  await searchMetric.fill("没有这个指标-验收");
  await button(page, "清空搜索").click();
  await searchMetric.and(page.locator(":focus")).waitFor();
  assert.equal(await searchMetric.inputValue(), "");
  await searchMetric.fill("在职人数");
  await button(list, "当月离职人数").waitFor({ state: "detached" });
  const opener = button(list, "在职人数");
  await opener.click();
  const reader = page.getByRole("region", { name: "指标详情" });
  await reader.getByRole("heading", { name: "在职人数", exact: true }).waitFor();
  await list.waitFor({ state: "hidden" });
  await button(reader, "返回指标列表").click();
  await opener.and(page.locator(":focus")).waitFor();
  assert.equal(await searchMetric.inputValue(), "在职人数");
  for (const [url, section, name, count, target] of [
    ["/units", "参考资料", "数据源", 2, "/sources"],
    ["/admin", "系统管理模块", "使用记录", 5, "/admin/audit"],
  ]) {
    await page.goto(url);
    await button(page, "菜单").click();
    const drawer = page.getByRole("dialog", { name: "导航" });
    const links = drawer.getByRole("region", { name: section }).getByRole("link");
    await links.last().waitFor();
    await page.waitForFunction(
      (el) => el.getBoundingClientRect().left >= 0,
      await links.first().elementHandle(),
    );
    assert.equal(await links.count(), count);
    assert.ok(
      await links.evaluateAll((items) =>
        items.every((el) => {
          const { left, right } = el.getBoundingClientRect();
          return left >= -1 && right <= innerWidth + 1 && el.scrollWidth <= el.clientWidth;
        }),
      ),
      "All secondary links must fit without horizontal swiping",
    );
    await drawer.getByRole("link", { name, exact: true }).click();
    await page.waitForURL((url) => url.pathname === target);
    await drawer.waitFor({ state: "hidden" });
    await page.getByRole("heading", { name, exact: true, level: 1 }).waitFor();
    if (url === "/units") {
      await button(page, "员工月末快照").click();
      const search = page.getByLabel("搜索字段", { exact: true });
      const fields = page.getByRole("table", { name: "数据源字段" });
      await fields.waitFor();
      const fieldHeights = await fields
        .getByRole("row")
        .evaluateAll((rows) => rows.map((row) => row.offsetHeight));
      assert.equal(new Set(fieldHeights).size, 1);
      await button(page, "显示说明").click();
      await fields.locator("td p").first().waitFor();
      await button(page, "隐藏说明").click();
      assert.equal(await fields.locator("td p").count(), 0);
      await search.fill("年龄");
      await search.press("Escape");
      assert.equal(await search.inputValue(), "");
      assert.ok(await search.evaluate((el) => document.activeElement === el));
      await search.press("Escape");
      await search.waitFor({ state: "hidden" });
    }
  }
}

async function verifyLoginLayout(page) {
  const email = page.getByLabel("邮箱", { exact: true });
  const password = page.getByLabel("密码", { exact: true });
  const submit = button(page, "登录");
  const geometry = () =>
    page.locator("form .pa-form-entry, form button[type=submit]").evaluateAll((nodes) =>
      nodes.map((node) => {
        const { x, y, width, height } = node.getBoundingClientRect();
        return { x, y, width, height };
      }),
    );
  await email.waitFor();
  await page.evaluate(() => document.fonts.ready);
  const before = await geometry();
  assert.equal(before.length, 3);
  await submit.click();
  await email.and(page.locator(":focus")).waitFor();
  await page.getByText("请填写邮箱").waitFor();
  assert.equal(await email.getAttribute("aria-invalid"), "true");
  assert.deepEqual(await geometry(), before);
  await email.fill(adminEmail);
  await submit.click();
  await password.and(page.locator(":focus")).waitFor();
  await page.getByText("请填写密码").waitFor();
  assert.equal(await password.getAttribute("aria-invalid"), "true");
  await button(page, "显示密码").click();
  assert.equal(await password.getAttribute("type"), "text");
  assert.deepEqual(await geometry(), before);
  await button(page, "显示密码").click();
}

async function verifyThemeMenu(page) {
  await page.setViewportSize({ width: 1100, height: 790 });
  const account = page.getByRole("button", { name: /验收管理员.*admin@example/ });
  await account.press("Enter");
  const dark = page.getByRole("menuitemradio", { name: "深色" });
  const menu = page.getByRole("menu").filter({ has: dark });
  await waitForOverlay(menu);
  const group = page.getByRole("group", { name: "外观" });
  const choices = group.getByRole("menuitemradio");
  const bounds = () =>
    choices.evaluateAll((items) =>
      items.map((item) => {
        const { x, y, width, height } = item.getBoundingClientRect();
        return { x, y, width, height };
      }),
    );
  const original = await bounds();
  assert.equal(original.length, 3);
  assert.ok(original.every((box) => box.y === original[0].y && box.width >= 28));
  await menu.locator(":focus").waitFor();
  await page.keyboard.press("End");
  await page.getByRole("menuitem", { name: "退出登录" }).and(page.locator(":focus")).waitFor();
  await page.keyboard.press("ArrowUp");
  await dark.and(page.locator(":focus")).waitFor();
  await page.keyboard.press("Enter");
  await page.locator('html[data-theme="dark"]').waitFor();
  assert.equal(await dark.getAttribute("aria-checked"), "true");
  assert.deepEqual(await bounds(), original);
  await page.keyboard.press("ArrowLeft");
  await group.getByRole("menuitemradio", { name: "浅色" }).and(page.locator(":focus")).waitFor();
  await page.keyboard.press("Enter");
  await page.locator('html[data-theme="light"]').waitFor();
  await group.getByRole("menuitemradio", { name: "跟随系统" }).click();
  await page.locator("html:not([data-theme])").waitFor();
  assert.deepEqual(await bounds(), original);
  await page.keyboard.press("Escape");
  await account.and(page.locator(":focus")).waitFor();
}

async function verifyGlobalCopilot(page, mockLlm, dashboard) {
  await page.goto("/boards");
  await page.getByRole("link", { name: dashboard.title }).first().waitFor();
  const drawer = page.getByRole("complementary", { name: "AI 助手" });
  const composer = drawer.getByLabel("向 AI 助手提问");
  const focused = (locator) => locator.evaluate((el) => el === document.activeElement);
  const toggle = button(page, "打开 AI 助手侧栏");
  await toggle.waitFor();
  assert.match(await toggle.getAttribute("aria-keyshortcuts"), /Control\+J/);
  assert.equal(await drawer.count(), 0);
  await page.keyboard.press("ControlOrMeta+j");
  await composer.waitFor();
  assert.ok(await focused(composer), "Opening the copilot must put the caret in its composer");

  const original = page.viewportSize();
  const draft = "尚未发送的分析问题";
  await composer.fill(draft);
  for (const width of [1100, 768, 390, 900, 1100, original.width]) {
    await page.setViewportSize({ width, height: 790 });
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    assert.ok(await focused(composer), "Resizing must not blur the copilot composer");
    assert.equal(await composer.inputValue(), draft);
  }
  await composer.fill("");
  await page.setViewportSize(original);

  // The drawer stays beside the pages behind it and knows which one is open.
  await page.getByRole("link", { name: dashboard.title }).first().click();
  await page.waitForURL(`/boards/${dashboard.id}`);
  await button(drawer, "引用当前页").click();
  await drawer.locator("[data-context-chip]").filter({ hasText: dashboard.title }).waitFor();
  await composer.click();
  await page.keyboard.type("@");
  const picker = page.getByRole("dialog", { name: "引用指标、视图、看板、业务术语或数据源" });
  await picker.getByLabel("搜索要引用的对象").fill("在职人数");
  await picker
    .getByRole("option", { name: /^在职人数/ })
    .first()
    .click();
  await picker.waitFor({ state: "hidden" });
  await drawer.locator("[data-context-chip]").filter({ hasText: "@指标" }).waitFor();
  await composer.fill(ASK_UNKNOWN);
  await composer.press("Enter");

  // The turn runs on while its user walks through the console.
  await drawer.getByText(heldLead).waitFor();
  assert.match(
    mockLlm.getPrompt(),
    new RegExp(`看板「${dashboard.title}」（board_id=${dashboard.id}）`),
  );
  assert.match(mockLlm.getPrompt(), /指标「在职人数」（metric_id=active_headcount）/);
  await page.getByRole("link", { name: "AI 助手", exact: true }).click();
  await page.waitForURL((url) => url.pathname.startsWith("/chat/"));
  await page.getByRole("link", { name: "探索", exact: true }).click();
  await page.waitForURL("/explore");
  await button(drawer, "停止生成").waitFor();
  await page.getByRole("link", { name: "指标字典", exact: true }).click();
  await page.waitForURL((url) => url.pathname === "/units");
  await button(drawer, "停止生成").waitFor();
  await drawer.getByText(heldLead).waitFor();
  await button(page, "收起 AI 助手侧栏").click();
  await button(page, "打开 AI 助手侧栏（正在分析）").waitFor();
  await page.getByRole("link", { name: "探索", exact: true }).click();
  await page.waitForURL("/explore");
  assert.equal(await drawer.count(), 0);
  await page.getByRole("link", { name: "指标字典", exact: true }).click();
  await page.waitForURL("/units");
  await page.getByRole("link", { name: "看板", exact: true }).click();
  await page.waitForURL("/boards");
  mockLlm.release();
  await button(page, "打开 AI 助手侧栏（分析结束）").click();
  await drawer.getByText(heldLead + heldRest).waitFor();
  await button(drawer, "停止生成").waitFor({ state: "detached" });

  // Switching pages must not relabel the attachments of an earlier question.
  await button(drawer, "随问题发送 · 2").click();
  const references = page.getByRole("dialog", { name: "随问题发送的引用" });
  await references.getByText(`看板「${dashboard.title}」`, { exact: true }).waitFor();
  await references.getByText("指标「在职人数」", { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await references.waitFor({ state: "hidden" });

  await page.getByRole("link", { name: "指标字典", exact: true }).click();
  await page.waitForURL("/units");
  // The reader stays available while the assistant takes the explicit mention.
  await button(page.getByRole("table", { name: "指标列表" }), "在职人数").click();
  const reader = page.getByRole("region", { name: "指标详情" });
  await reader.getByRole("heading", { name: "在职人数", exact: true }).waitFor();
  // The heading is also in the loading state. The versioned reference needs the actual inspection.
  await button(drawer, "引用当前页").waitFor();
  await button(page, "收起 AI 助手侧栏").click();
  await page.keyboard.press("ControlOrMeta+j");
  await composer.waitFor();
  await drawer.locator("[data-context-chip]").filter({ hasText: "在职人数" }).waitFor();
  assert.doesNotMatch(await drawer.locator("[data-context-chip]").first().innerText(), /v1\b/);
  await assertNoNativeControls(drawer, "Assistant sidebar");
  const edge = page.getByRole("separator", { name: "调整 AI 助手宽度" });
  await waitForOverlay(drawer);
  const bounds = await edge.boundingBox();
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + 40);
  await page.mouse.down();
  await page.mouse.move(bounds.x - 80, bounds.y + 40);
  await page.mouse.up();
  assert.ok((await drawer.boundingBox()).width > 480);
  await edge.press("Home");
  assert.equal((await drawer.boundingBox()).width, 360);
  await edge.dblclick();
  await composer.fill(draft);
  await composer.evaluate((el) => el.setSelectionRange(3, 3));
  const originalInput = await composer.elementHandle();
  const origin = page.url();
  await button(drawer, "展开全屏").click();
  assert.equal(page.url(), origin);
  const chat = page.getByRole("region", { name: "AI 对话" });
  await chat.getByText(heldLead + heldRest).waitFor();
  assert.equal(await page.getByLabel("向 AI 助手提问").count(), 1);
  assert.equal(
    await originalInput.evaluate((el) => el.isConnected && el.selectionStart === 3),
    true,
  );
  await chat.locator("[data-context-chip]").filter({ hasText: "在职人数" }).waitFor();
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press("ControlOrMeta+j");
  assert.ok(await focused(chat.getByLabel("向 AI 助手提问")));
  assert.equal(await drawer.count(), 0);
  await button(chat, "切回右侧边栏").click();
  await page.waitForURL(origin);
  await drawer.waitFor();
  assert.equal(await composer.inputValue(), draft);
  assert.equal(
    await originalInput.evaluate((el) => el.isConnected && el.selectionStart === 3),
    true,
  );
  await drawer.locator("[data-context-chip]").filter({ hasText: "在职人数" }).waitFor();
  await page.goto("/chat");
  await chat.waitFor();
  await page.getByRole("link", { name: "看板", exact: true }).click();
  await page.waitForURL("/boards");
  assert.equal(await drawer.count(), 0);
  await page.getByRole("link", { name: dashboard.title }).first().click();
  await page.waitForURL(`/boards/${dashboard.id}`);
  const boardUrl = page.url();
  await page
    .getByRole("button", { name: /卡片操作：/ })
    .first()
    .click();
  await page.getByRole("menuitem", { name: "引用到对话" }).click();
  await drawer.locator("[data-context-chip]").filter({ hasText: "@卡片" }).waitFor();
  assert.equal(page.url(), boardUrl);
  assert.ok(await focused(composer));
}

/** What the agent ran into and what its user confirmed are told apart from what people did by hand. */
async function verifyFrictionAndProvenance(page) {
  await page.goto("/admin?tab=audit");
  const calls = page.getByRole("row");
  await calls.filter({ hasText: "经提案确认" }).first().waitFor();
  await calls.filter({ hasText: "提问时自动查询" }).first().waitFor();

  await page.getByRole("radio", { name: "没找到的内容" }).click();
  const unknown = page.getByRole("region", { name: "目录里没有" }).getByRole("row");
  await unknown.filter({ hasText: unknownMetric }).filter({ hasText: "AI 助手" }).waitFor();
  const unmatched = page.getByRole("region", { name: "没搜到" }).getByRole("row");
  await unmatched.filter({ hasText: "查找成员" }).filter({ hasText: "AI 助手" }).waitFor();
  assert.ok(
    !(await page.locator("main").innerText()).includes(unmatchedSearch),
    "The audit log must never hold what was searched for",
  );
}

/** A reason the kernel gives reaches the reader through the built server, not as a fault of it. */
async function verifyReadableFailure(page, errors) {
  const before = errors.length;
  await Promise.all([
    page.waitForEvent("console", (message) => message.type() === "error"),
    page.goto("/explore?unit=no_such_metric"),
  ]);
  await page.getByRole("alert").getByText("找不到这张卡片").waitFor();
  const reported = errors.splice(before);
  assert.ok(reported.length > 0 && reported.every((entry) => /\b422\b/.test(entry)), `${reported}`);
}

async function verifyDeterministicCapsulesAndTrend(page, mockLlm) {
  const callsBefore = mockLlm.getRequestCount();
  const stage = page.getByRole("region", { name: "探索结果" });

  await page.goto("/explore?unit=headcount_share");
  await readyCard(stage)
    .locator("p[data-degenerate]")
    .filter({ hasText: "选择分组可查看各组占比" })
    .waitFor();
  await button(await openControl(page, stage, /^分组/, "选择分组维度"), "职级").click();
  await controlPill(stage, /^分组\s*职级$/).waitFor();
  assert.equal(await readyCard(stage).locator("p[data-degenerate]").count(), 0);

  // 1. Parameter capsule edit on new_hire_90d_attrition: 2025 -> 2026 triggers right-censoring pill.
  await page.goto("/explore?unit=new_hire_90d_attrition");
  const cohortCard = readyCard(stage);
  await cohortCard.getByRole("heading", { name: /新员工入职 90 天流失率/ }).waitFor();
  const hireYearCapsule = cohortCard.getByRole("button", { name: /入职年份/ });
  await hireYearCapsule.waitFor();
  await hireYearCapsule.click();
  await cohortCard.getByLabel("入职年份").fill("2026");
  await button(cohortCard, "应用").click();
  await readyCard(stage)
    .getByRole("button", { name: /入职年份\s+2026/ })
    .waitFor();
  await readyCard(stage).locator('[data-governance="censored"]').waitFor();

  // 2. Trend expansion toggle on single-point active_headcount renders ECharts SVG line chart with multiple clocks.
  await page.goto("/explore?unit=active_headcount");
  const hcCard = readyCard(stage);
  await hcCard.getByRole("heading", { name: "在职人数", exact: true }).waitFor();
  await button(await openControl(page, stage, /^观察时点/, "选择观察时点"), "近 6 月").click();
  await controlPill(stage, /^观察时点.* – /).waitFor();
  const chartStage = readyCard(stage).locator('[data-stage="chart"]');
  const chartSvg = chartStage.locator('[data-slot="chart-canvas"] svg').first();
  await chartSvg.waitFor();
  const box = await chartSvg.boundingBox();
  assert.ok(
    box && box.width > 100 && box.height > 100,
    "Trend ECharts SVG must have non-zero size",
  );
  assert.ok(
    (await chartSvg.locator("path").count()) > 0,
    "Trend ECharts SVG must render series paths",
  );

  const reading = chartStage.getByRole("slider", { name: "读数时点" });
  await reading.press("End");
  assert.equal(await reading.getAttribute("aria-valuenow"), "6");
  await chartSvg.hover();
  await page.waitForFunction(
    () =>
      Number(document.querySelector('[aria-label="读数时点"]')?.getAttribute("aria-valuenow")) < 6,
  );
  await chartStage
    .getByRole("button", { name: /^查看构成记录/ })
    .first()
    .waitFor();
  await reading.press("ArrowLeft");
  assert.ok(await reading.evaluate((node) => node === document.activeElement));

  // Full screen is the same card laid over the page: what was chosen in it stays chosen.
  await selectDisplay(page, hcCard, "表格");
  await hcCard.locator('[data-stage="table"]').waitFor();
  await hcCard.evaluate((el) => {
    el.dataset.e2eNode = "same";
  });
  await button(page.locator('[data-slot="workspace-zoom"]'), "全屏").click();
  const preview = page.getByRole("dialog", { name: /全屏预览/ });
  await preview.waitFor();
  assert.equal(await preview.getAttribute("data-e2e-node"), "same");
  const viewport = page.viewportSize();
  const box0 = await preview.boundingBox();
  assert.ok(box0.height >= viewport.height - 1 && box0.width >= viewport.width - 1);
  assert.ok(
    await preview.evaluate(
      (el) =>
        el.contains(document.elementFromPoint(6, 6)) &&
        el.contains(document.elementFromPoint(innerWidth - 6, innerHeight - 6)),
    ),
    "The full-screen card must cover the console chrome, not sit under or inside it",
  );
  await preview.locator('[data-stage="table"]').waitFor();
  assert.equal(
    await preview.getByRole("radio", { name: "表格", exact: true }).getAttribute("aria-checked"),
    "true",
  );
  // A popup opened in full screen takes the first Escape; the second leaves full screen.
  await preview
    .getByRole("region", { name: "查询控件" })
    .getByRole("button", { name: /^观察时点/ })
    .click();
  const clockMenu = page.getByRole("dialog", { name: "选择观察时点", exact: true });
  await clockMenu.waitFor();
  await page.keyboard.press("Escape");
  await clockMenu.waitFor({ state: "hidden" });
  await preview.waitFor();
  await selectDisplay(page, preview, "图表");
  await page.keyboard.press("Escape");
  await preview.waitFor({ state: "hidden" });
  assert.equal(await hcCard.getAttribute("data-e2e-node"), "same");
  await hcCard.locator('[data-stage="chart"]').waitFor();
  await button(page.locator('[data-slot="workspace-zoom"]'), "全屏").click();
  await button(preview, "退出全屏").click();
  await preview.waitFor({ state: "hidden" });
  await assertNoNativeControls(stage, "Explore card");
  assert.equal(
    mockLlm.getRequestCount(),
    callsBefore,
    "Capsule parameter edits and trend toggles must execute deterministically with zero LLM calls",
  );
}

async function verifyExploreQueryControls(page, mockLlm) {
  const callsBefore = mockLlm.getRequestCount();
  const stage = page.getByRole("region", { name: "探索结果" });

  await page.goto("/explore");
  await button(page, "年初至今离职率总览").click();
  await page.waitForURL(
    (url) =>
      url.pathname === "/explore" && url.searchParams.get("view") === "ytd_turnover_overview",
  );
  const viewCard = readyCard(stage);
  await viewCard.getByRole("heading", { name: "年初至今离职率总览", exact: true }).waitFor();
  await viewCard.locator('[data-stage="table"]').waitFor();
  assert.equal(await viewCard.locator("thead th").count(), 8);
  // The tool strip sits above the full title. Notes belong in the run details.
  const header = await viewCard.locator("header").evaluate((node) => {
    const title = node.querySelector("h2");
    const action = node.querySelector('[role="toolbar"]').getBoundingClientRect();
    return {
      whole: title.scrollWidth <= title.clientWidth,
      above: action.bottom <= title.getBoundingClientRect().top,
      description: node.textContent.includes("三种离职率共用"),
    };
  });
  assert.deepEqual(header, { whole: true, above: true, description: false });
  await trustedCard(stage, "certified").waitFor();

  // 2. Chinese dimension picker (zero snake_case typing!): switch to 职级 -> stays certified.
  const pick = (name, popup) => openControl(page, stage, name, popup);
  const add = (name, popup) => addControl(page, stage, name, popup);
  await button(await pick(/^分组/, "选择分组维度"), "职级").click();
  await controlPill(stage, /^分组\s*职级$/).waitFor();
  await trustedCard(stage, "certified").waitFor();

  // 3. 2D cross-tab matrix: add 事业部（一级组织） alongside 职级 -> renders 透视表 matrix stage.
  const crossing = await pick(/^分组/, "选择分组维度");
  await button(crossing, "交叉分组").click();
  await button(crossing, "事业部（一级组织）").click();
  await button(crossing, "应用").click();
  await controlPill(stage, /^分组\s*职级 × 事业部（一级组织）$/).waitFor();
  await readyCard(stage).locator('[data-stage="table"]').waitFor();
  await selectDisplay(page, readyCard(stage), "透视表");
  await readyCard(stage).locator('[data-stage="matrix"]').waitFor();

  const heat = readyCard(stage).locator('[data-stage="matrix"] td[style*="--heat"]').first();
  await heat.waitFor();
  assert.notEqual(
    await heat.evaluate((cell) => getComputedStyle(cell).backgroundColor),
    "rgba(0, 0, 0, 0)",
  );
  // 4. Switch back to single org dimension, apply governed dimension filter (工作地点：上海), then org drill-down.
  await button(await pick(/^分组/, "选择分组维度"), "事业部（一级组织）").click();
  await controlPill(stage, /^分组\s*事业部（一级组织）$/).waitFor();
  await stage.locator('[data-stage="matrix"]').waitFor({ state: "detached" });

  const addFilter = async (column) => {
    const editor = await add("筛选", "添加筛选");
    assert.equal(await button(editor, "返回调整查询").count(), 0);
    await button(editor, column).click();
    return editor;
  };
  const location = await addFilter("工作地点");
  await button(location, "上海").click();
  await button(location, "应用筛选").click();
  await readyCard(stage).locator('[data-filter-chip="work_location"]').waitFor();

  await button(page, "最近打开").click();
  const history = page.getByRole("menu", { name: "最近打开" });
  await history.waitFor();
  assert.equal(await history.locator('[aria-current="true"]').count(), 0);
  assert.ok((await history.getByRole("menuitem").count()) > 0);
  await page.keyboard.press("Escape");
  await history.waitFor({ state: "hidden" });

  // Click org name in table to drill down to 部门, then return cleanly.
  await selectDisplay(page, readyCard(stage), "表格");
  await readyCard(stage)
    .locator("tbody button")
    .filter({ hasText: "客户解决方案事业部" })
    .first()
    .click();
  await controlPill(stage, /返回事业部/).waitFor();
  await controlPill(stage, /^分组\s*部门$/).waitFor();
  const drilled = readyCard(stage).locator('[data-filter-chip="organization_name"]');
  await drilled.filter({ hasText: "客户解决方案事业部" }).waitFor();
  await controlPill(stage, /返回事业部/).click();
  await controlPill(stage, /^分组\s*事业部（一级组织）$/).waitFor();
  await drilled.waitFor({ state: "detached" });
  await readyCard(stage).locator('[data-filter-chip="work_location"]').waitFor();

  // 5. The unified organization tree narrows the active card with foolproof parent-child linkage,
  //    then resets cleanly back to full grant.
  const orgs = await add("组织范围", "选择组织范围");
  assert.equal(await orgs.locator("details").count(), 0);
  await orgs.getByRole("button", { name: "展开 产品与技术事业部" }).click();
  const techBtn = orgs.getByRole("button", { name: /^产品与技术事业部/ });
  await techBtn.getByText("事业部", { exact: true }).waitFor();
  await techBtn.click();
  await orgs.getByText("历史数据按当时归属计算").waitFor();
  const engBtn = orgs.getByRole("button", { name: /^工程研发/ });
  assert.equal(await engBtn.getAttribute("aria-pressed"), "true");
  assert.equal(await engBtn.isDisabled(), true);
  await button(orgs, "应用范围").click();
  await controlPill(stage, "产品与技术事业部").waitFor();
  await button(await pick("产品与技术事业部", "选择组织范围"), "清除组织范围").click();
  await withoutControl(page, stage, /^组织范围/);

  // General multi-hierarchy drill: drill down 职族 -> 职位名称, then return to 职族.
  await button(await pick(/^分组/, "选择分组维度"), "职族").click();
  await controlPill(stage, /^分组\s*职族$/).waitFor();
  await selectDisplay(page, readyCard(stage), "表格");
  const jobDrillBtn = readyCard(stage)
    .locator('[data-stage="table"] tbody td:first-child button')
    .filter({ hasText: /^软件工程$/ });
  await jobDrillBtn.waitFor();
  assert.equal(await jobDrillBtn.count(), 1, "职族「软件工程」下钻入口应唯一");
  await jobDrillBtn.click();
  await controlPill(stage, /返回职族/).waitFor();
  await controlPill(stage, /^分组\s*职位名称$/).waitFor();
  await controlPill(stage, /返回职族/).click();
  await controlPill(stage, /^分组\s*职族$/).waitFor();
  await button(await pick(/^分组/, "选择分组维度"), "事业部（一级组织）").click();
  await controlPill(stage, /^分组\s*事业部（一级组织）$/).waitFor();

  await button(await add("对比", "选择对比方式"), "两年前同期").click();
  await controlPill(stage, /^对比\s*2 年前同期$/).waitFor();
  const fixed = await pick(/^对比/, "选择对比方式");
  await button(fixed, "指定对照时间…").click();
  assert.equal(await fixed.getByLabel("偏移期数").inputValue(), "2");
  await button(fixed, "固定时点").click();
  await fixed.getByLabel("对照时点").fill("2024-11");
  await button(fixed, "应用对照时间").click();
  await controlPill(stage, /^对比.*2024年11月/).waitFor();
  const revisit = await pick(/^对比/, "选择对比方式");
  await button(revisit, "指定对照时间…").click();
  assert.equal(await revisit.getByLabel("对照时点").inputValue(), "2024-11");
  await revisit.getByLabel("对照时点").fill("2023-01");
  await button(revisit, "返回对比方式").click();
  await button(revisit, "指定对照时间…").click();
  assert.equal(await revisit.getByLabel("对照时点").inputValue(), "2024-11");
  await button(revisit, "返回对比方式").click();
  await button(revisit, "同比").click();
  await controlPill(stage, /^对比\s*同比$/).waitFor();
  await selectDisplay(page, readyCard(stage), "图表");
  await readyCard(stage)
    .locator('[data-stage="chart"] svg text')
    .filter({ hasText: /^客户解决/ })
    .click();
  await drilled.filter({ hasText: "客户解决方案事业部" }).waitFor();
  await controlPill(stage, /返回事业部/).click();
  await controlPill(stage, /^分组\s*事业部（一级组织）$/).waitFor();
  await button(await pick(/^对比/, "选择对比方式"), "无对比").click();
  await withoutControl(page, stage, /^对比/);

  // 6. Visual clock picker popover works cleanly (no raw string typing).
  await button(await pick(/^观察时点/, "选择观察时点"), "近 3 月").click();
  await controlPill(stage, /^观察时点.* – /).waitFor();

  assert.equal(await page.getByRole("main").count(), 1);
  await button(await add("对比", "选择对比方式"), "同比").click();
  await controlPill(stage, /^对比\s*同比$/).waitFor();
  await readyCard(stage).locator('[data-comparison="yoy"]').waitFor({ state: "attached" });
  // Over several clocks a row limit would cut through the groups, so only an order is offered.
  const sorting = await add("排名", "排名");
  assert.equal(await sorting.getByLabel("前 N 项（留空看全部）").count(), 0);
  await sorting
    .getByRole("group", { name: "排名依据" })
    .getByRole("button", { name: /在职人数/ })
    .first()
    .click();
  await button(sorting, "应用排名").click();
  await controlPill(stage, /^排名.*在职人数降序$/).waitFor();
  // Sorting was another edit of the same view: the year-over-year comparison is still on the card.
  await controlPill(stage, /^对比\s*同比$/).waitFor();
  await readyCard(stage).locator('[data-comparison="yoy"]').waitFor({ state: "attached" });
  await page.waitForURL((url) => url.searchParams.has("run"));
  await page.goBack();
  await withoutControl(page, stage, /^排名/);
  await page.goForward();
  await controlPill(stage, /^排名.*在职人数降序$/).waitFor();
  await button(await pick(/^对比/, "选择对比方式"), "无对比").click();
  await withoutControl(page, stage, /^对比/);
  await readyCard(stage).locator("[data-comparison]").waitFor({ state: "detached" });

  // 7. Several metrics are ticked in the catalog, which opens over the card and then steps aside.
  if (await button(page, "返回探索").count()) await button(page, "返回探索").click();
  await button(page, "选择指标分析").click();
  const catalog = page.getByRole("region", { name: "指标目录" });

  await catalog.getByRole("heading", { name: "我的指标" }).waitFor();
  await catalog.getByRole("checkbox", { name: "勾选组合指标 在职人数", exact: true }).click();
  await catalog.getByRole("checkbox", { name: "勾选组合指标 在职 FTE", exact: true }).click();
  await button(catalog, "组合查看（2 项）").click();
  await catalog.waitFor({ state: "detached" });
  const composedCard = readyCard(stage);
  await composedCard.getByRole("heading", { name: /在职人数、在职 FTE/ }).waitFor();
  await trustedCard(stage, "certified").waitFor();
  const metrics = await pick(/^指标\s*2 项$/, "增减指标");
  await button(metrics, "移除 在职 FTE").click();
  await button(metrics, "更新指标").click();
  await composedCard.getByRole("heading", { name: "在职人数", exact: true }).waitFor();
  const atLeast = await addFilter("年龄");
  await button(atLeast.getByRole("group", { name: "筛选方式" }), "大于等于").click();
  await atLeast.getByLabel("年龄边界").fill("30");
  await button(atLeast, "应用筛选").click();
  await stage.locator('[data-filter-chip="age"]').waitFor();
  const excluded = await addFilter("年龄");
  await button(excluded.getByRole("group", { name: "筛选方式" }), "排除").click();
  await excluded.getByLabel("年龄取值").fill("33,34");
  await button(excluded, "应用筛选").click();
  await stage.locator('[data-filter-chip="age"]').nth(1).waitFor();
  await controlPill(stage, "移除筛选 年龄").last().click();
  await stage.locator('[data-filter-chip="age"]').nth(1).waitFor({ state: "detached" });
  assert.match(await stage.locator('[data-filter-chip="age"]').innerText(), /30/);
  const analysisUrl = page.url();
  await page.keyboard.press("ControlOrMeta+j");
  const sidebar = page.getByRole("complementary", { name: "AI 助手" });
  await sidebar.locator("[data-context-chip]").filter({ hasText: "在职人数" }).waitFor();
  await sidebar.getByRole("button", { name: /移除引用/ }).click();
  await button(sidebar, "引用当前页").waitFor();
  await stage.locator('[data-filter-chip="age"]').first().waitFor();
  assert.equal(page.url(), analysisUrl);

  // A date column takes a range filter as a typed, validated date, never as a number.
  await page.goto("/explore?unit=monthly_leavers");
  await readyCard(stage).waitFor();
  const since = await addFilter("离职月份");
  await button(since.getByRole("group", { name: "筛选方式" }), "不早于").click();
  const dateBound = since.getByLabel("离职月份边界");
  assert.equal(await button(since, "应用筛选").isDisabled(), true);
  await dateBound.fill("30");
  assert.equal(await dateBound.getAttribute("aria-invalid"), "true");
  assert.equal(await button(since, "应用筛选").isDisabled(), true);
  await dateBound.fill("2026-09-01");
  await button(since, "应用筛选").click();
  await stage.locator('[data-filter-chip="period_month"]').waitFor();
  assert.match(await stage.locator('[data-filter-chip="period_month"]').innerText(), /2026-09-01/);
  await readyCard(stage).waitFor();
  await assertNoNativeControls(stage, "Explore card");

  assert.equal(
    mockLlm.getRequestCount(),
    callsBefore,
    "探索重算、对比、浏览器前进与后退与指标组合不应调用模型",
  );
}

async function verifyBoardRoundTrip(page, dashboard) {
  await page.goto("/boards");
  const scope = page.getByRole("radiogroup", { name: "看板范围" });
  const shared = scope.getByRole("radio", { name: "团队共享" });
  await shared.click();
  await page.waitForURL(/scope=shared/);
  await scope.getByRole("radio", { name: "团队共享", checked: true }).waitFor();
  const search = page.getByPlaceholder("搜索看板或报告");
  await search.fill("经营");
  const listed = page
    .getByRole("list", { name: "看板列表" })
    .getByRole("link", { name: dashboard.title });
  await listed.click();
  const filters = page.getByRole("group", { name: "筛选" });
  await button(filters, "环比").click();
  await page.waitForURL(/compare=mom/);
  const tile = page.getByRole("region", { name: "各组织在职人数" });
  await readyCard(tile).waitFor();
  await button(tile, "卡片操作：各组织在职人数").click();
  await page.getByRole("menuitem", { name: "在探索中打开" }).click();
  const stage = page.getByRole("region", { name: "探索结果" });
  await readyCard(stage).waitFor();
  await button(page, "返回看板").waitFor();
  const origin = page.url();
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByRole("combobox", { name: "全局搜索" }).fill("新建看板");
  await page.getByRole("option", { name: /新建看板或报告/ }).click();
  const form = page.getByRole("dialog", { name: "新建看板或报告" });
  await waitForOverlay(form);
  await page.keyboard.press("Escape");
  await form.waitFor({ state: "hidden" });
  assert.equal(page.url(), origin);
  await button(page, "打开 AI 助手侧栏").click();
  const pane = page.locator("[data-page-measure]");
  const width = (await pane.boundingBox()).width;
  const historyLength = await page.evaluate(() => history.length);
  await button(page, "展开全屏").click();
  await button(page, "切回右侧边栏").waitFor();
  assert.equal(page.url(), origin);
  assert.equal((await pane.boundingBox()).width, width);
  assert.ok(await pane.evaluate((el) => el.inert));
  await button(page, "切回右侧边栏").click();
  await button(page, "收起 AI 助手侧栏").click();
  assert.equal(await page.evaluate(() => history.length), historyLength);
  await button(page, "返回看板").waitFor();
  await button(page, "保存").click();
  await page.getByRole("menuitem", { name: "存为视图" }).waitFor();

  await page.keyboard.press("Escape");
  await button(page, "返回看板").click();
  await page.waitForURL(/compare=mom/);
  await readyCard(tile).waitFor();
  assert.equal(await button(filters, "环比").getAttribute("aria-pressed"), "true");
  await page
    .getByRole("navigation", { name: "面包屑" })
    .getByRole("link", { name: "看板" })
    .click();
  await listed.waitFor();
  assert.equal(await search.inputValue(), "经营");
  await page.waitForURL(/scope=shared/);
  assert.equal(await shared.getAttribute("aria-checked"), "true");
}

async function verifyPalette(page, dashboardTitle, dashboardId) {
  await page.goto("/chat");
  await page.getByRole("region", { name: "AI 对话" }).waitFor();
  await page.keyboard.press("ControlOrMeta+k");
  const search = page.getByRole("combobox", { name: "全局搜索" });
  await search.fill("在职人数");
  await page
    .getByRole("option", { name: /在职人数/ })
    .first()
    .waitFor();
  await page.keyboard.press("Escape");
  await page.keyboard.press("ControlOrMeta+k");
  await page
    .getByRole("dialog", { name: "全局搜索" })
    .and(page.locator("[data-open]:not([data-ending-style])"))
    .waitFor();
  await search.and(page.locator(":focus")).waitFor();
  assert.equal(await search.inputValue(), "", "快速重开全局搜索应从空白开始");
  await search.fill(dashboardTitle.slice(0, 6));
  await page
    .getByRole("option", { name: new RegExp(dashboardTitle.slice(0, 6)) })
    .first()
    .click();
  await page.waitForURL(`/boards/${dashboardId}`);
  for (const name of ["各组织在职人数", "年初至今累计离职率", "Q12 敬业度好评率"]) {
    await readyCard(page.getByRole("region", { name })).waitFor();
  }
  const flow = readyCard(page.getByRole("region", { name: "近 12 个月人员流动" }));
  await flow.locator('[data-slot="chart-canvas"] svg').first().waitFor();
  const tile = page.getByRole("region", { name: "近 12 个月人员流动" });
  const measure = button(tile.locator("header"), "切换指标，当前为当月净增人数");
  await measure.waitFor();
  assert.equal(await flow.locator('[data-slot="stage-row"]').count(), 0);
  const reading = flow.getByRole("slider", { name: "读数时点" });
  await reading.press("Home");
  const next = button(flow, "下一期");
  await next.press("Enter");
  assert.equal(await reading.getAttribute("aria-valuenow"), "2");
  const previous = button(flow, "上一期");
  await previous.press("Enter");
  await previous.and(page.locator(":focus")).waitFor();
  assert.equal(await previous.getAttribute("aria-disabled"), "true");
  assert.equal(await reading.getAttribute("aria-valuenow"), "1");
  const details = button(tile, "运行依据");
  const note = page.getByText(/在职人数按月末所在组织统计/);
  assert.equal(await note.count(), 0);
  await tile.hover();
  const before = await flow.boundingBox();
  await details.click();
  await note.waitFor();
  assert.deepEqual(await flow.boundingBox(), before, "Reading a view note must not move the tile");
  await page.keyboard.press("Escape");
  await note.waitFor({ state: "hidden" });
  await details.and(page.locator(":focus")).waitFor();
  await selectDisplay(page, tile, "表格");
  await flow.locator('[data-stage="table"]').waitFor();
  await columnButton(flow, "当月入职人数").click();
  const definition = page.getByRole("dialog", { name: "「当月入职人数」的口径", exact: true });
  await definition.waitFor();
  assert.equal(await definition.getByText(/^v\\d+$/).count(), 0);
  await page.keyboard.press("Escape");
  await definition.waitFor({ state: "hidden" });
  await tile.hover();
  await selectDisplay(page, tile, "图表");
  const tileSvg = flow.locator('[data-slot="chart-canvas"] svg').first();
  await tileSvg.waitFor();
  assert.ok(
    (await tileSvg.boundingBox()).height >= 220,
    "auto-height board grid must reserve intrinsic SVG height",
  );
}

async function verifyConsent(page, base) {
  await page.goto("/consent?client_id=unverified");
  await page
    .getByText(/授权请求无效|无法验证/)
    .first()
    .waitFor();
  assert.ok(!(await page.locator("body").innerText()).includes("unverified"));

  await verifyClientConsent(page, base);
}

async function verifyClientConsent(page, base, signIn) {
  const redirect = `${base}/callback`;
  const clientName = signIn ? "AcceptanceClientWithALongUnbrokenName" : "Acceptance client";
  const registration = await fetch(`${base}/api/auth/oauth2/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: base },
    body: JSON.stringify({
      client_name: clientName,
      scope: "mcp",
      redirect_uris: [redirect],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code"],
      response_types: ["code"],
    }),
  });
  assert.equal(registration.status, 201);
  const client = await registration.json();
  const query = new URLSearchParams({
    client_id: client.client_id,
    redirect_uri: redirect,
    response_type: "code",
    scope: "mcp",
    resource: `${base}/mcp`,
    state: "consent",
    code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(randomBytes(32)).digest("base64url"),
  });
  const res = await page.request.get(`/api/auth/oauth2/authorize?${query}`, { maxRedirects: 0 });
  const location = res.headers().location ?? (await res.json()).url;
  assert.equal(new URL(location, base).pathname, signIn ? "/login" : "/consent");
  await page.goto(location);
  if (signIn) {
    await page.getByText(`登录后继续授权给「${clientName}」`).waitFor();
    await signIn();
    await page.waitForURL(/\/consent\?/);
  }
  const heading = page.getByRole("heading", { name: new RegExp(clientName) });
  await heading.waitFor();
  assert.ok(
    await heading.evaluate((node) => node.scrollWidth <= node.clientWidth),
    "应用名称超出授权页",
  );
  await page.getByText("请求详情", { exact: true }).click();
  await page.getByText(client.client_id).first().waitFor();
  await page.getByText(redirect).first().waitFor();
  assert.ok(await button(page, "允许访问").isEnabled());
}

async function createBlankReport(page, title) {
  await page.goto("/boards");
  await button(page, "新建看板或报告").first().click();
  const create = page.getByRole("dialog", { name: "新建看板或报告" });
  await create.getByRole("textbox").first().fill(title);
  await create.getByRole("radio", { name: /分析报告/ }).click();
  await button(create, "创建").click();
  await page.waitForURL(/\/boards\/[^/?]+$/);
  const field = page.getByLabel("内容（支持 Markdown）");
  await field.and(page.locator(":focus")).waitFor();
  return field;
}

async function openReportAssistant(page, title) {
  const dock = page.getByRole("complementary", { name: "AI 助手" });
  await page.keyboard.press("ControlOrMeta+j");
  await dock.locator("[data-context-chip]").filter({ hasText: title }).waitFor();
  return dock;
}

async function verifyAgentReportEdit(page) {
  const title = "人员月报 · 协作改写";
  const field = await createBlankReport(page, title);
  const dock = await openReportAssistant(page, title);
  const composer = dock.getByLabel("向 AI 助手提问");
  await composer.fill(ASK_REPORT_EDIT);

  // Hold the editor's actual save. Sending the question must wait for it, even inside the debounce window.
  const release = Promise.withResolvers();
  const saving = Promise.withResolvers();
  const hold = async (route) => {
    if (route.request().postData()?.includes(reportOriginal)) {
      saving.resolve();
      await release.promise;
    }
    await route.continue();
  };
  await page.route("**/_serverFn/*", hold);
  try {
    await field.click();
    await page.keyboard.insertText(reportOriginal);
    await page.keyboard.press("Enter");
    await page.keyboard.insertText(reportOriginal);
    await button(dock, "发送").click();
    await Promise.race([
      saving.promise,
      delay(5000).then(() => {
        throw new Error("未观察到报告保存");
      }),
    ]);
    await dock.getByRole("button", { name: /^正在发送/ }).waitFor();
  } finally {
    release.resolve();
    await page.unrouteAll({ behavior: "wait" });
  }
  const proposal = dock.locator("[data-proposal]");
  await button(proposal, "应用修改").waitFor();
  assert.equal(await proposal.getAttribute("data-change"), "board.write");
  assert.equal(await proposal.getAttribute("data-proposal"), "pending");
  const paragraphs = field.locator(":scope > p");
  assert.deepEqual(await paragraphs.allTextContents(), [reportOriginal, reportOriginal]);
  const draft = "接下来看看人员结构";
  await composer.fill(draft);
  // The author's unsaved style preview must coexist with an incoming prose revision.
  const revision = Promise.withResolvers();
  const pause = async (route) => {
    await revision.promise;
    await route.continue();
  };
  const styles = page.getByRole("dialog", { name: "图表风格" });
  await page.route("**/_serverFn/*", pause);
  try {
    await button(proposal, "应用修改").click();
    await button(page, "图表风格").click();
    await styles.getByRole("radio", { name: "刊物" }).click();
    assert.deepEqual(await paragraphs.allTextContents(), [reportOriginal, reportOriginal]);
  } finally {
    revision.resolve();
    await page.unrouteAll({ behavior: "wait" });
  }
  await proposal.getByText("已完成", { exact: true }).waitFor();
  await field.getByText(reportRevision, { exact: true }).waitFor();
  assert.equal(
    await styles.getByRole("radio", { name: "刊物" }).getAttribute("aria-checked"),
    "true",
  );
  await button(styles, "应用").click();
  await page.getByText("已保存", { exact: true }).waitFor();
  assert.deepEqual(await paragraphs.allTextContents(), [reportOriginal, reportRevision]);
  assert.equal(await composer.inputValue(), draft);

  // Split the newly revised paragraph while the editor and the next question are still live.
  await paragraphs.last().click({ position: { x: 1, y: 10 } });
  for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowRight");
  await page.keyboard.press("/");
  await page.getByRole("menuitem", { name: "数据视图" }).click();
  await insertOriginalView(page, field);
  assert.deepEqual(await paragraphs.allTextContents(), [
    reportOriginal,
    reportRevision.slice(0, 3),
    reportRevision.slice(3),
  ]);
  assert.equal(await composer.inputValue(), draft);
  await paragraphs.first().click({ position: { x: 1, y: 10 } });
  await page.keyboard.insertText("手动补充：");
  await button(page, "完成").click();
  await button(page, "编辑").waitFor();
  await page.reload();
  const prose = page.locator("[data-content-kind=markdown]");
  await readyCard(page.getByRole("region", { name: originalView, exact: true })).waitFor();
  assert.deepEqual(await prose.locator("p").allTextContents(), [
    `手动补充：${reportOriginal}`,
    reportRevision.slice(0, 3),
    reportRevision.slice(3),
  ]);
}

async function insertOriginalView(page, field) {
  const pick = page.getByRole("dialog", { name: "添加视图" });
  await pick.getByRole("tab", { name: /已存视图/ }).click();
  await pick.getByLabel("搜索视图或指标").fill(originalView);
  await pick
    .getByRole("button", { name: new RegExp(originalView) })
    .first()
    .click();
  await pick.waitFor({ state: "hidden" });
  await readyCard(field.getByRole("region", { name: originalView })).waitFor();
}

async function verifyAgentReportRevision(page) {
  const title = "人员月报 · 图文编排";
  let note = "观察人员规模的变化时，也要留意入职与离职。";
  const field = await createBlankReport(page, title);
  await page.keyboard.insertText(note);
  await page.keyboard.press("Enter");
  await page.keyboard.press("/");
  await page.getByRole("menuitem", { name: "数据视图" }).click();
  await insertOriginalView(page, field);
  await button(page, "完成").click();
  await button(page, "编辑").waitFor();

  const checkReport = async (name, order) => {
    const card = readyCard(page.getByRole("region", { name, exact: true }));
    await card.waitFor();
    if (name === replacementView)
      await card.locator('[data-slot="chart-canvas"] svg').first().waitFor();
    assert.deepEqual(await page.locator("[data-content-kind=markdown] p").allTextContents(), [
      note,
    ]);
    assert.deepEqual(
      await page
        .locator("[data-content-kind]")
        .evaluateAll((tiles) => tiles.map((t) => t.dataset.contentKind)),
      order,
    );
  };
  await checkReport(originalView, ["markdown", "artifact"]);
  const dock = await openReportAssistant(page, title);
  await dock.getByLabel("向 AI 助手提问").fill(ASK_REPORT_REVISE);
  await button(dock, "发送").click();
  const proposal = dock.locator("[data-proposal]");
  await button(proposal, "应用修改").waitFor();
  assert.equal(await proposal.count(), 1);
  assert.equal(await proposal.getAttribute("data-proposal"), "pending");
  await checkReport(originalView, ["markdown", "artifact"]);
  await button(page, "编辑").click();
  const before = field.getByRole("region", { name: originalView, exact: true });
  await readyCard(before).waitFor();
  await button(proposal, "应用修改").click();
  await proposal.getByText("已完成", { exact: true }).waitFor();
  const after = field.getByRole("region", { name: replacementView, exact: true });
  await readyCard(after).locator('[data-slot="chart-canvas"] svg').first().waitFor();
  assert.equal(await before.count(), 0);
  assert.ok(
    (await after.boundingBox()).y < (await field.getByText(note, { exact: true }).boundingBox()).y,
  );
  await button(page, "完成").click();
  await checkReport(replacementView, ["artifact", "markdown"]);

  // Consent stays with the attached original while revising it, never with the transcript.
  await button(dock, "引用当前页").click();
  const direct = button(dock, "直接修改");
  assert.equal(await direct.getAttribute("aria-pressed"), "false");
  await direct.click();
  const composer = dock.getByLabel("向 AI 助手提问");
  for (const sentence of ["结合入职、离职解读趋势。", "近一年人员流动，按月展示。"]) {
    assert.equal(await direct.getAttribute("aria-pressed"), "true");
    await composer.fill(ASK_DIRECT_EDIT + sentence);
    await composer.press("Enter");
    await page
      .locator("[data-content-kind=markdown]")
      .getByText(sentence, { exact: true })
      .waitFor();
    await button(dock, "发送").waitFor();
    note = sentence;
    await checkReport(replacementView, ["artifact", "markdown"]);
    assert.equal(await dock.locator('[data-proposal="pending"]').count(), 0);
    assert.equal(await composer.evaluate((el) => document.activeElement === el), true);
  }
  await direct.click();
  assert.equal(await direct.getAttribute("aria-pressed"), "false");
  await page.reload();
  await checkReport(replacementView, ["artifact", "markdown"]);
}

async function verifyDocumentAutosave(page) {
  const field = await createBlankReport(page, "持续跟踪");
  await page.reload();
  await field.and(page.locator(":focus")).waitFor();
  const history = page.getByRole("toolbar", { name: "正文历史" });
  const initial = await history.boundingBox();
  const first = Promise.withResolvers();
  const release = Promise.withResolvers();
  const hold = async (route) => {
    if (route.request().method() === "POST" && route.request().postData()?.includes("第一段")) {
      first.resolve();
      await release.promise;
    }
    await route.continue();
  };
  await page.route("**/_serverFn/*", hold);
  try {
    await page.keyboard.insertText("第一段");
    await page.getByText("正在保存…", { exact: true }).waitFor();
    assert.deepEqual(await history.boundingBox(), initial);
    await Promise.race([
      first.promise,
      delay(5000).then(() => {
        throw new Error("did not observe a document save");
      }),
    ]);
    await page.keyboard.press("Enter");
    await page.keyboard.insertText("慢网输入");
    await field.getByText("慢网输入", { exact: true }).waitFor();
    await button(page, "添加视图").click();
    const picker = page.getByRole("dialog", { name: "添加视图" });
    await picker.waitFor();
    await page.keyboard.press("Escape");
    await picker.waitFor({ state: "hidden" });
    await field.and(page.locator(":focus")).waitFor();
  } finally {
    release.resolve();
  }
  await page.getByText(/^(未保存|正在保存…)$/).waitFor({ state: "hidden" });
  await page.unroute("**/_serverFn/*", hold);
  await field.and(page.locator(":focus")).waitFor();
  await page.getByText("已保存", { exact: true }).waitFor();
  assert.deepEqual(await history.boundingBox(), initial);
  await field.getByText("慢网输入").dblclick();
  const bold = button(page.getByRole("toolbar", { name: "文字格式" }), "加粗");
  await bold.click();
  await field.locator("strong").waitFor();
  assert.equal(await bold.getAttribute("aria-pressed"), "true");
  await bold.click();
  await field.locator("strong").waitFor({ state: "hidden" });
  await field.and(page.locator(":focus")).waitFor();
  const title = page.getByRole("textbox", { name: "标题", exact: true });
  await title.fill("");
  await button(page, "完成").click();
  await button(page, "填写标题").click();
  await title.and(page.locator(":focus")).waitFor();
  await title.fill("动态分析报告");
  const url = page.url();
  await page.locator('a[href="/boards"]').first().click();
  await page.waitForURL(/\/boards$/);
  await page.goto(url);
  await page.getByRole("heading", { name: "动态分析报告" }).waitFor();
  await page.getByText("慢网输入", { exact: true }).waitFor();
  await page.getByText("第一段", { exact: true }).waitFor();
  assert.equal(await offersFreezing(page), true);

  await button(page, "编辑").click();
  await field.and(page.locator(":focus")).waitFor();
  await field.locator(":scope > p").last().click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.insertText("产品");
  await page.keyboard.press("/");
  await page.keyboard.insertText("数据");
  await page.keyboard.press("Enter");
  await page.keyboard.insertText("继续写作");
  await field.getByText("产品/数据", { exact: true }).waitFor();
  const positions = (scope) =>
    scope
      .locator("p")
      .evaluateAll((ps) =>
        ps.filter((p) => p.textContent).map((p) => p.getBoundingClientRect().top),
      );
  const editing = await positions(field);
  assert.equal(editing.length, 4);
  await page.keyboard.press("Enter");
  await page.keyboard.press("/");
  const commands = page.getByRole("menu", { name: "插入内容" });
  await commands.waitFor();
  await page.keyboard.press("ArrowUp");
  const active = commands.locator("[data-highlighted]");
  assert.equal(await active.textContent(), "分隔线");
  await page.keyboard.press("ArrowDown");
  assert.equal(await active.textContent(), "数据视图");
  await field.and(page.locator(":focus")).waitFor();
  await commands.getByRole("menuitem", { name: "引用", exact: true }).click();
  await field.locator("blockquote").waitFor();
  await button(page, "完成").click();
  await button(page, "编辑").waitFor();
  const prose = page.locator("[data-content-kind=markdown]");
  await prose.getByText("继续写作", { exact: true }).waitFor();
  assert.equal(await prose.count(), 1);
  assert.equal(await prose.locator("blockquote").count(), 0);
  const reading = await positions(prose);
  assert.equal(reading.length, editing.length);
  assert.ok(
    reading.every((y, i) => Math.abs(y - editing[i]) < 2),
    "读写切换时正文跳位",
  );
}

async function verifyArchivedDraft(page, errors) {
  await button(page, "编辑").click();
  const field = page.getByLabel("内容（支持 Markdown）");
  await field.and(page.locator(":focus")).waitFor();
  const second = await page.context().newPage();
  try {
    await second.goto(page.url());
    await button(second, "看板操作").click();
    await second.getByRole("menuitem", { name: "归档", exact: true }).click();
    const dialog = second.getByRole("alertdialog", { name: /^归档看板「.+」？$/ });
    await button(dialog, "归档").click();
    await dialog.waitFor({ state: "hidden" });
    const before = errors.length;
    await field.locator(":scope > p").first().click();
    await page.keyboard.insertText("临时分析结论");
    await button(page, "另存私人副本").waitFor();
    assert.ok((await field.innerText()).includes("临时分析结论"));
    const rejected = errors.splice(before);
    assert.ok(
      rejected.every((entry) => /\b409\b/.test(entry)),
      rejected.join("\n"),
    );
    await button(page, "另存私人副本").click();
    await field.waitFor({ state: "hidden" });
    await page.goto("/boards");
    await page
      .getByRole("link", { name: /动态分析报告 · 草稿副本/ })
      .first()
      .click();
    await page
      .locator("[data-content-kind=markdown]")
      .getByText(/临时分析结论/)
      .waitFor();
    await page.getByText("继续写作", { exact: true }).waitFor();
  } finally {
    await second.close();
  }
}

async function verifyChartStyle(page, report) {
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.goto(`/boards/${report.id}`);
  const title = "组织健康快照（定稿）";
  const tile = page.getByRole("region", { name: title });
  const mark = tile.locator("[data-bar]").first();
  const paint = (bar = mark) =>
    bar.evaluate((el) => [el.style.backgroundColor, el.style.borderRadius]);
  const original = await paint();
  await button(page, "编辑").click();
  const trigger = button(page, "图表风格");
  const picker = page.getByRole("dialog", { name: "图表风格" });
  const choose = (name) => picker.getByRole("radio", { name, exact: true }).click();
  const apply = button(picker, "应用");
  const editor = page.getByLabel("内容（支持 Markdown）");
  await editor.and(page.locator(":focus")).waitFor();
  await mark.waitFor();
  const node = await mark.elementHandle();
  const requests = [];
  const record = (req) => requests.push(decodeURIComponent(req.url()) + (req.postData() ?? ""));
  page.on("request", record);
  await trigger.click();
  await choose("刊物");
  const editorial = await paint();
  assert.equal(editorial[0], original[0]);
  assert.notEqual(editorial[1], original[1]);
  await choose("简报");
  const briefing = await paint();
  assert.equal(briefing[0], original[0]);
  assert.equal(new Set([original[1], editorial[1], briefing[1]]).size, 3);
  const sample = picker.locator("svg text");
  await sample.filter({ hasText: /^58$/ }).waitFor();
  await choose("刊物");
  assert.equal(await sample.filter({ hasText: /^58$/ }).count(), 0);
  await page.keyboard.press("Escape");
  await trigger.and(page.locator(":focus")).waitFor();
  assert.deepEqual(await paint(), original);
  await trigger.click();
  await choose("简报");
  await choose("墨蓝");
  const checked = (name) =>
    picker.getByRole("radio", { name, exact: true, checked: true }).waitFor();
  await button(picker, "系列 1 配色").click();
  await checked("墨蓝");
  const blue = await paint();
  assert.notEqual(blue[0], briefing[0]);
  assert.equal(blue[1], briefing[1]);
  await choose("自定义");
  const field = picker.getByLabel("浅色色值");
  await field.fill("#31");
  assert.ok(await apply.isDisabled());
  assert.equal(await field.getAttribute("aria-invalid"), "false");
  await field.fill("#ffffff");
  assert.ok(await apply.isDisabled());
  assert.deepEqual(await paint(), blue);
  await field.press("Escape");
  assert.ok(await picker.isVisible());
  assert.equal((await field.inputValue()).toLowerCase(), "#264d6a");
  await field.fill("#B35837");
  assert.ok(await apply.isDisabled());
  await button(picker, "还原").click();
  assert.ok(await apply.isEnabled());
  await field.fill("#008000");
  await button(picker, "系列 2 配色").click();
  await field.fill("#006000");
  assert.ok(await apply.isEnabled());
  await picker.getByText("系列 2 示例").waitFor();
  await field.fill("#B35837");
  await button(picker, "系列 1 配色").click();
  await field.fill(" 315F55 ");
  const custom = await paint();
  assert.equal(custom[0], "rgb(49, 95, 85)");
  await choose("标准");
  assert.deepEqual(await paint(), [custom[0], original[1]]);
  await choose("经典");
  await button(picker, "系列 2 配色").click();
  await checked("经典");
  await field.fill("#7458b1");
  await picker.getByText(/与系列 7 颜色接近/).waitFor();
  await field.fill("#2B00C9");
  await checked("自定义");
  const swatch = (i) => button(picker, `系列 ${i} 配色`).locator("span[style]");
  const light = await swatch(7).evaluate((el) => el.style.backgroundColor);
  const theme = async (colorScheme) => {
    await page.emulateMedia({ colorScheme });
    await page.waitForFunction(
      ({ ref, day }) => {
        const el = document.querySelector('[aria-label="系列 7 配色"] span[style]');
        return el && (el.style.backgroundColor === ref) === day;
      },
      { ref: light, day: colorScheme === "light" },
    );
  };
  await theme("dark");
  const second = await swatch(2).evaluate((el) => el.style.backgroundColor);
  assert.notEqual(second, await swatch(7).evaluate((el) => el.style.backgroundColor));
  await page.waitForFunction(
    (color) =>
      Array.from(
        document.querySelectorAll('[aria-label="图表风格"][role="dialog"] svg path[stroke]'),
      ).some((line) => getComputedStyle(line).stroke === color),
    second,
  );
  await theme("light");
  await button(picker, "系列 1 配色").click();
  await field.fill("#315F55");
  await choose("经典");
  assert.deepEqual(await paint(), original);
  await choose("简报");
  await button(picker, "系列 1 配色").click();
  await checked("经典");
  await choose("自定义");
  await checked("自定义");
  assert.equal((await field.inputValue()).toLowerCase(), "#315f55");
  assert.deepEqual(await paint(), custom);
  assert.ok(!requests.some((r) => r.includes("chart_style")));
  await apply.click();
  await page.getByText("已保存", { exact: true }).waitFor();
  page.off("request", record);
  const writes = requests.filter((r) => r.includes("chart_style"));
  assert.equal(writes.length, 1);
  assert.ok(!writes[0].includes('"tiles"'), "只改风格不重写正文");
  assert.ok(!requests.some((r) => r.includes("tile_id")), "选择风格不应重新查询视图");
  assert.ok(await node.evaluate((el) => el.isConnected), "预览与保存应保留原图表");
  await button(page, "完成").click();
  await trigger.waitFor({ state: "hidden" });
  await page.reload();
  assert.deepEqual(await paint(), custom);
  await boardAction(page, "演示");
  await button(page, /退出演示/).waitFor();
  assert.deepEqual(await paint(), custom);
  await tile.hover();
  await button(tile, `放大查看：${title}`).click();
  const zoom = page.getByRole("dialog", { name: `${title} · 全屏预览` });
  assert.deepEqual(await paint(zoom.locator("[data-bar]").first()), custom);
  await page.keyboard.press("Escape");
  await zoom.waitFor({ state: "hidden" });
  await page.keyboard.press("Escape");
  await button(page, "编辑").click();
  await page.emulateMedia({ colorScheme: "dark" });
  const back = page.getByRole("navigation", { name: "面包屑" }).getByRole("link", { name: "看板" });
  for (const width of [390, 340, 320]) {
    await page.setViewportSize({ width, height: 640 });
    await back.click({ trial: true });
    assert.ok(
      await back.evaluate((el) => {
        const { left, right, top } = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(right - 2, top + 16)) && right - left >= 24;
      }),
      `${width}px 下返回入口应完整可用`,
    );
  }
  await trigger.click();
  await checked("自定义");
  await field.waitFor();
  assert.equal((await field.inputValue()).toLowerCase(), "#315f55");
  assert.ok(await picker.evaluate((el) => el.scrollWidth === el.clientWidth));
  assert.notEqual((await paint())[0], custom[0]);
  assert.equal(
    await picker.getByRole("radio", { name: "简报" }).getAttribute("aria-checked"),
    "true",
  );
  await choose("标准");
  await choose("经典");
  await apply.click();
  await button(page, "完成").click();
  await button(page, "编辑").waitFor();
  await page.emulateMedia({ colorScheme: null });
  await page.reload();
  assert.deepEqual(await paint(), original);
}

async function verifyTrendStyle(page, mcpCall) {
  const call = async (name, args) => {
    const { result } = await mcpCall("tools/call", { name, arguments: args });
    assert.ok(
      result.structuredContent && !result.isError,
      JSON.stringify(result.content).slice(0, 500),
    );
    return result.structuredContent;
  };
  const { run_id } = await call("query", {
    metrics: ["monthly_hires"],
    group_by: [],
    clock: "2026-04..2026-11",
    present: false,
  });
  const { board_id } = await call("board", {
    action: "create",
    layout_mode: "document",
    title: "趋势样式验收",
    tiles: ["line", "bar"].map((mark) => ({
      run_id,
      presentation: {
        default_view: "chart",
        plot: { kind: "series", layers: [{ measure: "hire_count", mark }] },
      },
    })),
  });
  await page.goto(`/boards/${board_id}`);
  const canvas = page.locator('[data-slot="chart-canvas"]');
  const current = canvas.locator("[data-current=true]");
  await canvas.nth(1).waitFor();
  assert.equal(await current.count(), 0);
  await button(page, "编辑").click();
  await button(page, "图表风格").click();
  const picker = page.getByRole("dialog", { name: "图表风格" });
  await picker.getByRole("radio", { name: "简报" }).click();
  await button(picker, "应用").click();
  await button(page, "完成").click();
  await button(page, "编辑").waitFor();
  const checkPeriod = async (i, label) => {
    await canvas.nth(i).locator("[data-current=true]").filter({ hasText: label }).waitFor();
    assert.equal(await canvas.nth(i).locator("[data-current=true]").textContent(), label);
  };
  for (const i of [0, 1]) {
    await checkPeriod(i, "11月");
    const slider = page.getByRole("slider", { name: "读数时点" }).nth(i);
    await slider.press("ArrowLeft");
    await checkPeriod(i, "10月");
    assert.equal(await slider.getAttribute("aria-valuetext"), "2026年10月");
  }
  const slider = page.getByRole("slider", { name: "读数时点" }).first();
  await slider.press("Home");
  await checkPeriod(0, "2026年4月");
  const line = canvas.first();
  const cursor = line.locator('svg path[transform][fill="#3a75bf"]');
  await cursor.waitFor();
  assert.equal(await line.locator('svg path[fill="#fafafa"][stroke="#3a75bf"]').count(), 0);
  await slider.press("End");
  await slider.press("ArrowLeft");
  await page.setViewportSize({ width: 360, height: 780 });
  await line.locator("[data-current=true]").waitFor({ state: "hidden" });
  await cursor.waitFor();
  assert.equal(await slider.getAttribute("aria-valuetext"), "2026年10月");
  assert.equal(await line.locator("svg text").filter({ hasText: /^32$/ }).count(), 0);
  await page.setViewportSize({ width: 430, height: 780 });
  await canvas.first().getByText("2026年", { exact: true }).waitFor();
  await checkPeriod(0, "10月");
  await checkPeriod(1, "10月");
  await page.setViewportSize({ width: 1440, height: 960 });
  await boardAction(page, "复制看板");
  await page.waitForURL((url) => url.pathname !== `/boards/${board_id}`);
  await checkPeriod(0, "11月");
  await boardAction(page, "定稿");
  const freeze = page.getByRole("dialog", { name: "定稿", exact: true });
  await button(freeze, "另存为定稿").click();
  await page.getByText("已定稿").first().waitFor();
  await checkPeriod(1, "11月");
}

async function verifyReportContinuity(page, report) {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto(`/boards/${report.id}`);
  const gap = page.getByRole("region", { name: "编制缺口（定稿）" });
  const figureTop = async () => (await gap.boundingBox()).y;
  await readyCard(gap).waitFor();
  const preview = button(page, "预览最新数据");
  const filters = button(page, "筛选与对比");
  const position = await preview.boundingBox();
  assert.ok(position && position.x >= 0 && position.x + position.width <= 320);
  await filters.click();
  await button(page, "同比").waitFor();
  assert.deepEqual(await preview.boundingBox(), position, "展开筛选后预览入口跳位");
  await filters.click();
  assert.equal(await filters.getAttribute("aria-expanded"), "false");
  await button(page, "目录").click();
  await page.getByRole("menuitem", { name: /编制缺口/ }).click();
  await gap.and(page.locator(":focus")).waitFor();
  const y = await figureTop();
  assert.ok(y > 0 && y < 320);
  await button(page, "编辑").click();
  const field = page.getByLabel("内容（支持 Markdown）");
  await field.and(page.locator(":focus")).waitFor();
  await readyCard(gap).waitFor();
  assert.ok(Math.abs((await figureTop()) - y) < 2, "进入编辑后图表跳位");
  assert.equal(await gap.locator("[data-slot=tile-actions], [data-drilldown-cell]").count(), 0);
  await button(page, "完成").click();
  await button(page, "编辑").waitFor();
  assert.ok(Math.abs((await figureTop()) - y) < 2, "完成编辑后图表跳位");

  await boardAction(page, "演示");
  const exit = page.getByRole("button", { name: /退出演示/ });
  await button(page, "目录").click();
  await page.getByRole("menuitem", { name: /编制缺口/ }).click();
  await gap.and(page.locator(":focus")).waitFor();
  assert.equal(await gap.getByRole("button", { name: /卡片操作|有更新|构成记录/ }).count(), 0);
  assert.equal(await gap.locator("[data-drilldown-cell]").count(), 0);
  const bar = await exit.boundingBox();
  assert.ok((await figureTop()) >= bar.y + bar.height && (await figureTop()) < 320);
  const menu = page.getByRole("menuitem", { name: /编制缺口/ });
  await menu.waitFor({ state: "hidden" });
  await button(page, "目录").click();
  await menu.waitFor();
  await page.keyboard.press("Escape");
  await button(page, "目录").and(page.locator(":focus")).waitFor();
  assert.ok(await exit.isVisible());
  await page.keyboard.press("Escape");
  await button(page, "编辑").waitFor();
  await gap.hover();
  await button(gap, "卡片操作：编制缺口（定稿）").click();
  assert.equal(await page.getByRole("menuitem", { name: "调整时点与维度" }).count(), 0);
  await page.getByRole("menuitem", { name: "在探索中打开" }).click();
  await page.waitForURL(
    (url) =>
      url.pathname === "/explore" &&
      url.searchParams.has("run") &&
      !url.searchParams.has("artifact"),
  );
  await readyCard(page.getByRole("region", { name: "探索结果" })).waitFor();
}

async function verifyReportWriting(page) {
  const gap = page.getByRole("region", { name: "编制缺口（定稿）" });
  await button(page, "目录").click();
  await page.getByRole("menuitem", { name: /编制缺口（定稿）/ }).click();
  await gap.and(page.locator(":focus")).waitFor();
  await button(page, "编辑").click();
  const field = page.getByLabel("内容（支持 Markdown）");
  await field.locator(":scope > p").last().click();
  await page.keyboard.press("/");
  await page.getByRole("menuitem", { name: "小标题" }).click();
  await page.keyboard.insertText("补充解读");
  await field.getByRole("heading", { name: "补充解读" }).waitFor();
  await page.keyboard.press("Enter");
  await page.keyboard.insertText("分组对照");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("/");
  await page.getByRole("menuitem", { name: "数据视图" }).click();
  const pick = page.getByRole("dialog", { name: "添加视图" });
  const pickerSearch = pick.getByLabel("搜索视图或指标");
  await pickerSearch.and(page.locator(":focus")).waitFor();
  await page.keyboard.insertText("离职");
  assert.equal(await pickerSearch.inputValue(), "离职");
  await page.keyboard.press("Escape");
  assert.equal(await pickerSearch.inputValue(), "");
  await page.keyboard.press("Escape");
  await pick.waitFor({ state: "hidden" });
  await field.and(page.locator(":focus")).waitFor();
  await field.getByText("分组对照", { exact: true }).waitFor();
  await page.keyboard.press("/");
  await page.getByRole("menuitem", { name: "数据视图" }).click();
  await pick
    .getByRole("button", { name: /年初至今离职率总览/ })
    .first()
    .click();
  await pick.waitFor({ state: "hidden" });
  const inserted = field.getByRole("region", { name: "年初至今离职率总览" });
  await readyCard(inserted).waitFor();
  await field.and(page.locator(":focus")).waitFor();
  await page.keyboard.insertText("继续");
  await field.getByText("继续对照", { exact: true }).waitFor();
  const saving = page.getByText(/^(未保存|正在保存…)$/);
  await saving.waitFor({ state: "hidden" });
  const figureMenu = button(field, "年初至今离职率总览 排版");
  await figureMenu.click();
  assert.ok(await page.getByRole("menuitemradio", { name: "通栏" }).isChecked());
  await page.getByRole("menuitemradio", { name: "二分之一宽" }).click();
  await figureMenu.click();
  assert.ok(await page.getByRole("menuitemradio", { name: "二分之一宽" }).isChecked());
  await page.getByRole("menuitem", { name: "移出视图" }).click();
  await inserted.waitFor({ state: "hidden" });
  await saving.waitFor({ state: "hidden" });
  await button(page, "撤销").click();
  await readyCard(inserted).waitFor();
  await button(page, "重做").click();
  await inserted.waitFor({ state: "hidden" });
  await button(page, "完成").click();
  await button(page, "编辑").waitFor();
  await page.reload();
  await readyCard(page.getByRole("region", { name: "编制缺口（定稿）" })).waitFor();
  await page.getByRole("heading", { name: "补充解读" }).waitFor();
  await page.getByText("继续对照", { exact: true }).waitFor();
  assert.equal(await page.getByRole("region", { name: "年初至今离职率总览" }).count(), 0);
}

async function verifyBoardsAndFreezeCow(page, dashboard, report) {
  await page.goto("/boards");
  const listed = (title) =>
    page.getByRole("list", { name: "看板列表" }).getByRole("link", { name: title });
  await listed(report.title).waitFor();
  const directory = page.getByRole("radiogroup", { name: "看板范围" });
  await directory.getByRole("radio", { name: "全部", checked: true }).waitFor();
  const type = page.getByRole("combobox", { name: "看板类型" });
  const navBox = await directory.boundingBox();
  assert.ok(navBox.y + navBox.height <= (await type.boundingBox()).y);
  await type.click();
  await page.getByRole("option", { name: "分析报告" }).click();
  await listed(dashboard.title).waitFor({ state: "hidden" });
  await listed(report.title).waitFor();
  await type.click();
  await page.getByRole("option", { name: "全部类型" }).click();
  await listed(dashboard.title).waitFor();
  const previews = page
    .getByRole("list", { name: "看板列表" })
    .locator('[data-slot="board-preview"]');
  assert.ok((await previews.count()) >= 2);
  assert.ok(
    await previews.evaluateAll((items) =>
      items.every((preview) => {
        const box = preview.getBoundingClientRect();
        return [...preview.querySelectorAll("[style*='grid-column']")].every((tile) => {
          const r = tile.getBoundingClientRect();
          return (
            r.top >= box.top && r.bottom <= box.bottom && r.left >= box.left && r.right <= box.right
          );
        });
      }),
    ),
    "Thumbnails must stay within the saved board's preview",
  );

  await listed(dashboard.title).click();
  await page.waitForURL(`/boards/${dashboard.id}`);
  const tile = page.getByRole("region", { name: "各组织在职人数" });
  await tile.getByRole("heading", { name: "各组织在职人数" }).waitFor();
  await readyCard(tile).waitFor();
  const boardHeading = page.getByRole("heading", { level: 1, name: dashboard.title });
  const crumb = page
    .getByRole("navigation", { name: "面包屑" })
    .getByText(dashboard.title, { exact: true });
  await boardHeading.waitFor();
  assert.equal(await crumb.count(), 0);
  await page
    .getByRole("region", { name: "Q12 敬业度好评率" })
    .evaluate((el) => el.scrollIntoView({ block: "end" }));
  await crumb.waitFor();
  await boardHeading.evaluate((el) => el.scrollIntoView({ block: "start" }));
  await crumb.waitFor({ state: "hidden" });
  await tile.getByText("产品与技术事业部", { exact: true }).first().waitFor();
  await tile.getByText("合计", { exact: true }).waitFor();
  assert.equal(
    await readyCard(tile).locator("h2").count(),
    0,
    "Executive board tile must not render duplicate card title heading inside article",
  );
  assert.equal(
    await readyCard(tile).getByText("数据发布").count(),
    0,
    "Executive board tile must not repeat publication vintage pill on every tile",
  );
  await page
    .getByText(/^可见数据最晚至 \d{4}年\d{1,2}月/)
    .first()
    .waitFor();
  assert.equal(
    await page.getByText(/demo_v\d+_/).count(),
    0,
    "Executive board must never expose raw publication SHA hashes",
  );
  assert.equal(
    await button(page, "预览最新数据").count(),
    0,
    "Live operating board without drift must not offer a redundant latest preview",
  );

  assert.equal(
    await page
      .locator("[data-board-grid]")
      .evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(" ").length),
    12,
  );
  const filters = page.getByRole("group", { name: "筛选" });
  await button(filters, "同比").click();
  await page.waitForURL((url) => url.searchParams.get("compare") === "yoy");
  assert.equal(await filters.getByText("已有对照的视图保留原对照").count(), 0);
  await readyCard(tile).waitFor();
  await boardAction(page, "演示");
  await button(page, "退出演示 · Esc").waitFor();
  assert.equal(await tile.getByRole("button", { name: /卡片操作|有更新|构成记录/ }).count(), 0);
  await tile.hover();
  await button(tile, "放大查看：各组织在职人数").click();
  const projection = page.getByRole("dialog", { name: "各组织在职人数 · 全屏预览" });
  await projection.waitFor();
  assert.equal(
    await projection
      .getByRole("button", { name: /在探索中打开|导出 CSV|构成记录|选择指标绘图/ })
      .count(),
    0,
  );
  await page.keyboard.press("Escape");
  await projection.waitFor({ state: "hidden" });
  await button(page, "退出演示 · Esc").waitFor();
  await page.keyboard.press("Escape");
  await button(page, "退出演示 · Esc").waitFor({ state: "detached" });
  await button(filters, "同比").click();
  await page.waitForURL((url) => !url.searchParams.has("compare"));

  await filters.getByRole("button", { name: /^时点/ }).click();
  const month = page.getByRole("dialog", { name: "观察月份" });
  await month.getByRole("button", { name: "10月", exact: true }).click();
  await page.waitForURL((url) => url.searchParams.get("month") === "2026-10");
  await tile.getByText("2026年10月", { exact: true }).first().waitFor();
  await page
    .getByRole("region", { name: "近 12 个月人员流动" })
    .getByText(/2025年11月.*2026年10月/)
    .first()
    .waitFor();
  await button(filters, "同比").click();
  await button(filters, "组织").click();
  const tree = page.getByRole("dialog", { name: "筛选组织" });
  await button(tree, "展开产品与技术事业部").click();
  await tree.getByText("工程研发", { exact: true }).click();
  await page.waitForURL(
    (url) => url.searchParams.has("org") && url.searchParams.get("compare") === "yoy",
  );
  await page.keyboard.press("Escape");
  const filteredBoard = page.url();
  const readings = async (card) =>
    (await card.locator('[data-stage="kpi"]').innerText()).replace(/\s+/g, "");
  const filteredReadings = await readings(readyCard(tile));
  await tile.hover();
  await button(tile, "卡片操作：各组织在职人数").click();
  await page.getByRole("menuitem", { name: "在探索中打开" }).click();
  await page.waitForURL(
    (url) =>
      url.pathname === "/explore" &&
      url.searchParams.has("run") &&
      !url.searchParams.has("artifact"),
  );
  const opened = readyCard(page.getByRole("region", { name: "探索结果" }));
  const conditions = opened.getByRole("region", { name: "查询控件" });
  await conditions.waitFor();
  assert.match(await conditions.innerText(), /2026年10月/);
  assert.match(await conditions.innerText(), /同比/);
  assert.match(await conditions.innerText(), /工程研发/);
  assert.equal(await readings(opened), filteredReadings);
  await page.goto(filteredBoard);
  await button(filters, "清除组织筛选").click();
  await button(filters, "同比").click();
  await page.waitForURL((url) => !url.searchParams.has("org") && !url.searchParams.has("compare"));
  await filters.getByRole("button", { name: /^时点.*2026年10月/ }).click();
  await button(month, "恢复默认时点").click();
  await month.waitFor({ state: "hidden" });
  await page.waitForURL((url) => !url.searchParams.has("month"));

  // Reading offers no layout tools; editing brings them, and leaving takes them away again.
  const drag = tile.getByRole("button", { name: "拖动 各组织在职人数" });
  assert.equal(await drag.count(), 0);
  await button(page, "编辑").click();
  await drag.waitFor();
  for (const label of ["组织", "时点", "同比"]) {
    assert.ok(await button(filters, label).isDisabled());
  }
  const before = await tile.evaluate((el) => getComputedStyle(el).gridColumn);
  const handle = await drag.boundingBox();
  assert.ok(handle);
  await page.mouse.move(handle.x + 3, handle.y + 3);
  await page.mouse.down();
  await page.mouse.move(handle.x + 120, handle.y + 3, { steps: 5 });
  await page.locator("[data-board-grid] > .border-dashed").waitFor();
  await page.mouse.up();
  await button(page, "撤销").waitFor();
  assert.notEqual(await tile.evaluate((el) => getComputedStyle(el).gridColumn), before);
  await button(page, "撤销").click();
  await page.waitForFunction(
    ({ before }) =>
      getComputedStyle(document.querySelector('section[aria-label="各组织在职人数"]'))
        .gridColumn === before,
    { before },
  );
  await button(page, "完成").click();
  await drag.waitFor({ state: "detached" });

  // Board settings dialog updates board description cleanly.
  await boardAction(page, "看板设置");
  const settingsDialog = page.getByRole("dialog", { name: "看板设置", exact: true });
  await settingsDialog.getByLabel("名称", { exact: true }).and(page.locator(":focus")).waitFor();
  await page.keyboard.press("Escape");
  await settingsDialog.waitFor({ state: "hidden" });
  await button(page, "看板操作").and(page.locator(":focus")).waitFor();
  await boardAction(page, "看板设置");
  await settingsDialog.getByLabel("说明（可选）").fill("管理层月度组织效能经营总览");
  await button(settingsDialog, "保存").click();
  await settingsDialog.waitFor({ state: "hidden" });
  await page.getByText("管理层月度组织效能经营总览").waitFor();

  // A tile's actions reveal with its own hover and hide again once the pointer leaves.
  const tileMenuOpacity = () =>
    tile.locator('[data-slot="tile-actions"]').evaluate((el) => getComputedStyle(el).opacity);
  await page.mouse.move(0, 0);
  await page.evaluate(() => document.activeElement?.blur());
  assert.equal(await tileMenuOpacity(), "0");
  await tile.hover();
  assert.equal(await tileMenuOpacity(), "1");
  await page.mouse.move(0, 0);
  assert.equal(await tileMenuOpacity(), "0");

  // Escape is valid even while focus is still travelling into the popup.
  const actions = button(tile, "卡片操作：各组织在职人数");
  await actions.click();
  await page.keyboard.press("Escape");
  await actions.and(page.locator('[aria-expanded="false"]')).waitFor();
  await button(tile, "放大查看：各组织在职人数").click();
  const expandedCard = page.getByRole("dialog", { name: "各组织在职人数 · 全屏预览" });
  await expandedCard.waitFor();
  assert.equal(
    await tile.locator("article").count(),
    1,
    "Expanding a tile must not mount a second card",
  );
  assert.equal(await expandedCard.getAttribute("aria-busy"), "false");
  assert.equal(await expandedCard.getByRole("region", { name: "查询控件" }).count(), 0);
  assert.equal(await button(expandedCard, "选择指标绘图").count(), 0);
  await button(expandedCard, "在探索中打开").waitFor();
  await page.keyboard.press("Escape");
  await expandedCard.waitFor({ state: "hidden" });
  await readyCard(tile).waitFor();

  await tile.getByRole("button", { name: "卡片操作：各组织在职人数" }).click();
  await page.getByRole("menuitem", { name: "导出 CSV" }).waitFor();
  assert.equal(await page.getByRole("menuitem", { name: "调整时点与维度" }).count(), 0);
  assert.equal(await page.getByRole("menuitem", { name: "放大查看" }).count(), 0);
  const tileCsvDownload = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: "导出 CSV" }).click();
  assert.match((await tileCsvDownload).suggestedFilename(), /\.csv$/);

  await button(page, "编辑").click();
  await button(page, "添加视图").click();
  const addDialog = page.getByRole("dialog", { name: "添加视图", exact: true });
  await addDialog.getByRole("tab", { name: /已存视图/ }).click();
  await addDialog.getByLabel("搜索视图或指标").fill("验收卡片");
  await addDialog.getByRole("button", { name: new RegExp(savedTitle) }).click();
  await addDialog.waitFor({ state: "hidden" });
  await readyCard(page.getByRole("region", { name: savedTitle })).waitFor();

  // Exercise 1-click Pin to Board from Explore directly onto the dashboard, then reorder the tile.
  const pinnedTitle = "验收直钉视图 · 当月净增人数";
  await page.goto("/explore?view=monthly_workforce_flow");
  const exploreStage = page.getByRole("region", { name: "探索结果" });
  const flowCard = readyCard(exploreStage);
  await flowCard.locator('[data-stage="table"]').waitFor();
  await selectDisplay(page, flowCard, "图表");
  await flowCard.getByRole("button", { name: /^切换指标/ }).click();
  const plotPopup = page.getByRole("dialog", { name: /^切换指标/ });
  await plotPopup.getByRole("button", { name: "当月净增人数", exact: true }).click();
  await plotPopup.getByRole("button", { name: "在职人数", exact: true }).click();
  await page.keyboard.press("Escape");
  await plotPopup.waitFor({ state: "hidden" });
  await button(flowCard, "切换指标，当前为当月净增人数").waitFor();
  await cardAction(page, flowCard, "添加到看板");
  const pinDialog = page.getByRole("dialog", { name: "添加到看板", exact: true });
  await pinDialog.getByLabel("名称", { exact: true }).fill(pinnedTitle);
  const destination = pinDialog.getByRole("combobox", { name: "看板", exact: true });
  await destination.click();
  await page.getByRole("option", { name: "新建看板或报告", exact: true }).click();
  await pinDialog.getByRole("radio", { name: "分析报告" }).click();
  await pinDialog.getByLabel("新报告名称").waitFor();
  assert.ok(await pinDialog.getByRole("radio", { name: "随数据更新" }).isChecked());
  await destination.click();
  await page.getByRole("option", { name: `${dashboard.title}（团队共享）`, exact: true }).click();
  await pinDialog.getByText("团队成员可见，数据按各自权限展示。").waitFor();
  await button(pinDialog, "添加").click();
  await pinDialog.waitFor({ state: "hidden" });

  await page.goto(`/boards/${dashboard.id}`);
  const pinnedTile = page.getByRole("region", { name: pinnedTitle });
  await readyCard(pinnedTile).locator('[data-stage="chart"]').waitFor();
  await button(pinnedTile, "切换指标，当前为当月净增人数").waitFor();
  await pinnedTile.hover();
  await selectDisplay(page, pinnedTile, "表格");
  await readyCard(pinnedTile).locator('[data-stage="table"]').waitFor();
  await selectDisplay(page, pinnedTile, "图表");
  await button(pinnedTile, "切换指标，当前为当月净增人数").waitFor();
  const orderBefore = await page.locator("section[aria-label] > header h3").allInnerTexts();
  const idxBefore = orderBefore.indexOf(pinnedTitle);
  assert.ok(idxBefore > 0, "Pinned tile should start after existing tiles");
  await button(page, "编辑").click();
  const layoutMenu = button(pinnedTile, `调整布局：${pinnedTitle}`);
  await layoutMenu.waitFor();
  assert.equal(await pinnedTile.getByRole("button", { name: /^切换指标/ }).count(), 0);
  await layoutMenu.click();
  await page.getByRole("menuitem", { name: "前移" }).click();
  await page.waitForFunction(
    ({ title, expectedIdx }) => {
      const titles = [...document.querySelectorAll("section[aria-label] > header h3")].map((el) =>
        el.textContent?.trim(),
      );
      return titles.indexOf(title) === expectedIdx;
    },
    { title: pinnedTitle, expectedIdx: idxBefore - 1 },
  );
  await page.reload();
  await readyCard(page.getByRole("region", { name: pinnedTitle })).waitFor();
  const orderAfterReload = await page.locator("section[aria-label] > header h3").allInnerTexts();
  assert.equal(
    orderAfterReload.indexOf(pinnedTitle),
    idxBefore - 1,
    "Reordered board tile position must persist across reload",
  );

  await button(page, "编辑").click();
  await button(page, "添加文本").click();
  const textDialog = page.getByRole("form", { name: "添加文本" });
  const prose = textDialog.getByLabel("内容（支持 Markdown）");
  await prose.click();
  await page.keyboard.press("ControlOrMeta+b");
  await page.keyboard.insertText("验收文本");
  await page.keyboard.press("Enter");
  await page.keyboard.insertText('<img src="x" onerror="window.__pwned = true">');
  await button(textDialog, "保存").click();
  await textDialog.waitFor({ state: "hidden" });
  const textTile = page.getByRole("region", { name: "文本" }).filter({ hasText: "验收文本" });
  await textTile.locator("strong", { hasText: "验收文本" }).waitFor();
  assert.equal(await textTile.locator("img").count(), 0, "Markdown tiles must not render raw HTML");
  assert.equal(await page.evaluate(() => window.__pwned), undefined);

  await page.reload();
  await readyCard(page.getByRole("region", { name: savedTitle })).waitFor();

  // Report board says its data is fixed, can preview the latest, and only permits fully locked cards in 已存视图 tab.
  await page.goto(`/boards/${report.id}`);
  await page.getByText("已定稿").first().waitFor();
  assert.equal(await page.getByText("数据已固定").count(), 0);
  await readyCard(page.getByRole("region", { name: "编制缺口（定稿）" })).waitFor();
  await verifyReportWriting(page);
  assert.equal(await offersFreezing(page), false);
  await button(page, "预览最新数据").click();
  await page.waitForURL((url) => url.searchParams.has("latest"));
  await page.getByText(/正在预览最新数据，沿用原口径/).waitFor();
  await readyCard(page.getByRole("region", { name: "编制缺口（定稿）" })).waitFor();
  await button(page, "预览最新数据").click();
  await page.waitForURL((url) => !url.searchParams.has("latest"));

  await button(page, "编辑").click();
  await button(page, "添加视图").click();
  const reportAddDialog = page.getByRole("dialog", { name: "添加视图", exact: true });
  await reportAddDialog.getByRole("tab", { name: /已存视图/ }).click();
  const unlockedChoice = reportAddDialog.getByRole("button", { name: /各组织在职人数/ }).first();
  await unlockedChoice.waitFor();
  assert.equal(
    await unlockedChoice.isDisabled(),
    true,
    "Report board must disable unlocked live artifacts",
  );
  const lockedChoice = reportAddDialog
    .getByRole("button", { name: new RegExp(savedTitle) })
    .first();
  assert.equal(
    await lockedChoice.isEnabled(),
    true,
    "Report board must allow fully locked shared artifacts",
  );
  await button(reportAddDialog, "关闭").first().click();
  await reportAddDialog.waitFor({ state: "hidden" });

  // Real freezeAsReport copy-on-write isolation + direct Official View picking from inside an empty board.
  await page.goto("/boards");
  await button(page, "新建看板或报告").first().click();
  const createDialog = page.getByRole("dialog", { name: "新建看板或报告", exact: true });
  await createDialog.getByRole("textbox").first().fill("验收冻结画布");
  await createDialog.getByRole("radio", { name: /团队共享/ }).click();
  await button(createDialog, "创建").click();
  await page.waitForURL(/\/boards\/[^/?]+$/);
  const freezeBoardUrl = new URL(page.url()).pathname;
  await page.getByText("看板还是空的").waitFor();

  // An empty board opens ready to edit: an official view goes in without a round trip to Explore.
  await button(page, "添加视图").first().click();
  const pickOfficialDialog = page.getByRole("dialog", { name: "添加视图", exact: true });
  await pickOfficialDialog.getByLabel("搜索视图或指标").fill("年初至今");
  await pickOfficialDialog
    .getByRole("button", { name: /年初至今离职率总览/ })
    .first()
    .click();
  await pickOfficialDialog.waitFor({ state: "hidden" });
  await readyCard(page.getByRole("region", { name: "年初至今离职率总览" })).waitFor();

  // Also add the shared live saved artifact to verify COW freeze isolation against the seeded dashboard.
  await button(page, "添加视图").first().click();
  const pickLiveDialog = page.getByRole("dialog", { name: "添加视图", exact: true });
  assert.equal(await pickLiveDialog.getByLabel("搜索视图或指标").inputValue(), "");
  await pickLiveDialog.getByRole("tab", { name: /已存视图/ }).click();
  await pickLiveDialog.getByLabel("搜索视图或指标").fill("各组织在职人数");
  await pickLiveDialog
    .getByRole("button", { name: /各组织在职人数/ })
    .first()
    .click();
  await pickLiveDialog.waitFor({ state: "hidden" });
  await readyCard(page.getByRole("region", { name: "各组织在职人数" })).waitFor();

  await button(page, "完成").click();
  await boardAction(page, "定稿");
  const freezeDialog = page.getByRole("dialog", { name: "定稿", exact: true });
  assert.ok(await freezeDialog.getByRole("radio", { name: "另存为副本" }).isChecked());
  await freezeDialog.getByRole("radio", { name: "直接在原页定稿" }).click();
  await freezeDialog.getByText("当前页面 · 验收冻结画布").waitFor();
  assert.equal(await freezeDialog.getByRole("textbox").count(), 0);
  await freezeDialog.getByRole("radio", { name: "另存为副本" }).click();
  await button(freezeDialog, "另存为定稿").click();
  await page.waitForURL((url) => url.pathname !== freezeBoardUrl);
  await freezeDialog.waitFor({ state: "hidden" });
  await page.getByText("已定稿").first().waitFor();
  assert.equal(await offersFreezing(page), false);
  await readyCard(page.getByRole("region", { name: "各组织在职人数" })).waitFor();

  // Original seeded dynamic dashboard still remains live (not mutated).
  await page.goto(`/boards/${dashboard.id}`);
  await page.getByText("经营看板").first().waitFor();
  assert.equal(await offersFreezing(page), true);
  await readyCard(page.getByRole("region", { name: "各组织在职人数" })).waitFor();

  // Artifacts catalog retains the original live artifact AND contains the new COW frozen copy with clean mode badges.
  await openSavedViews(page);
  const headcountArtifacts = page.getByRole("row").filter({ hasText: "各组织在职人数" });
  await headcountArtifacts.nth(1).waitFor();
  await headcountArtifacts.filter({ hasText: "随数据更新" }).first().waitFor();
  await headcountArtifacts
    .filter({ hasText: /固定不变/ })
    .first()
    .waitFor();

  // Archive the temporary frozen board cleanly.
  await page.goto(freezeBoardUrl);
  await boardAction(page, "归档");
  const archiveDialog = page.getByRole("alertdialog", { name: /^归档看板「.+」？$/ });
  await button(archiveDialog, "取消").click();
  await archiveDialog.waitFor({ state: "hidden" });
  assert.equal(new URL(page.url()).pathname, freezeBoardUrl);
  await boardAction(page, "归档");
  await button(archiveDialog, "归档").click();
  await page.waitForURL("/boards");
  await page.getByRole("link", { name: dashboard.title }).first().waitFor();
  assert.equal(await page.getByRole("link", { name: "验收冻结画布", exact: true }).count(), 0);
}

async function verifyCatalogNavigation(page) {
  await page.goto("/explore");

  await page.getByRole("tab", { name: "已存视图" }).click();
  await page.getByRole("combobox", { name: "视图归属" }).waitFor();
  await page.getByRole("tab", { name: "官方视图" }).click();
  await page.getByRole("link", { name: "指标字典", exact: true }).click();
  await page.getByRole("tab", { name: "我的指标" }).click();
  await page.getByRole("tab", { name: "官方指标" }).click();
  for (const name of ["业务术语", "数据源"]) {
    await page.getByRole("link", { name, exact: true }).click();
    await page.getByRole("heading", { name, level: 1, exact: true }).waitFor();
  }
}

const fieldLevel = (sheet, field, level) =>
  sheet
    .getByRole("radiogroup", { name: field, exact: true })
    .getByRole("radio", { name: level, exact: true });

// Consecutive record reads by the same member can be folded into one audit row.
async function latestRecordRead(page) {
  const rows = page
    .locator('div[aria-busy="false"]')
    .getByRole("row")
    .filter({ hasText: "查看实名明细" });
  const action = button(rows.first(), "查看实名明细");
  const expanded = await action.getAttribute("aria-expanded");
  if (expanded === null) return rows.first();
  if (expanded === "false") await action.click();
  return rows.nth(1);
}

async function verifyAdminAndViewer(admin, viewer, scopedUser, boardPath, errors) {
  await verifyCatalogNavigation(admin);
  await admin.goto("/admin?tab=users");
  const adminTabs = admin.getByRole("region", { name: "系统管理模块" });
  for (const tabLabel of ["成员与权限", "数据权限包", "数据与发布", "业务术语管理", "使用记录"]) {
    await adminTabs.getByRole("link", { name: tabLabel, exact: true }).waitFor();
  }
  await admin.getByRole("columnheader", { name: "数据权限包", exact: true }).waitFor();

  const adminRow = admin.getByRole("row").filter({ hasText: adminEmail });
  await adminRow.getByText(adminEmail).waitFor();
  await adminRow.getByText("管理员", { exact: true }).waitFor();
  await adminRow.getByText(/基础人事与敬业度/).waitFor();
  await adminRow.getByRole("button", { name: /成员操作/ }).click();
  const selfBanItem = admin.getByRole("menuitem", { name: "不能停用自己的账号" });
  await selfBanItem.waitFor();
  assert.equal(
    await selfBanItem.getAttribute("aria-disabled"),
    "true",
    "Admin must not be able to deactivate themselves",
  );
  await admin.keyboard.press("Escape");

  // 1. Access packs tab: verify preset packs, then create a column-restricted non-drilldown pack.
  const restrictedPackName = "验收受限人事包";
  await admin.goto("/admin?tab=packs");
  for (const preset of ["基础人事与敬业度", "编制计划", "员工实名明细"]) {
    await assetRow(admin, preset).waitFor();
  }
  await button(admin, "新建权限包").click();
  const createPackSheet = admin.getByRole("dialog", { name: "新建数据权限包", exact: true });
  await createPackSheet.waitFor();
  await createPackSheet.getByLabel("名称", { exact: true }).fill(restrictedPackName);
  await createPackSheet
    .getByLabel("说明（可选）", { exact: true })
    .fill("仅允许查看部门与全职当量，不含年龄、职级与实名下钻");
  await createPackSheet.getByRole("checkbox", { name: /员工月末快照/ }).click();
  await fieldLevel(createPackSheet, "部门", "仅汇总").click();
  await fieldLevel(createPackSheet, "全职当量", "仅汇总").click();
  await button(createPackSheet, "创建权限包").click();
  await createPackSheet.waitFor({ state: "hidden" });

  const restrictedPackRow = assetRow(admin, restrictedPackName);
  await restrictedPackRow.waitFor();
  await restrictedPackRow.getByText("1 张表 · 2 个字段").waitFor();
  await restrictedPackRow.getByRole("cell", { name: "仅汇总", exact: true }).waitFor();
  await restrictedPackRow.getByText("0 人").waitFor();

  // 2. Verify two-role model (普通用户/管理员), org scope options, unified OrgTree persistence,
  //    and access-pack assignment in the member editor.
  await admin.goto("/admin?tab=users");
  const scopedViewerEmail = "scoped-org@example.test";
  await button(admin, "新建成员").click();
  const scopedDialog = admin.getByRole("dialog", { name: "新建成员" });
  await scopedDialog.getByLabel("姓名", { exact: true }).fill("受限验收成员");
  await scopedDialog.getByLabel("邮箱", { exact: true }).fill(scopedViewerEmail);
  await scopedDialog.getByLabel(/初始密码/).fill(password);

  const rolePicker = scopedDialog.getByRole("combobox", { name: "角色" });
  await waitForOverlay(scopedDialog);
  const packInfo = button(scopedDialog, "「员工实名明细」的说明");
  const drillPack = scopedDialog.getByRole("checkbox", { name: /员工实名明细/ });
  await packInfo.click();
  const details = admin.getByRole("dialog", { name: "「员工实名明细」的说明" });
  await details
    .getByText(/员工月末快照/)
    .first()
    .waitFor();
  assert.equal(await drillPack.isChecked(), false);
  await admin.keyboard.press("Escape");
  await details.waitFor({ state: "hidden" });
  await packInfo.and(admin.locator(":focus")).waitFor();
  const passwordBox = await scopedDialog.locator(".cromma-password-input").boundingBox();
  const roleBox = await rolePicker.boundingBox();
  assert.equal(passwordBox.height, 36);
  assert.equal(passwordBox.height, roleBox.height);
  assert.equal(passwordBox.y, roleBox.y);
  await rolePicker.click();
  await admin.getByRole("option", { name: "普通用户", exact: true }).waitFor();
  const roleOptions = await admin.getByRole("option").allInnerTexts();
  assert.deepEqual(roleOptions, ["普通用户", "管理员"]);
  await admin.getByRole("option", { name: "普通用户", exact: true }).click();
  await scopedDialog.getByRole("radio", { name: "全部组织", exact: true }).waitFor();
  await scopedDialog.getByRole("radio", { name: "指定组织与部门", exact: true }).waitFor();

  const orgTreeSection = scopedDialog.getByRole("region", { name: "组织架构" });
  await orgTreeSection.waitFor();
  assert.equal(await scopedDialog.getByText("历史数据按当时归属计算").count(), 0);
  assert.equal(await scopedDialog.getByRole("region", { name: "组织", exact: true }).count(), 0);
  const expand = button(orgTreeSection, "展开产品与技术事业部");
  await expand.scrollIntoViewIfNeeded();
  const arrow = await expand.boundingBox();
  await expand.click();
  assert.deepEqual(await button(orgTreeSection, "收起产品与技术事业部").boundingBox(), arrow);
  const rootName = orgTreeSection.getByText("产品与技术事业部", { exact: true });
  await rootName.scrollIntoViewIfNeeded();
  const rootPosition = await rootName.boundingBox();
  await rootName.click();
  assert.deepEqual(
    await rootName.boundingBox(),
    rootPosition,
    "Selection must keep the tree in place",
  );
  await scopedDialog.getByText("历史数据按当时归属计算").waitFor();
  const removeOrg = button(scopedDialog, "移除组织产品与技术事业部");
  await removeOrg.press("Enter");
  await scopedDialog.getByLabel("搜索组织或部门").and(admin.locator(":focus")).waitFor();
  await rootName.click();
  const childCheck = orgTreeSection.locator("label", { hasText: "工程研发" }).getByRole("checkbox");
  assert.equal(await childCheck.isChecked(), true);
  assert.equal(await childCheck.isDisabled(), true);

  await scopedDialog.getByRole("checkbox", { name: new RegExp(restrictedPackName) }).click();
  await button(scopedDialog, "创建成员").click();
  await scopedDialog.waitFor({ state: "hidden" });
  await admin.reload();
  const scopedRow = admin.getByRole("row").filter({ hasText: scopedViewerEmail });
  await scopedRow.waitFor();
  await scopedRow.getByText("普通用户", { exact: true }).waitFor();
  await scopedRow.getByText("产品与技术事业部").waitFor();
  await scopedRow.getByText(restrictedPackName).waitFor();
  await scopedRow.click();
  const editSheet = admin.getByRole("dialog", { name: "受限验收成员" });
  await editSheet.waitFor();
  const selectedRegion = editSheet.getByRole("region", { name: "已选范围" });
  await selectedRegion
    .getByRole("button", { name: "移除组织产品与技术事业部", exact: true })
    .waitFor();
  assert.equal(
    await selectedRegion.getByRole("button", { name: /^移除部门/ }).count(),
    0,
    "Persisted represents_org selection must write only to organizations, never department_ids",
  );
  await admin.keyboard.press("Escape");
  await editSheet.waitFor({ state: "hidden" });

  // 3. Log in as the restricted user and verify org, table, column, and drilldown isolation end-to-end.
  await login(scopedUser, "/sources", scopedViewerEmail);
  await scopedUser.getByText("员工月末快照").first().waitFor();
  assert.equal(
    await scopedUser.getByText("部门编制计划").count(),
    0,
    "Unauthorized headcount_plan table must vanish from /units?tab=sources",
  );

  await scopedUser.goto("/units?tab=certified");
  await button(scopedUser, "在职人数").waitFor();
  await button(scopedUser, "在职 FTE").waitFor();
  assert.equal(
    await scopedUser.getByRole("button", { name: "平均年龄", exact: true }).count(),
    0,
    "Metric avg_age depending on unauthorized column age must vanish",
  );
  assert.equal(
    await scopedUser.getByRole("button", { name: "当月计划编制", exact: true }).count(),
    0,
    "Metric planned_headcount depending on unauthorized source must vanish",
  );

  // Verify account dialog shows role, org scope, assigned pack and disabled drilldown.
  const checkScopedAccount = async (expectedDrilldown) => {
    await scopedUser.getByRole("button", { name: /受限验收成员/ }).click();
    await scopedUser.getByRole("menuitem", { name: "账户", exact: true }).click();
    const accountDialog = scopedUser.getByRole("dialog", { name: "账户", exact: true });
    await accountDialog.waitFor();
    await accountDialog.getByText("普通用户", { exact: true }).waitFor();
    await accountDialog.getByText("产品与技术事业部", { exact: true }).waitFor();
    await accountDialog.getByText(restrictedPackName, { exact: true }).waitFor();
    await accountDialog.getByText(expectedDrilldown, { exact: true }).waitFor();
    await scopedUser.keyboard.press("Escape");
    await accountDialog.waitFor({ state: "hidden" });
  };
  await checkScopedAccount("未开通");

  const ensureTable = async (card) => {
    if ((await scopedUser.getByRole("radio", { name: "表格", exact: true }).count()) > 0)
      await selectDisplay(scopedUser, card, "表格");
    await card.locator('[data-stage="table"] tbody tr').first().waitFor();
  };

  // Run active_headcount: must show ONLY the authorized org and ZERO drilldown buttons.
  await scopedUser.goto("/explore?unit=active_headcount");
  const scopedStage = scopedUser.getByRole("region", { name: "探索结果" });
  const scopedCard = readyCard(scopedStage);
  await scopedCard.getByRole("heading", { name: "在职人数", exact: true }).waitFor();
  await button(
    await openControl(scopedUser, scopedStage, /^分组/, "选择分组维度"),
    "事业部（一级组织）",
  ).click();
  await controlPill(scopedStage, /^分组\s*事业部/).waitFor();
  await ensureTable(scopedCard);
  const visibleOrgs = await scopedCard
    .locator('[data-stage="table"] tbody tr td:first-child')
    .allTextContents();
  assert.deepEqual(
    visibleOrgs,
    ["产品与技术事业部"],
    "Restricted user must only see their authorized organization",
  );
  assert.equal(
    await scopedCard.locator('button[data-drilldown-cell="true"]').count(),
    0,
    "Without source drilldown grant, cells must not expose drilldown entry",
  );

  // Switch grouping to 部门 (an explicitly granted column) to obtain a persisted pure-aggregate run URL.
  await button(await openControl(scopedUser, scopedStage, /^分组/, "选择分组维度"), "部门").click();
  await scopedUser.waitForURL((url) => url.searchParams.has("run"));
  const deptCard = readyCard(scopedStage);
  await deptCard.getByRole("heading", { name: "在职人数", exact: true }).waitFor();
  await ensureTable(deptCard);
  assert.equal(await deptCard.locator('button[data-drilldown-cell="true"]').count(), 0);
  const pureAggregateRunUrl = scopedUser.url();

  // 4. Enable controlled drilldown + employee_name on the pack -> user can now drill down with PII column.
  await admin.goto("/admin?tab=packs");
  await restrictedPackRow.getByText("1 人").waitFor();
  await restrictedPackRow.click();
  const editPackSheet = admin.getByRole("dialog", { name: `编辑「${restrictedPackName}」` });
  await editPackSheet.waitFor();
  await fieldLevel(editPackSheet, "部门", "可看明细").click();
  await editPackSheet.getByRole("checkbox", { name: "员工姓名", exact: true }).click();
  await button(editPackSheet, "保存权限包").click();
  await editPackSheet.waitFor({ state: "hidden" });
  await restrictedPackRow.getByRole("cell", { name: "含实名明细", exact: true }).waitFor();

  await scopedUser.reload();
  assert.equal(scopedUser.url(), pureAggregateRunUrl);
  const drillReadyCard = readyCard(scopedStage);
  await drillReadyCard.getByRole("heading", { name: "在职人数", exact: true }).waitFor();
  await ensureTable(drillReadyCard);
  const drillBtn = drillReadyCard.locator('button[data-drilldown-cell="true"]').first();
  await drillBtn.waitFor();
  await drillBtn.click();
  const drillSheet = scopedUser.getByRole("dialog", { name: "人员名单" });
  await drillSheet.locator("tbody tr").first().waitFor();
  await drillSheet.locator("thead").getByText("员工姓名").waitFor();
  assert.equal(
    await drillSheet
      .locator("thead")
      .getByText(/员工编号|全职当量/)
      .count(),
    0,
  );
  await scopedUser.keyboard.press("Escape");
  await drillSheet.waitFor({ state: "hidden" });
  await checkScopedAccount("1 张表可查明细 · 含实名明细");

  // 5. Revoke drilldown on the pack -> pure-aggregate run MUST STILL OPEN, just without drilldown buttons!
  await admin.goto("/admin?tab=packs");
  await restrictedPackRow.click();
  await editPackSheet.waitFor();
  await fieldLevel(editPackSheet, "部门", "仅汇总").click();
  await editPackSheet.getByRole("checkbox", { name: "员工姓名", exact: true }).click();
  await button(editPackSheet, "保存权限包").click();
  await editPackSheet.waitFor({ state: "hidden" });
  await restrictedPackRow.getByRole("cell", { name: "仅汇总", exact: true }).waitFor();

  await scopedUser.reload();
  assert.equal(scopedUser.url(), pureAggregateRunUrl);
  const reopenedCard = readyCard(scopedStage);
  await reopenedCard.getByRole("heading", { name: "在职人数", exact: true }).waitFor();
  await ensureTable(reopenedCard);
  assert.equal(
    await reopenedCard.locator('button[data-drilldown-cell="true"]').count(),
    0,
    "After revoking drilldown, existing pure-aggregate card stays readable without drilldown entry",
  );
  await checkScopedAccount("未开通");

  // Bulk access includes the organization used to group rows, and leaves identities opt-in.
  await restrictedPackRow.click();
  await editPackSheet.waitFor();
  await button(editPackSheet, "全部可看明细").click();
  assert.equal(
    await fieldLevel(editPackSheet, "事业部（一级组织）", "可看明细").getAttribute("aria-checked"),
    "true",
  );
  for (const name of ["员工姓名", "员工编号"]) {
    assert.equal(
      await editPackSheet.getByRole("checkbox", { name, exact: true }).isChecked(),
      false,
    );
  }
  await editPackSheet.getByRole("checkbox", { name: "员工姓名", exact: true }).click();
  await button(editPackSheet, "保存权限包").click();
  await editPackSheet.waitFor({ state: "hidden" });
  await scopedUser.goto("/explore?unit=active_headcount");
  await button(
    await openControl(scopedUser, scopedStage, /^分组/, "选择分组维度"),
    "事业部（一级组织）",
  ).click();
  await controlPill(scopedStage, /^分组\s*事业部/).waitFor();
  await ensureTable(scopedCard);
  await scopedCard.locator('button[data-drilldown-cell="true"]').first().click();
  await drillSheet.locator("thead").getByText("员工姓名").waitFor();
  await scopedUser.keyboard.press("Escape");
  await drillSheet.waitFor({ state: "hidden" });

  // 6. Delete the temporary test pack cleanly (confirming member-binding warning).
  await admin.goto("/admin?tab=packs");
  await restrictedPackRow.hover();
  await restrictedPackRow
    .getByRole("button", { name: `权限包操作：${restrictedPackName}` })
    .click();
  await admin.getByRole("menuitem", { name: "删除", exact: true }).click();
  const deletePackAlert = admin.getByRole("alertdialog", {
    name: `删除「${restrictedPackName}」？`,
  });
  await deletePackAlert.getByText(/当前有 1 名成员绑定了该数据权限包/).waitFor();
  await button(deletePackAlert, "删除权限包").click();
  await deletePackAlert.waitFor({ state: "hidden" });
  await restrictedPackRow.waitFor({ state: "detached" });

  // 7. Broaden the viewer's grant while their original comparison stays open.
  await admin.goto("/admin?tab=users");
  await button(admin, "新建成员").click();
  const dialog = admin.getByRole("dialog", { name: "新建成员" });
  await dialog.getByLabel("姓名", { exact: true }).fill("验收成员");
  await dialog.getByLabel("邮箱", { exact: true }).fill(viewerEmail);
  await dialog.getByLabel(/初始密码/).fill(password);
  await dialog
    .getByRole("region", { name: "组织架构" })
    .getByText("产品与技术事业部", { exact: true })
    .click();
  await dialog.getByRole("checkbox", { name: /基础人事与敬业度/ }).click();
  await button(dialog, "创建成员").click();
  await dialog.waitFor({ state: "hidden" });
  await admin.getByText(viewerEmail).waitFor();

  await login(viewer, "/explore?unit=active_headcount", viewerEmail);
  const stage = viewer.getByRole("region", { name: "探索结果" });
  const kpi = readyCard(stage).locator('[data-stage="kpi"]');
  await kpi.getByText("1,078", { exact: true }).waitFor();
  await button(await addControl(viewer, stage, "对比", "选择对比方式"), "同比").click();
  const panel = stage.getByRole("region", { name: "归因拆解" });
  const openLevel = async () => {
    await button(readyCard(stage), "归因拆解").click();
    await panel.getByRole("button", { name: /^切换拆解维度/ }).click();
    await viewer.getByRole("menuitemradio", { name: "职级", exact: true }).click();
    await panel
      .locator('[data-slice="初级"]')
      .getByText(/→ 273$/)
      .first()
      .waitFor();
  };
  await openLevel();
  const originalUrl = viewer.url();
  await admin.getByRole("row").filter({ hasText: viewerEmail }).click();
  const permissions = admin.getByRole("dialog", { name: "验收成员", exact: true });
  await permissions.getByRole("radio", { name: "全部组织", exact: true }).click();
  await button(permissions, "保存权限").click();
  await permissions.waitFor({ state: "hidden" });
  const beforeConflict = errors.length;
  await Promise.all([
    viewer.waitForEvent("console", (message) => message.type() === "error"),
    button(panel, "只看这个群体，初级").click(),
  ]);
  const changed = "当前账号的组织权限已变化，请先重新查询主卡后再继续探索。";
  await stage.getByRole("alert").getByText(changed).waitFor();
  const reported = errors.splice(beforeConflict);
  assert.ok(
    reported.length > 0 && reported.every((entry) => /\b409\b/.test(entry)),
    String(reported),
  );
  assert.equal(viewer.url(), originalUrl);
  await button(stage, "关闭提示").click();
  await button(panel, "关闭归因拆解").click();
  await openLevel();
  await panel.getByText(changed).waitFor();
  assert.equal(
    await panel.getByRole("button", { name: /^只看这个群体|按此维度查看主卡/ }).count(),
    0,
  );
  assert.equal(
    await panel
      .locator('[data-slice="初级"]')
      .getByText(/→ 580$/)
      .count(),
    0,
  );
  await button(panel, "关闭归因拆解").click();
  await kpi.getByText("1,078", { exact: true }).waitFor();

  await viewer.goto(boardPath);
  await readyCard(viewer.getByRole("region", { name: "各组织在职人数" })).waitFor();
  await viewer.goto("/admin");
  await viewer.getByText("仅管理员可访问系统管理").waitFor();
  assert.equal(await viewer.locator('a[href="/admin"]').count(), 0);

  await admin.goto("/admin?tab=governance");
  await admin.getByRole("heading", { name: /^各数据源截至/ }).waitFor();
  await admin
    .getByRole("region", { name: "数据源" })
    .getByRole("row", { name: /员工月末快照/ })
    .waitFor();

  await admin.goto("/admin?tab=terms");
  await admin.getByText("月末在职人数").first().waitFor();

  // 8. Audit tab: verify access-pack lifecycle actions and accessed-sources detail on drilldown audit.
  await admin.goto("/admin?tab=audit");
  for (const packAction of ["删除数据权限包", "更新数据权限包", "新建数据权限包"]) {
    await admin.getByRole("row").filter({ hasText: packAction }).first().waitFor();
  }
  await admin.getByRole("combobox", { name: "成员" }).click();
  await admin.getByRole("option", { name: "受限验收成员", exact: true }).click();
  await admin.getByRole("combobox", { name: "动作" }).click();
  await admin.getByRole("option", { name: "查看实名明细", exact: true }).click();
  await (await latestRecordRead(admin)).click();
  const auditDetailSheet = admin.getByRole("dialog", { name: "查看实名明细", exact: true });
  await auditDetailSheet.waitFor();
  await auditDetailSheet.getByText("访问数据源", { exact: true }).waitFor();
  await auditDetailSheet.getByText("员工月末快照", { exact: true }).waitFor();
  await admin.keyboard.press("Escape");
  await auditDetailSheet.waitFor({ state: "hidden" });
  await admin.getByRole("button", { name: "清除筛选" }).click();

  await admin.getByRole("radio", { name: "概览", exact: true }).click();
  const actions = admin.getByRole("region", { name: "动作分布" });
  await actions.getByRole("row").nth(1).waitFor();
  // The ranking shows its first rows and the rest on request.
  const allActions = actions.getByRole("button", { name: /^显示全部/ });
  if (await allActions.count()) await allActions.click();
  await button(actions, "存为视图").click();
  // An action of the overview opens the entries narrowed to it.
  await admin.getByRole("combobox", { name: "动作" }).filter({ hasText: "存为视图" }).waitFor();
  await admin.getByRole("row").filter({ hasText: "存为视图" }).first().waitFor();

  const auditCsv = admin.waitForEvent("download");
  await button(admin, "导出 CSV").click();
  assert.match((await auditCsv).suggestedFilename(), /csv$/);
  await verifyCatalogNavigation(admin);
  await admin.goto("/admin?tab=users");
  const viewerRow = admin.getByRole("row").filter({ hasText: viewerEmail });
  await viewerRow.getByRole("button", { name: /成员操作/ }).click();
  await admin.getByRole("menuitem", { name: "停用账号" }).click();
  const banAlert = admin.getByRole("alertdialog");
  await banAlert.waitFor();
  await button(banAlert, "停用账号").click();
  await banAlert.waitFor({ state: "hidden" });
  await viewerRow.getByText("已停用").waitFor();

  await viewer.goto(boardPath);
  await viewer.waitForURL(/\/login\?redirect=/);
}

async function verifyPermissionConvergence(admin, zeroPackAdmin, report, errors) {
  // 1. SPA in-app cache invalidation without full page reload:
  //    render cached board tile -> navigate via sidebar to packs -> revoke headcount_plan ->
  //    navigate back via sidebar -> verify immediate authorization failure -> restore -> recover.
  await admin.goto(`/boards/${report.id}`);
  const gapTile = admin.getByRole("region", { name: "编制缺口（定稿）" });
  const healthTile = admin.getByRole("region", { name: "组织健康快照（定稿）" });
  await readyCard(gapTile).waitFor();
  await readyCard(healthTile).waitFor();
  await gapTile.getByText("637").first().waitFor();

  const spaSentinel = "spa-cache-invalidation-sentinel";
  await admin.evaluate((value) => {
    window.__spaSentinel = value;
  }, spaSentinel);
  const assertNoReload = async (step) => {
    assert.equal(
      await admin.evaluate(() => window.__spaSentinel),
      spaSentinel,
      `${step}: must remain in-app SPA navigation without full page reload`,
    );
  };

  await admin.locator('a[href="/admin"]').first().click();
  const adminTabs = admin.getByRole("region", { name: "系统管理模块" });
  await adminTabs.waitFor();
  await adminTabs.getByRole("link", { name: "数据权限包", exact: true }).click();
  await assertNoReload("navigating to /admin?tab=packs");

  const planPackRow = assetRow(admin, "编制计划");
  await planPackRow.waitFor();
  await planPackRow.click();
  const editPlanSheet = admin.getByRole("dialog", { name: "编辑「编制计划」" });
  await editPlanSheet.waitFor();
  await editPlanSheet.getByRole("checkbox", { name: /部门编制计划/ }).click();
  await button(editPlanSheet, "保存权限包").click();
  await editPlanSheet.waitFor({ state: "hidden" });
  await planPackRow.getByText("未配置数据表").waitFor();

  await admin.locator('a[href="/boards"]').first().click();
  const reportLink = admin.locator("main").getByRole("link", { name: report.title }).first();
  await reportLink.waitFor();
  await reportLink.click();
  const unavailableTile = admin.getByRole("region", { name: "不可用的视图" });
  await unavailableTile.getByText("这个视图已归档，或你没有查看权限").waitFor();
  await readyCard(healthTile).waitFor();
  await assertNoReload("returning to board after revoking pack source");
  assert.equal(
    await gapTile.count(),
    0,
    "Revoked board tile must not render stale cached card after SPA navigation",
  );
  assert.equal(
    await admin.getByText("637").count(),
    0,
    "Revoked board tile must not render stale cached values after SPA navigation",
  );

  await button(admin, "编辑").click();
  const draft = admin.getByLabel("内容（支持 Markdown）");
  await draft.locator(":scope > p").last().click();
  await admin.keyboard.press("ControlOrMeta+a");
  await admin.keyboard.press("Backspace");
  await admin.getByText("不可用的视图需在阅读页明确移出", { exact: true }).first().waitFor();
  await unavailableTile.waitFor();
  await readyCard(healthTile).waitFor();
  await button(admin, "完成").click();
  await button(admin, "编辑").waitFor();

  await admin.locator('a[href="/admin"]').first().click();
  await adminTabs.waitFor();
  await adminTabs.getByRole("link", { name: "数据权限包", exact: true }).click();
  await planPackRow.waitFor();
  await planPackRow.click();
  await editPlanSheet.waitFor();
  await editPlanSheet.getByRole("checkbox", { name: /部门编制计划/ }).click();
  await button(editPlanSheet, "全选当前列").click();
  await button(editPlanSheet, "保存权限包").click();
  await editPlanSheet.waitFor({ state: "hidden" });
  await planPackRow.getByText("1 张表 · 3 个字段").waitFor();

  await admin.locator('a[href="/boards"]').first().click();
  await reportLink.waitFor();
  await reportLink.click();
  await readyCard(gapTile).waitFor();
  await gapTile.getByText("637").first().waitFor();
  await assertNoReload("returning to board after restoring pack source");

  // 2. Zero-pack admin control plane: terms (with official metric linking), governance (— watermarks),
  //    and audit (server-resolved object & source titles) must work with zero access packs.
  await login(zeroPackAdmin, "/admin/terms", zeroPackAdminEmail);
  await zeroPackAdmin.getByText("月末在职人数").first().waitFor();

  const zeroTermName = "零包验收术语";
  await button(zeroPackAdmin, "新建术语").click();
  const createTermDialog = zeroPackAdmin.getByRole("dialog", { name: "新建术语", exact: true });
  await createTermDialog.waitFor();
  const headcountOption = createTermDialog.getByRole("checkbox", {
    name: "在职人数 官方指标",
    exact: true,
  });
  await headcountOption.waitFor();
  assert.equal(
    await createTermDialog.getByRole("checkbox", { name: /员工姓名/ }).count(),
    0,
    "PII columns must never appear in term member selector",
  );
  await createTermDialog.getByLabel("术语", { exact: true }).fill(zeroTermName);
  await createTermDialog
    .getByLabel("定义", { exact: true })
    .fill("验证零权限包管理员可维护业务术语并关联官方指标");
  await headcountOption.click();
  await button(createTermDialog, "创建术语").click();
  await createTermDialog.waitFor({ state: "hidden" });

  const zeroTermRow = assetRow(zeroPackAdmin, zeroTermName);
  await zeroTermRow.waitFor();
  await zeroTermRow.getByText("在职人数", { exact: true }).waitFor();

  await zeroTermRow.click();
  const editTermDialog = zeroPackAdmin.getByRole("dialog", {
    name: `编辑「${zeroTermName}」`,
    exact: true,
  });
  await editTermDialog.waitFor();
  await editTermDialog.getByLabel("定义", { exact: true }).fill("零包管理员已更新该术语定义");
  await button(editTermDialog, "保存").click();
  await editTermDialog.waitFor({ state: "hidden" });
  await zeroTermRow.getByText("零包管理员已更新该术语定义").waitFor();

  await rowAction(zeroPackAdmin, zeroTermRow, "归档");
  await zeroTermRow.waitFor({ state: "detached" });

  const zeroAdminTabs = zeroPackAdmin.getByRole("region", { name: "系统管理模块" });
  await zeroAdminTabs.getByRole("link", { name: "数据与发布", exact: true }).click();
  await zeroPackAdmin.getByRole("heading", { name: /^当前发布包含 7 个数据源$/ }).waitFor();
  const govSources = zeroPackAdmin.getByRole("region", { name: "数据源" });
  const snapshotGovRow = govSources.getByRole("row", { name: /员工月末快照/ });
  await snapshotGovRow.waitFor();
  await snapshotGovRow.getByRole("cell", { name: "按月", exact: true }).waitFor();
  const q12GovRow = govSources.getByRole("row", { name: /Q12 员工敬业度调研/ });
  await q12GovRow.waitFor();
  await q12GovRow.getByRole("cell", { name: "按波次", exact: true }).waitFor();
  const desktop = zeroPackAdmin.viewportSize();
  await zeroPackAdmin.setViewportSize({ width: 320, height: 760 });
  await govSources.getByRole("columnheader", { name: "数据粒度" }).waitFor({ state: "hidden" });
  assert.match(await snapshotGovRow.innerText(), /按月/);
  assert.match(await q12GovRow.innerText(), /按波次/);
  await zeroPackAdmin.setViewportSize(desktop);
  await snapshotGovRow.getByRole("cell", { name: "按月", exact: true }).waitFor();
  assert.doesNotMatch(await govSources.innerText(), /强匿名|少于 5 人隐藏/);
  const protections = button(govSources, "保护规则");
  await protections.click();
  const rules = zeroPackAdmin.getByRole("dialog", { name: "数据源保护规则" });
  await rules.getByText("强匿名，少于 5 人隐藏", { exact: true }).first().waitFor();
  await rules.getByText("Q12 员工敬业度调研", { exact: true }).waitFor();
  await zeroPackAdmin.keyboard.press("Escape");
  await rules.waitFor({ state: "hidden" });
  await protections.and(zeroPackAdmin.locator(":focus")).waitFor();
  const govRows = govSources.locator("tbody tr");
  assert.equal(await govRows.count(), 7);
  const zeroWatermarks = await govRows.locator("td:nth-child(3)").allInnerTexts();
  assert.deepEqual(
    zeroWatermarks.map((text) => text.trim()),
    Array(7).fill("—"),
    "Zero-pack admin must see '—' for every source watermark on /admin?tab=governance",
  );

  await zeroAdminTabs.getByRole("link", { name: "使用记录", exact: true }).click();
  await zeroPackAdmin.getByRole("combobox", { name: "成员" }).click();
  await zeroPackAdmin.getByRole("option", { name: "受限验收成员", exact: true }).click();
  await zeroPackAdmin.getByRole("combobox", { name: "动作" }).click();
  await zeroPackAdmin.getByRole("option", { name: "查看实名明细", exact: true }).click();
  const zeroAuditRow = await latestRecordRead(zeroPackAdmin);
  await zeroAuditRow.locator("td:nth-child(4)").getByText("在职人数", { exact: true }).waitFor();
  await zeroAuditRow.click();
  const zeroAuditSheet = zeroPackAdmin.getByRole("dialog", { name: "查看实名明细", exact: true });
  await zeroAuditSheet.waitFor();
  await zeroAuditSheet.getByText("在职人数", { exact: true }).waitFor();
  await zeroAuditSheet.getByText("访问数据源", { exact: true }).waitFor();
  await zeroAuditSheet.getByText("员工月末快照", { exact: true }).waitFor();
  await zeroPackAdmin.keyboard.press("Escape");
  await zeroAuditSheet.waitFor({ state: "hidden" });

  // 3. Pack editor unchanged-sources preservation & concurrent optimistic-lock 409 rejection.
  const lockPackName = "验收并发锁包";
  await admin.goto("/admin?tab=packs");
  await button(admin, "新建权限包").click();
  const createLockSheet = admin.getByRole("dialog", { name: "新建数据权限包", exact: true });
  await createLockSheet.waitFor();
  await createLockSheet.getByLabel("名称", { exact: true }).fill(lockPackName);
  await createLockSheet.getByLabel("说明（可选）", { exact: true }).fill("初始说明");
  await createLockSheet.getByRole("checkbox", { name: /员工月末快照/ }).click();
  await fieldLevel(createLockSheet, "部门", "仅汇总").click();
  await fieldLevel(createLockSheet, "全职当量", "仅汇总").click();
  await button(createLockSheet, "创建权限包").click();
  await createLockSheet.waitFor({ state: "hidden" });

  const adminLockRow = assetRow(admin, lockPackName);
  await adminLockRow.waitFor();
  await adminLockRow.getByText("1 张表 · 2 个字段").waitFor();

  // A description is searchable without taking a second line in the unfiltered list.
  const verifyPackDescription = async (page, row, description) => {
    const search = page.getByRole("searchbox", { name: "搜索数据权限包" });
    await search.fill(description);
    await row.getByText(description, { exact: true }).waitFor();
    await search.clear();
    await row.getByText(description, { exact: true }).waitFor({ state: "detached" });
    await row.waitFor();
  };

  // Edit ONLY description; configured source/column rules must remain completely intact.
  await adminLockRow.click();
  const adminLockSheet = admin.getByRole("dialog", { name: `编辑「${lockPackName}」` });
  await adminLockSheet.waitFor();
  await adminLockSheet.getByLabel("说明（可选）", { exact: true }).fill("仅修改说明保留源规则");
  await button(adminLockSheet, "保存权限包").click();
  await adminLockSheet.waitFor({ state: "hidden" });
  await verifyPackDescription(admin, adminLockRow, "仅修改说明保留源规则");
  await adminLockRow.getByText("1 张表 · 2 个字段").waitFor();

  await adminLockRow.click();
  await adminLockSheet.waitFor();
  assert.equal(
    await adminLockSheet.getByRole("checkbox", { name: /员工月末快照/ }).isChecked(),
    true,
  );
  assert.equal(await fieldLevel(adminLockSheet, "部门", "仅汇总").isChecked(), true);
  assert.equal(await fieldLevel(adminLockSheet, "全职当量", "仅汇总").isChecked(), true);
  await button(adminLockSheet, "取消").click();
  await adminLockSheet.waitFor({ state: "hidden" });

  // Concurrent stale-revision update across two admin contexts -> 409 preserves first edit.
  await zeroPackAdmin.goto("/admin?tab=packs");
  const zeroLockRow = assetRow(zeroPackAdmin, lockPackName);
  await zeroLockRow.waitFor();
  await verifyPackDescription(zeroPackAdmin, zeroLockRow, "仅修改说明保留源规则");

  await adminLockRow.click();
  await adminLockSheet.waitFor();
  await zeroLockRow.click();
  const zeroLockSheet = zeroPackAdmin.getByRole("dialog", { name: `编辑「${lockPackName}」` });
  await zeroLockSheet.waitFor();

  await adminLockSheet.getByLabel("说明（可选）", { exact: true }).fill("管理员一提交的说明");
  await button(adminLockSheet, "保存权限包").click();
  await adminLockSheet.waitFor({ state: "hidden" });
  await verifyPackDescription(admin, adminLockRow, "管理员一提交的说明");

  await zeroLockSheet.getByLabel("说明（可选）", { exact: true }).fill("管理员二并发过期的说明");
  const conflictBefore = errors.length;
  await Promise.all([
    zeroPackAdmin.waitForEvent("console", (message) => message.type() === "error"),
    button(zeroLockSheet, "保存权限包").click(),
  ]);
  await zeroLockSheet.getByText("数据权限包已被其他人修改，请刷新后重试").waitFor();
  const conflictErrors = errors.splice(conflictBefore);
  assert.ok(
    conflictErrors.length > 0 && conflictErrors.every((entry) => /\b409\b/.test(entry)),
    `Expected only 409 conflict errors on stale-revision save, got: ${conflictErrors}`,
  );
  await button(zeroLockSheet, "取消").click();
  await zeroLockSheet.waitFor({ state: "hidden" });
  await verifyPackDescription(zeroPackAdmin, zeroLockRow, "管理员一提交的说明");
  await zeroLockRow.getByText("1 张表 · 2 个字段").waitFor();
  assert.equal(
    await zeroPackAdmin.getByText("管理员二并发过期的说明").count(),
    0,
    "Stale 409 update must not overwrite the first committed edit",
  );

  // Clean up temporary concurrency test pack.
  await adminLockRow.hover();
  await adminLockRow.getByRole("button", { name: `权限包操作：${lockPackName}` }).click();
  await admin.getByRole("menuitem", { name: "删除", exact: true }).click();
  const deleteLockAlert = admin.getByRole("alertdialog", { name: `删除「${lockPackName}」？` });
  await button(deleteLockAlert, "删除权限包").click();
  await deleteLockAlert.waitFor({ state: "hidden" });
  await adminLockRow.waitFor({ state: "detached" });
}

async function mcpClient(baseURL, apiKey) {
  let id = 0;
  const mcpCall = async (method, params = {}) => {
    const res = await fetch(`${baseURL}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
    });
    assert.equal(res.status, 200, `MCP ${method} failed with ${res.status}`);
    const text = await res.text();
    const line = text.split("\n").find((l) => l.startsWith("data: "));
    return JSON.parse(line ? line.slice(6) : text);
  };

  const { result } = await mcpCall("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "acceptance", version: "1.0.0" },
  });
  assert.equal(result.serverInfo.name, "pa-studio");
  assert.equal(result.serverInfo.title, "PA Studio");
  assert.deepEqual(result.serverInfo.icons, [
    { src: `${baseURL}/icon-192.png`, mimeType: "image/png", sizes: ["192x192"] },
  ]);

  return mcpCall;
}

// Measure actual glyphs, since a matching font declaration can fall back to a different face.
function clockAppearance(scope) {
  return controlPill(scope, /^观察时点/).evaluate(async (control) => {
    await document.fonts.ready;
    const style = getComputedStyle(control);
    const canvas = document.createElement("canvas").getContext("2d");
    canvas.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    return {
      digits: canvas.measureText("2026-12-31  1,234.56%").width,
      height: style.height,
      radius: style.borderRadius,
      shape: style.getPropertyValue("corner-shape"),
      motion: style.transitionDuration,
    };
  });
}

async function assertIconToolbar(widget) {
  const toolbar = widget.getByRole("toolbar", { name: "卡片操作" });
  const keys = await toolbar.getByRole("button").evaluateAll((buttons) =>
    buttons.map((el) => {
      // Ignore the accessible caption naming the current chart type.
      const clone = el.cloneNode(true);
      for (const label of clone.querySelectorAll(".sr-only")) label.remove();
      return {
        name: el.getAttribute("aria-label"),
        icon: !!el.querySelector("svg"),
        text: clone.textContent.trim(),
        nativeTitle: el.title,
        tab: el.tabIndex,
      };
    }),
  );
  assert.ok(keys.every((key) => key.name && key.icon && !key.text && !key.nativeTitle));
  assert.equal(keys.filter((key) => key.tab === 0).length, 1);
}

async function verifyFailedAttributionEdit(page, widget, trigger) {
  const beforeEdit = await page.evaluate(() => {
    window.__holdEdit = true;
    window.__rejectEdit = null;
    return window.__widgetContexts;
  });
  await trigger.click();
  await trigger.and(widget.locator('[aria-disabled="true"]:focus')).waitFor();
  await page.waitForFunction(() => !!window.__rejectEdit);
  await page.evaluate(() => window.__rejectEdit());
  const alert = widget.getByRole("alert");
  await alert.waitFor();
  await trigger.and(widget.locator(":focus:not([aria-disabled])")).waitFor();
  assert.ok(
    await alert.evaluate((el) => {
      const box = el.getBoundingClientRect();
      return box.top >= 0 && box.bottom <= innerHeight;
    }),
    "The failure stays visible even from the last row of a long breakdown",
  );
  assert.deepEqual(await page.evaluate(() => window.__widgetContexts), beforeEdit);
  await button(widget, "关闭提示").click();
}

async function assertEditorLayout(editor) {
  await editor.locator(".pa-picker-footer").waitFor();
  const layout = await editor.evaluate((el) => {
    const area = el.getBoundingClientRect();
    const footer = el.querySelector(".pa-picker-footer").getBoundingClientRect();
    const scrolls = (node) =>
      /auto|scroll/.test(getComputedStyle(node).overflowY) &&
      node.scrollHeight > node.clientHeight + 1;
    return {
      name: el.getAttribute("aria-label"),
      bounded:
        area.width <= 512 && area.height <= 416 && area.top >= -1 && area.bottom <= innerHeight + 1,
      actionsVisible: footer.top >= area.top && footer.bottom <= area.bottom + 1,
      nestedScrolls: [...el.querySelectorAll("*")].filter(scrolls).length,
      scrolls: scrolls(el),
    };
  });
  assert.ok(layout.bounded && layout.actionsVisible, JSON.stringify(layout));
  assert.equal(layout.nestedScrolls, 0, layout.name);
  return layout;
}

async function verifyWidgetLayout(page, widget, queryCard) {
  const frame = page.locator('iframe[title="crystal"]');
  // Inline hosts resize the conversation to follow the document's natural height.
  await frame.evaluate((el) => {
    el.style.width = "360px";
  });
  await queryCard({ group_by: [], presentation: { default_view: "kpi" } });
  await widget.locator('[data-stage="kpi"]').waitFor();
  const height = await widget.locator("body").evaluate(async (el) => {
    await document.fonts.ready;
    return el.offsetHeight;
  });
  await frame.evaluate((el, h) => {
    el.style.height = `${h}px`;
  }, height);
  const toolbar = widget.getByRole("toolbar", { name: "卡片操作" });
  await assertIconToolbar(widget);
  await button(toolbar, "调整查询").press("ArrowRight");
  const more = button(toolbar, "更多操作");
  await more.and(widget.locator(":focus")).waitFor();
  await more.press("Enter");
  const menu = widget.getByRole("menu", { name: "更多操作" });
  await waitForOverlay(menu);
  await more.and(widget.locator("[data-popup-open]")).waitFor();
  assert.notEqual(
    await more.evaluate((el) => getComputedStyle(el).backgroundColor),
    "rgba(0, 0, 0, 0)",
  );
  assert.equal(await menu.evaluate(() => document.body.offsetHeight), height);
  assert.ok(await menu.evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight));
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden" });

  await frame.evaluate((el) => {
    el.style.width = "280px";
  });
  await more.and(widget.locator(":focus")).press("ArrowRight");
  await button(toolbar, "全屏").and(widget.locator(":focus")).press("Enter");
  // An acknowledgement of the mode change can precede the host's actual resize.
  await frame.evaluate((el) => {
    el.style.width = "960px";
  });
  await button(toolbar, "退出全屏").press("Enter");
  await button(toolbar, "全屏").and(widget.locator(":focus")).waitFor();
  await frame.evaluate((el) => {
    el.style.width = "280px";
  });
  await button(toolbar, "全屏").and(widget.locator(":focus")).waitFor();
  assert.ok(await toolbar.evaluate((el) => el.getBoundingClientRect().right <= innerWidth));

  const limit = (width, maxHeight, displayMode = "inline") =>
    frame.evaluate(
      (el, { dims, displayMode }) => {
        el.style.width = `${dims.width}px`;
        el.style.height = `${dims.maxHeight}px`;
        el.contentWindow.postMessage(
          {
            jsonrpc: "2.0",
            method: "ui/notifications/host-context-changed",
            params: { containerDimensions: dims, displayMode },
          },
          location.origin,
        );
      },
      { dims: { width, maxHeight }, displayMode },
    );
  await limit(360, 220);
  const settings = button(toolbar, "调整查询");
  await settings.click();
  const picker = widget.getByRole("dialog", { name: "调整查询" });
  const clock = button(picker, "观察时点");
  await clock.click();
  const editor = widget.getByRole("dialog", { name: "选择观察时点" });
  const back = button(editor, "返回调整查询");
  await back.and(widget.locator(":focus")).waitFor();
  assert.ok(
    await editor.evaluate((el) => {
      const scrolls = [el, ...el.querySelectorAll("*")].filter(
        (node) =>
          /auto|scroll/.test(getComputedStyle(node).overflowY) &&
          node.scrollHeight > node.clientHeight + 1,
      );
      return el.clientHeight >= innerHeight - 2 && scrolls.length <= 1;
    }),
    "A constrained editor should get the frame with at most one scroll area",
  );
  await back.click();
  await clock.and(widget.locator(":focus")).waitFor();
  await button(picker, "筛选").click();
  const filter = widget.getByRole("dialog", { name: "添加筛选" });
  await button(filter, "工作地点").click();
  await button(filter, "上海").waitFor();
  assert.ok((await assertEditorLayout(filter)).scrolls);
  const shanghai = button(filter, "上海");
  await shanghai.click();
  const beforeResize = await page.evaluate(() => [
    window.__widgetContexts,
    window.__widgetToolCalls,
  ]);
  for (const [width, height, mode] of [
    [960, 740, "fullscreen"],
    [720, 320, "fullscreen"],
    [360, 220, "inline"],
  ]) {
    await limit(width, height, mode);
    await widget
      .locator(mode === "inline" ? ".widget-inline" : "[data-editor-frame]:not(.widget-inline)")
      .waitFor();
    await shanghai.and(widget.locator('[aria-pressed="true"]:focus')).waitFor();
    await assertEditorLayout(filter);
  }
  assert.deepEqual(
    await page.evaluate(() => [window.__widgetContexts, window.__widgetToolCalls]),
    beforeResize,
  );
  await button(filter, "应用筛选").click();
  await widget.locator('[data-filter-chip="work_location"]').waitFor();
  await settings.and(widget.locator(":focus")).waitFor();
  await limit(720, 320, "fullscreen");
  await widget.locator("[data-editor-frame]:not(.widget-inline)").waitFor();
  await settings.click();
  for (const [name, title] of [
    ["分组", "选择分组维度"],
    ["指标", "增减指标"],
  ]) {
    await button(picker, name).click();
    const detail = widget.getByRole("dialog", { name: title });
    if (name === "分组") await button(detail, "交叉分组").click();
    await assertEditorLayout(detail);
    await button(detail, "返回调整查询").click();
    await button(picker, name).and(widget.locator(":focus")).waitFor();
  }
  await page.keyboard.press("Escape");
  await settings.and(widget.locator(":focus")).waitFor();
  await limit(800, 420);
  const kpi = widget.locator('.widget-limited [data-stage="kpi"]');
  assert.notEqual(await kpi.evaluate((el) => getComputedStyle(el).textAlign), "center");
  await queryCard({
    group_by: [],
    clock: "last_6_months",
    presentation: { default_view: "chart" },
  });
  const plot = widget.locator('[data-slot="chart-canvas"]');
  await plot.locator("svg").waitFor();
  assert.ok(
    await plot.evaluate((el) => {
      const readings = el.parentElement.querySelector('[data-slot="chart-readings"]');
      return el.clientHeight >= 112 && readings?.getBoundingClientRect().bottom <= innerHeight;
    }),
    "The plot and period controls must fit inside the capped preview",
  );

  const base = await queryCard({
    group_by: ["department_name", "job_level_band"],
    compare_to: "mom",
    presentation: { default_view: "table" },
  });
  const table = widget.getByRole("region", { name: "结果表格" });
  await table.locator("tbody tr").first().waitFor();
  const position = await table.evaluate((el) => {
    const face = getComputedStyle(el.closest("article")).backgroundColor;
    for (const cell of [el.querySelector("th"), el.querySelector("td")])
      if (getComputedStyle(cell).backgroundColor !== face)
        throw new Error("Table surface differs from its card");
    for (let p = el.parentElement; p; p = p.parentElement) {
      if (/auto|scroll/.test(getComputedStyle(p).overflowY) && p.scrollHeight > p.clientHeight + 1)
        throw new Error(`Nested scroll inside ${p.tagName}`);
    }
    el.scrollTop = 120;
    return el.scrollTop;
  });
  assert.ok(position > 0);
  await assertIconToolbar(widget);
  const explain = button(widget, "归因拆解");
  await explain.click();
  await widget.locator("[data-breakdown]").waitFor();
  assert.equal(await button(widget, "收起归因").count(), 0);
  await button(widget, "返回主卡").and(widget.locator(":focus")).press("Enter");
  await page.waitForFunction((id) => {
    const ref = window.__widgetContexts.at(-1)?.structuredContent;
    return ref?.run_id === id && !ref.attribution;
  }, base.payload.run_id);
  await explain.and(widget.locator(":focus")).waitFor();
  await assertIconToolbar(widget);
  await page.keyboard.press("ArrowLeft");
  await settings.and(widget.locator(":focus")).waitFor();
  assert.equal(await table.evaluate((el) => el.scrollTop), position);
  await limit(360, 420);
  await settings.and(widget.locator(":focus")).press("ArrowRight");
  await explain.and(widget.locator(":focus")).press("Enter");
  await widget.locator("[data-breakdown]").waitFor();
  const goBack = button(widget, "返回主卡");
  await goBack.and(widget.locator(":focus")).waitFor();
  await page.waitForFunction(() => !!window.__widgetContexts.at(-1)?.structuredContent.attribution);
  await limit(360, 220);
  await verifyFailedAttributionEdit(
    page,
    widget,
    widget.getByRole("button", { name: /只看这个群体/ }).last(),
  );
  await limit(360, 420);
  await page.evaluate(() => {
    window.__rejectNextContext = true;
  });
  await goBack.press("Enter");
  await explain.and(widget.locator(":focus")).waitFor();
  await assertIconToolbar(widget);
  const sync = widget.getByRole("status").filter({ hasText: "未能确认对话同步" });
  await sync.waitFor();
  const copyReference = button(widget, "复制当前结果引用");
  await copyReference.waitFor();
  await limit(360, 230);
  assert.ok(await sync.evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight));

  // If the header and pinned rows no longer fit, the entire table must be reachable.
  const waitForScrollOwner = (wholeCard) =>
    page.waitForFunction((whole) => {
      const doc = document.querySelector('iframe[title="crystal"]').contentDocument;
      const pane = doc.querySelector('[data-stage="table"]');
      const card = pane.closest("article");
      const scrolls = (el) => el.clientHeight > 0 && el.scrollHeight > el.clientHeight + 1;
      return scrolls(card) === whole && scrolls(pane) !== whole && pane.clientHeight > 0;
    }, wholeCard);
  await limit(360, 230);
  await waitForScrollOwner(true);
  await limit(800, 420);
  await waitForScrollOwner(false);
  // A lost acknowledgement outlives transient action receipts, even when the table scrolls.
  await widget.locator("body").evaluate(() => new Promise((resolve) => setTimeout(resolve, 4100)));
  await sync.waitFor();
  await copyReference.click();
  await widget
    .getByText(/已复制当前结果引用|复制失败，请检查剪贴板权限/)
    .waitFor({ state: "attached" });
  await sync.waitFor();
}

async function verifyMcpAndWidget(page, baseURL, mcpCall) {
  const anonymous = await fetch(`${baseURL}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  assert.equal(anonymous.status, 401);
  assert.match(anonymous.headers.get("www-authenticate") ?? "", /resource_metadata/);

  const { tools } = (await mcpCall("tools/list")).result;
  const visibility = (tool) => tool._meta?.ui?.visibility ?? ["model"];
  assert.equal(
    tools.some((t) => t.name === "inspect_records"),
    false,
    "inspect_records must NOT be exposed on /mcp",
  );
  assert.deepEqual(
    tools
      .filter((t) => visibility(t).includes("model"))
      .map((t) => t.name)
      .sort(),
    MODEL_TOOLS,
  );
  assert.deepEqual(
    tools
      .filter((t) => visibility(t).includes("app"))
      .map((t) => t.name)
      .sort(),
    APP_TOOLS,
  );

  const schema = tools.find((t) => t.name === "rerun_card").inputSchema;
  for (const key of ["compare_to", "sort", "limit"]) assert.ok(schema.properties[key]);
  const analyzed = await mcpCall("tools/call", {
    name: "query",
    arguments: {
      metrics: [{ unit_id: "active_headcount" }],
      group_by: ["organization_name"],
      clock: { kind: "latest" },
      compare_to: "mom",
    },
  });
  assert.equal(analyzed.result.structuredContent.trust_badge, "certified");
  const runId = analyzed.result.structuredContent?.run_id;
  assert.ok(runId, `MCP query should return run_id: ${JSON.stringify(analyzed).slice(0, 600)}`);

  // Calling removed inspect_records must be rejected.
  const inspectAttempt = await mcpCall("tools/call", {
    name: "inspect_records",
    arguments: { run_id: runId, measure: "headcount", row: 0 },
  });
  assert.ok(
    inspectAttempt.error || inspectAttempt.result?.isError === true,
    "inspect_records call on /mcp must be rejected",
  );

  const shown = analyzed;
  const silent = await mcpCall("tools/call", {
    name: "query",
    arguments: { from: runId, present: false },
  });
  assert.deepEqual(silent.result._meta, { suppressed_card: true });
  const comparison = shown.result._meta.payload.comparison;
  assert.equal(comparison.kind, "mom");
  assert.ok(comparison.deltas.length);
  // A model reads each difference beside its row, not in a list of its own.
  const read = silent.result.structuredContent;
  assert.equal("deltas" in read.comparison, false);
  assert.equal(read.comparison.reference_run_id, comparison.reference_run_id);
  const [delta] = comparison.deltas;
  assert.equal(read.rows[0][`${delta.measure_key}__reference`], delta.reference_value);
  assert.equal(read.rows[0][`${delta.measure_key}__delta`], delta.diff);
  assert.equal(read.truncated, false);
  assert.equal(read.console_url, `${baseURL}/explore?run=${runId}`);
  const widgetToken = shown.result._meta?.widget_token;
  assert.equal(shown.result._meta.payload.run_id, runId);
  assert.ok(
    typeof widgetToken === "string" && widgetToken.length > 0,
    "query must deliver _meta.widget_token",
  );
  assert.equal("hybrid_unit" in shown.result._meta.payload, false);
  assert.ok(!JSON.stringify(shown.result.content).includes("hybrid_unit"));
  assert.ok(
    !JSON.stringify(shown.result.structuredContent).includes(widgetToken) &&
      !JSON.stringify(shown.result.content).includes(widgetToken),
    "widget_token must never leak into structuredContent or content text",
  );

  // App tools without widget_token must be rejected with isError: true.
  const exportNoToken = await mcpCall("tools/call", {
    name: "export_csv",
    arguments: { run_id: runId },
  });
  assert.equal(exportNoToken.result?.isError, true, "export_csv without widget_token must fail");
  assert.match(exportNoToken.result.content[0].text, /create_export/);

  // A model with a shell gets a link that needs no session, works once and survives a probe.
  const ticket = (
    await mcpCall("tools/call", { name: "create_export", arguments: { run_id: runId } })
  ).result.structuredContent;
  assert.ok(ticket.download_url.startsWith(`${baseURL}/api/exports/`));
  const probe = await fetch(ticket.download_url, { method: "HEAD", redirect: "manual" });
  assert.equal(probe.status, 405);
  const prefetch = await fetch(ticket.download_url, { headers: { "Sec-Purpose": "prefetch" } });
  assert.equal(prefetch.status, 403);
  const file = await fetch(ticket.download_url, { redirect: "manual" });
  assert.equal(file.status, 200);
  assert.equal(file.headers.get("cache-control"), "no-store");
  assert.equal(file.headers.get("x-robots-tag"), "noindex");
  assert.match(file.headers.get("content-disposition"), /^attachment; .*filename\*=UTF-8''/);
  const [header] = (await file.text()).split("\r\n");
  assert.equal(header, ticket.columns.map((c) => c.title).join(","));
  assert.equal((await fetch(ticket.download_url, { redirect: "manual" })).status, 404);

  const rerunNoToken = await mcpCall("tools/call", {
    name: "rerun_card",
    arguments: { run_id: runId, clock: { kind: "point", at: "2026-10" } },
  });
  assert.equal(rerunNoToken.result?.isError, true, "rerun_card without widget_token must fail");

  // App tools WITH valid widget_token succeed; rerun_card mints a fresh token for the new run_id.
  const exported = await mcpCall("tools/call", {
    name: "export_csv",
    arguments: { run_id: runId, widget_token: widgetToken },
  });
  assert.ok(
    !exported.result.isError,
    `export_csv with widget_token failed: ${JSON.stringify(exported)}`,
  );
  assert.match(exported.result.structuredContent.filename, /\.csv$/);

  const rerun = await mcpCall("tools/call", {
    name: "rerun_card",
    arguments: {
      run_id: runId,
      clock: { kind: "point", at: "2026-10" },
      group_by: ["job_level_band"],
      widget_token: widgetToken,
    },
  });
  assert.ok(!rerun.result.isError, `rerun_card with widget_token failed: ${JSON.stringify(rerun)}`);
  assert.deepEqual(rerun.result._meta.payload.view_spec.group_by, ["job_level_band"]);
  const rerunId = rerun.result._meta?.payload?.run_id;
  const rerunToken = rerun.result._meta?.widget_token;
  assert.ok(rerunId && rerunId !== runId, "rerun_card must produce a new run_id");
  assert.ok(
    typeof rerunToken === "string" && rerunToken.length > 0 && rerunToken !== widgetToken,
    "rerun_card must mint a fresh _meta.widget_token bound to the new run_id",
  );

  // Unified first-class metric model over /mcp: reject legacy top-level recipe / id alias,
  // compose official + inline aggregate shorthand in one step (0 define_metric), resolve omitted
  // grouping independently of column order, keep local_units off personal catalog on
  // save_view, and reject reserved local_ ids in certify_metric.
  for (const legacyArgs of [
    { recipe: derivedRecipe, clock: { kind: "latest" } },
    { metrics: [{ id: "active_headcount" }], clock: { kind: "latest" } },
  ]) {
    const legacy = await mcpCall("tools/call", { name: "query", arguments: legacyArgs });
    assert.ok(
      legacy.error || legacy.result?.isError === true,
      `Legacy query shape must be rejected: ${JSON.stringify(legacyArgs)}`,
    );
  }
  const shanghaiAggregate = {
    title: "上海在职人数简写",
    source: "employee_snapshot",
    time: "at(clock)",
    where: "work_location = '上海'",
    measures: {
      shanghai_headcount: {
        op: "count_distinct",
        column: "employee_id",
        title: "上海在职人数",
        quantity: "stock",
      },
    },
  };
  for (const metrics of [
    ["active_headcount", { aggregate: shanghaiAggregate }],
    [{ aggregate: shanghaiAggregate }, "active_headcount"],
  ]) {
    const overall = await mcpCall("tools/call", {
      name: "query",
      arguments: { metrics, clock: { kind: "latest" }, present: false },
    });
    assert.ok(!overall.result.isError, JSON.stringify(overall.result.content));
    assert.deepEqual(overall.result.structuredContent.group_by, []);
    assert.equal(overall.result.structuredContent.rows.length, 1);
    assert.equal(overall.result.structuredContent.rows[0].active_headcount, 2246);
  }
  const mixAB = await mcpCall("tools/call", {
    name: "query",
    arguments: {
      metrics: ["active_headcount", { aggregate: shanghaiAggregate }],
      group_by: ["organization_name"],
      clock: { kind: "latest" },
      present: false,
    },
  });
  const mixBA = await mcpCall("tools/call", {
    name: "query",
    arguments: {
      metrics: [{ aggregate: shanghaiAggregate }, "active_headcount"],
      group_by: ["organization_name"],
      clock: { kind: "latest" },
      present: false,
    },
  });
  assert.ok(!mixAB.result.isError, JSON.stringify(mixAB));
  assert.ok(!mixBA.result.isError, JSON.stringify(mixBA));
  const byOrg = (rows) =>
    [...rows]
      .sort((a, b) => String(a.organization_name).localeCompare(String(b.organization_name)))
      .map((r) => ({
        organization_name: r.organization_name,
        active_headcount: r.active_headcount,
        shanghai_headcount: r.shanghai_headcount,
      }));
  const rowsAB = byOrg(mixAB.result.structuredContent.rows);
  const rowsBA = byOrg(mixBA.result.structuredContent.rows);
  assert.ok(rowsAB.length > 0 && rowsAB.some((r) => r.shanghai_headcount > 0));
  assert.deepEqual(rowsAB, rowsBA, "Swapping metric column order must not alter composed results");
  for (const row of rowsAB) {
    assert.ok(
      row.shanghai_headcount <= row.active_headcount,
      `Shanghai headcount must not exceed total headcount: ${JSON.stringify(row)}`,
    );
  }
  const savedMix = await mcpCall("tools/call", {
    name: "save_view",
    arguments: {
      run_id: mixAB.result.structuredContent.run_id,
      intent: "live",
      title: "MCP混查临时视图",
    },
  });
  assert.ok(!savedMix.result.isError, JSON.stringify(savedMix));
  const savedMixViewId = savedMix.result.structuredContent.view_id;
  const catalogAfterMix = await mcpCall("tools/call", { name: "catalog", arguments: {} });
  assert.equal(
    JSON.stringify(catalogAfterMix.result.structuredContent).includes("上海在职人数简写"),
    false,
    "save_view on a local aggregate query must not register a personal metric",
  );
  const replayedMix = await mcpCall("tools/call", {
    name: "query",
    arguments: { from: savedMixViewId, present: false },
  });
  assert.ok(!replayedMix.result.isError, JSON.stringify(replayedMix));
  assert.deepEqual(byOrg(replayedMix.result.structuredContent.rows), rowsAB);
  const archivedMix = await mcpCall("tools/call", {
    name: "save_view",
    arguments: { action: "archive", view_id: savedMixViewId },
  });
  assert.ok(!archivedMix.result.isError, JSON.stringify(archivedMix));

  for (const badCertify of [
    { metric_id: "local_1234abcd", id: "shanghai_mcp_official", version: "1" },
    { metric_id: "active_headcount", id: "local_1234abcd", version: "1" },
  ]) {
    const rejected = await mcpCall("tools/call", {
      name: "certify_metric",
      arguments: badCertify,
    });
    assert.ok(
      rejected.error || rejected.result?.isError === true,
      `certify_metric must reject reserved local_ identifier: ${JSON.stringify(badCertify)}`,
    );
  }

  const resource = await mcpCall("resources/read", { uri: "ui://pa-studio/crystal.html" });
  assert.match(resource.result.contents[0].text, /<!doctype html>/i);

  // Verify the built MCP widget uses a navigation request for records and _meta.widget_token for aggregate operations.
  const crystalHtml = resource.result.contents[0].text;
  assert.equal(
    crystalHtml,
    await readFile(new URL("../web/dist/widget/crystal.html", import.meta.url), "utf8"),
    "An external host must receive the widget as it was built",
  );
  await page.route("**/test-widget-host", (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html><main></main>" }),
  );
  await page.route("**/widget/crystal.html", (route) =>
    route.fulfill({ contentType: "text/html", body: crystalHtml }),
  );
  await page.goto("/test-widget-host");
  const reruns = [];
  await page.exposeFunction("callWidgetTool", async (name, args) => {
    const { result } = await mcpCall("tools/call", { name, arguments: args });
    if (name === "rerun_card")
      reruns.push({
        args,
        meta: result._meta,
        failure: result.isError && JSON.parse(result.content[0].text),
      });
    return result;
  });
  await page.evaluate(
    ({ meta, exportedMeta }) => {
      window.__widgetToolCalls = [];
      window.__widgetContexts = [];
      window.__widgetMessages = [];
      window.__widgetHandshake = [];
      const frame = document.createElement("iframe");
      frame.title = "crystal";
      frame.style.width = "720px";
      frame.style.height = "560px";
      addEventListener("message", async (e) => {
        if (e.source !== frame.contentWindow || e.origin !== location.origin) return;
        const send = (msg) => e.source.postMessage({ jsonrpc: "2.0", ...msg }, e.origin);
        if (/^ui\/(initialize|notifications\/initialized)$/.test(e.data.method))
          window.__widgetHandshake.push(e.data);
        if (e.data.method === "ui/initialize") {
          send({
            id: e.data.id,
            result: {
              protocolVersion: e.data.params.protocolVersion,
              hostInfo: { name: "Acceptance", version: "1" },
              hostCapabilities: {
                openLinks: {},
                serverTools: {},
                updateModelContext: { structuredContent: {} },
              },
              hostContext: {
                theme: "light",
                displayMode: "inline",
                availableDisplayModes: ["inline", "fullscreen"],
              },
            },
          });
        } else if (e.data.method === "ui/update-model-context") {
          if (window.__rejectNextContext) {
            window.__rejectNextContext = false;
            send({ id: e.data.id, error: { code: -32603, message: "Context unavailable" } });
            return;
          }
          window.__widgetContexts.push(e.data.params);
          send({ id: e.data.id, result: {} });
        } else if (e.data.method === "ui/message") {
          window.__widgetMessages.push(e.data.params);
          send({ id: e.data.id, result: {} });
        } else if (e.data.method === "ui/open-link") {
          window.__recordLink = e.data.params.url;
          send({ id: e.data.id, result: {} });
        } else if (e.data.method === "ui/request-display-mode") {
          send({ id: e.data.id, result: { mode: e.data.params.mode } });
        } else if (e.data.method === "ui/notifications/initialized") {
          send({ method: "ui/notifications/tool-result", params: { content: [], _meta: meta } });
        } else if (e.data.method === "tools/call") {
          window.__widgetToolCalls.push(e.data.params);
          const { name, arguments: args } = e.data.params;
          if (name === "rerun_card" && window.__holdEdit) {
            window.__rejectEdit = () => {
              window.__holdEdit = false;
              send({
                id: e.data.id,
                result: { content: [{ type: "text", text: "重算失败" }], isError: true },
              });
            };
            return;
          }
          send({
            id: e.data.id,
            result:
              name === "export_csv"
                ? { content: [], _meta: exportedMeta }
                : await window.callWidgetTool(name, args),
          });
        }
      });
      frame.src = "/widget/crystal.html";
      document.body.append(frame);
    },
    { meta: shown.result._meta, exportedMeta: exported.result._meta },
  );
  const widget = page.frameLocator('iframe[title="crystal"]');
  const widgetCard = readyCard(widget);
  await widget.getByRole("heading", { name: "在职人数", exact: true }).waitFor();
  // The MCP App handshake: the widget introduces itself, and shows a card only once both agreed.
  const handshake = await page.evaluate(() => window.__widgetHandshake);
  assert.deepEqual(
    handshake.map(({ jsonrpc, method }) => [jsonrpc, method]),
    [
      ["2.0", "ui/initialize"],
      ["2.0", "ui/notifications/initialized"],
    ],
  );
  const { protocolVersion, appInfo, appCapabilities } = handshake[0].params;
  assert.match(protocolVersion, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(appInfo.name && appInfo.version, JSON.stringify(appInfo));
  assert.deepEqual(appCapabilities.availableDisplayModes, ["inline", "fullscreen"]);
  await widget.locator('article[aria-busy="false"][data-trust="certified"]').waitFor();
  await selectDisplay(widget, widgetCard, "表格");
  await widget.locator("tbody tr").first().waitFor();
  await widget.locator('[data-stage="table"] [data-delta]').first().waitFor();
  await widget
    .locator("thead")
    .getByRole("button", { name: / 差值」排序当前结果$/ })
    .first()
    .click();
  await widget.locator('thead th[aria-sort="descending"]').first().waitFor();
  assert.equal(await widget.locator("[data-comparison] table").count(), 0);
  await widget.locator('button[data-drilldown-cell="true"]').first().click();
  await page.waitForFunction(() => window.__recordLink);
  const recordLink = new URL(await page.evaluate(() => window.__recordLink));
  assert.equal(recordLink.origin, new URL(page.url()).origin);
  assert.equal(recordLink.pathname, "/explore");
  assert.equal(recordLink.searchParams.get("run"), shown.result._meta.payload.run_id);
  assert.deepEqual([...recordLink.searchParams.keys()].sort(), ["records", "run"]);
  assert.equal(JSON.parse(recordLink.searchParams.get("records"))[0].kind, "people");
  assert.equal(await page.evaluate(() => window.__widgetToolCalls.length), 0);
  const contexts = () => page.evaluate(() => window.__widgetContexts);
  assert.deepEqual(
    await contexts(),
    [],
    "Reading a delivered result must leave the conversation alone",
  );
  const records = await page.context().newPage();
  await records.goto(recordLink.href);
  const details = records.getByRole("region", { name: "人员名单", exact: true });
  await details.locator("thead").getByText("员工姓名").waitFor();
  await details.locator("tbody tr").first().waitFor();
  assert.deepEqual(await clockAppearance(widget), await clockAppearance(records));
  await records.close();
  for (const action of ["添加到看板", "存为视图", "存为个人指标", "发布为官方指标"])
    assert.equal(
      await offersCardAction(widget, widgetCard, action),
      false,
      `MCP widget must not offer ${action}`,
    );
  const widgetDownload = page.waitForEvent("download");
  await cardAction(widget, widgetCard, "导出 CSV");
  assert.match((await widgetDownload).suggestedFilename(), /\.csv$/);
  const calls = await page.evaluate(() => window.__widgetToolCalls);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, "export_csv");
  assert.equal(calls[0].arguments.widget_token, widgetToken);
  const showCard = (meta) =>
    page.evaluate(
      (meta) =>
        document.querySelector("iframe").contentWindow.postMessage(
          {
            jsonrpc: "2.0",
            method: "ui/notifications/tool-result",
            params: { content: [], _meta: meta },
          },
          location.origin,
        ),
      meta,
    );
  const queryCard = async (input) => {
    const { result } = await mcpCall("tools/call", {
      name: "query",
      arguments: { metrics: ["active_headcount"], ...input },
    });
    assert.ok(!result.isError, JSON.stringify(result.content));
    await showCard(result._meta);
    return result._meta;
  };
  const named = await queryCard({ group_by: [], present: { records: true, kind: "people" } });
  assert.deepEqual(named.records, [{ measure: "active_headcount", row: 0, kind: "people" }]);
  const rosterAction = widget.getByRole("button", {
    name: "在 PA Studio 中查看人员名单",
    exact: true,
  });
  await rosterAction.click();
  await page.waitForFunction(
    (run) => new URL(window.__recordLink).searchParams.get("run") === run,
    named.payload.run_id,
  );
  assert.equal(await widget.getByText("员工姓名", { exact: true }).count(), 0);
  assert.deepEqual(
    JSON.parse(new URL(await page.evaluate(() => window.__recordLink)).searchParams.get("records")),
    named.records,
  );
  const rosterUrl = await page.evaluate(() => window.__recordLink);
  await page.evaluate(() => {
    window.__recordLink = null;
  });
  await widget.locator('[data-drilldown-cell="true"]').first().click();
  await page.waitForFunction((url) => window.__recordLink === url, rosterUrl);
  const sliced = await queryCard({
    group_by: ["job_level_band"],
    filters: [{ column: "organization_name", value: "产品与技术事业部" }],
  });
  // The widget's query controls are the card's own: the same pills and popups as the web console.
  await rosterAction.waitFor({ state: "hidden" });
  const pick = (name, popup) => openControl(widget, widget, name, popup);
  const add = (name, popup) => addControl(widget, widget, name, popup);
  const remove = widget.getByRole("button", { name: /移除筛选/ });
  await remove.click();
  await remove.waitFor({ state: "detached" });
  await button(await pick(/^分组/, "选择分组维度"), "事业部（一级组织）").click();
  await controlPill(widget, /^分组\s*事业部（一级组织）$/).waitFor();
  await button(await pick(/^分组/, "选择分组维度"), "整体（不分组）").click();
  await controlPill(widget, /^分组\s*整体$/).waitFor();
  assert.equal(reruns.length, 3);
  await page.waitForFunction(() => window.__widgetContexts.length >= 3);
  assert.deepEqual(
    await contexts(),
    reruns.map(({ meta }) => ({ structuredContent: { run_id: meta.payload.run_id } })),
  );
  for (const [i, edit] of [
    { filters: [] },
    { group_by: ["organization_name"] },
    { group_by: [] },
  ].entries()) {
    const previous = i === 0 ? sliced : reruns[i - 1].meta;
    assert.deepEqual(reruns[i].args, {
      run_id: previous.payload.run_id,
      widget_token: previous.widget_token,
      ...edit,
    });
  }
  assert.equal(reruns[2].meta.payload.rows.length, 1);
  const ascending = await queryCard({ group_by: ["organization_name"], sort: "active_headcount" });
  await widget.locator('[data-stage="chart"]').waitFor();
  await selectDisplay(widget, widgetCard, "表格");
  const labels = widget.locator("tbody tr td:first-child");
  await labels.first().waitFor();
  const orgs = ascending.payload.rows.map((r) => r.organization_name.value);
  assert.deepEqual(await labels.allTextContents(), orgs);
  await selectDisplay(widget, widgetCard, "图表");
  await widget.locator('[data-stage="chart"]').waitFor();
  const ranked = await widget.locator('[data-stage="chart"] tbody tr').allInnerTexts();
  assert.deepEqual(
    ranked.map((row) => row.split(/\s/)[0]),
    orgs,
  );
  const summary = widget.locator('[data-stage="chart"] caption');
  await summary.getByText("合计", { exact: true }).waitFor();
  const total = ascending.payload.overall_row.active_headcount.value;
  await summary.getByText(total.toLocaleString("zh-CN"), { exact: true }).waitFor();
  await selectDisplay(widget, widgetCard, "表格");
  await columnButton(widget, "在职人数").click();
  const caliber = widget.getByRole("dialog", { name: "「在职人数」的口径", exact: true });
  await caliber.locator("[data-reading]").waitFor();
  await button(caliber, "完整定义").click();
  await caliber.locator("pre[data-sql]").waitFor();
  assert.match(
    await caliber.locator("pre[data-sql]").textContent(),
    /GROUP BY .*organization_name/,
  );
  await button(caliber, "YAML").click();
  assert.match(await caliber.locator("pre[data-recipe]").textContent(), /id: active_headcount/);
  await button(caliber, "SQL").click();
  const secondary = await queryCard({
    group_by: ["organization_name"],
    metrics: ["active_headcount", "ytd_voluntary_turnover_rate"],
    sort: "-voluntary_turnover_rate",
  });
  await widget.locator('[data-stage="table"]').waitFor();
  await caliber.waitFor({ state: "hidden" });
  await widget
    .locator("thead")
    .getByText(/主动离职率/)
    .waitFor();
  assert.deepEqual(
    await labels.allTextContents(),
    secondary.payload.rows.map((r) => r.organization_name.value),
  );
  // Deleting the rank key must not issue a wider query while the reader is choosing.
  const rankedFlow = await queryCard({
    group_by: ["organization_name"],
    metrics: ["active_headcount", "monthly_hires", "monthly_leavers"],
    sort: "-leaver_count",
    limit: 1,
  });
  await controlPill(widget, /^指标\s*3 项$/).waitFor();
  const removeRank = async () => {
    const metrics = await pick(/^指标\s*3 项$/, "增减指标");
    await button(metrics, "移除 当月离职人数").click();
    await button(metrics, "更新指标").click();
    const decision = widget.getByRole("dialog", { name: "重新选择排名依据" });
    await decision.waitFor();
    const first = reruns.at(-1);
    assert.equal(first.meta?.payload, undefined);
    assert.equal(first.failure.disposition, "ask_user");
    assert.deepEqual(first.failure.diagnostics[0].ranking.removed, ["leaver_count"]);
    return decision;
  };
  const previousRuns = reruns.length;
  await button(await removeRank(), "放弃修改").click();
  assert.equal(reruns.length, previousRuns + 1);
  assert.deepEqual(await labels.allTextContents(), [
    rankedFlow.payload.rows[0].organization_name.value,
  ]);
  await button(await removeRank(), "按在职人数降序").click();
  await controlPill(widget, /^指标\s*2 项$/).waitFor();
  assert.equal(reruns.length, previousRuns + 3);
  const revised = reruns.at(-1).meta.payload;
  assert.deepEqual(revised.view_spec.sort, [{ column: "active_headcount", direction: "desc" }]);
  assert.equal(revised.view_spec.limit, 1);
  assert.equal(revised.rows.length, 1);
  assert.equal(revised.rows[0].leaver_count, undefined);
  // The new measure is already a valid replacement for the ranking key in the same edit.
  const replace = await pick(/^指标\s*2 项$/, "增减指标");
  await button(replace, "当月离职人数").click();
  await button(replace, "移除 在职人数").click();
  await button(replace, "更新指标").click();
  await button(
    widget.getByRole("dialog", { name: "重新选择排名依据" }),
    "按当月离职人数降序",
  ).click();
  await controlPill(widget, /^排名.*当月离职人数.*前 1 项$/).waitFor();
  assert.equal(reruns.length, previousRuns + 5);
  const replacement = reruns.at(-1).meta.payload;
  assert.deepEqual(replacement.view_spec.sort, [{ column: "leaver_count", direction: "desc" }]);
  assert.equal(
    replacement.rows[0].leaver_count.value,
    rankedFlow.payload.rows[0].leaver_count.value,
  );
  assert.equal(replacement.rows[0].active_headcount, undefined);
  const unrank = await pick(/^指标\s*2 项$/, "增减指标");
  await button(unrank, "移除 当月离职人数").click();
  await button(unrank, "更新指标").click();
  await button(widget.getByRole("dialog", { name: "重新选择排名依据" }), "同时取消前 1 项").click();
  await withoutControl(page, widget, /^排名/);
  assert.equal(reruns.at(-1).args.limit, null);
  assert.equal(reruns.at(-1).meta.payload.view_spec.limit, undefined);
  const top = await queryCard({
    group_by: ["organization_name"],
    sort: "-active_headcount",
    limit: 1,
  });
  await widget
    .locator("thead")
    .getByText(/主动离职率/)
    .waitFor({ state: "detached" });
  await widget
    .locator("tfoot td")
    .nth(1)
    .getByText(top.payload.overall_row.active_headcount.value.toLocaleString("en-US"))
    .waitFor();
  assert.equal(await labels.count(), 1);
  const sorting = await pick(/^排名.*前 1 项$/, "排名与前 N 项");
  await sorting.getByLabel("前 N 项（留空看全部）").fill("3");
  await button(sorting, "应用排名").click();
  await controlPill(widget, /^排名.*前 3 项$/).waitFor();
  assert.deepEqual(reruns.at(-1).args.sort, [{ column: "active_headcount", direction: "desc" }]);
  assert.equal(reruns.at(-1).args.limit, 3);
  assert.equal(reruns.at(-1).meta.payload.rows.length, 3);
  await button(await add("对比", "选择对比方式"), "同比").click();
  await widget.locator('section[data-comparison="yoy"]').waitFor({ state: "attached" });
  assert.equal(reruns.at(-1).args.compare_to, "yoy");
  await widget.locator('[data-stage="table"] [data-delta]').first().waitFor();
  const deltaOrder = await pick(/^排名.*前 3 项$/, "排名与前 N 项");
  await button(deltaOrder, "差值").click();
  await button(deltaOrder, "应用排名").click();
  await controlPill(widget, /^排名.*差值.*前 3 项$/).waitFor();
  assert.equal(reruns.at(-1).args.sort[0].value, "delta");
  await selectDisplay(widget, widgetCard, "图表");
  await selectDisplay(widget, widgetCard, "显示差值");
  await button(widget, "显示方式").click();
  await widget.getByRole("menuitem", { name: "分组对比" }).waitFor();
  await button(widget, "显示方式").click();
  await button(await pick(/^排名.*前 3 项$/, "排名与前 N 项"), "清除排名与限制").click();
  await withoutControl(page, widget, /^排名/);

  // A filter picks from governed candidates the widget asks the server for, bound to this card.
  const toolCallsBefore = (await page.evaluate(() => window.__widgetToolCalls)).length;
  const location = await add("筛选", "添加筛选");
  await button(location, "工作地点").click();
  await button(location, "上海").click();
  await button(location, "应用筛选").click();
  await widget.locator('[data-filter-chip="work_location"]').waitFor();
  const filterCalls = (await page.evaluate(() => window.__widgetToolCalls)).slice(toolCallsBefore);
  assert.deepEqual(
    filterCalls.map((call) => call.name),
    ["list_dimension_values", "rerun_card"],
  );
  assert.equal(filterCalls[0].arguments.column, "work_location");
  assert.ok(filterCalls[0].arguments.widget_token, "list_dimension_values must carry the token");
  // An edit that says nothing about the comparison keeps it: the server replays it on the new run.
  assert.equal("compare_to" in reruns.at(-1).args, false);
  assert.equal(reruns.at(-1).meta.payload.comparison.kind, "yoy");
  await controlPill(widget, /^对比\s*同比$/).waitFor();

  // Full screen belongs to the host; the card on screen stays the same one, table mode and all.
  await widget.locator("article").evaluate((el) => el.setAttribute("data-e2e-node", "widget"));
  await selectDisplay(widget, widgetCard, "表格");
  await button(widget, "全屏").click();
  await button(widget, "退出全屏").waitFor();
  assert.equal(await widget.locator('article[data-e2e-node="widget"]').count(), 1);
  assert.equal(
    await button(widget, "显示方式").locator("[data-mode]").getAttribute("data-mode"),
    "table",
  );
  await controlPill(widget, /^对比\s*同比$/).waitFor();
  // The card fills the screen inside an even margin; a table scrolls in it and a chart stays legible.
  const layout = () =>
    widget.locator("article").evaluate((card) => {
      const { top, bottom } = card.getBoundingClientRect();
      const height = (selector) => card.querySelector(selector)?.getBoundingClientRect().height;
      return {
        margins: [top, innerHeight - bottom],
        pageScrolls: document.documentElement.scrollHeight > innerHeight,
        table: height('[data-stage="table"]'),
        chart: height('[data-slot="chart-canvas"]'),
      };
    });
  const tabled = await layout();
  assert.deepEqual([tabled.margins, tabled.pageScrolls], [[16, 16], false]);
  assert.ok(tabled.table >= 200, `full-screen table is ${tabled.table}px high`);
  await selectDisplay(widget, widgetCard, "图表");
  await selectDisplay(widget, widgetCard, "分组对比");
  await widget.locator('[data-slot="chart-canvas"] svg').waitFor();
  const charted = await layout();
  assert.deepEqual([charted.margins, charted.pageScrolls], [[16, 16], false]);
  assert.ok(charted.chart >= 256, `full-screen chart is ${charted.chart}px high`);
  await button(widget, "退出全屏").click();
  await button(widget, "全屏").waitFor();
  assert.equal(await widget.locator('article[data-e2e-node="widget"]').count(), 1);
  await assertNoNativeControls(widget, "MCP widget");

  await selectDisplay(widget, widgetCard, "图表");
  await button(await pick(/^观察时点/, "选择观察时点"), "近 3 月").click();
  await widget.locator('[data-chart-form="line"] svg').first().waitFor();
  assert.equal(reruns.at(-1).args.clock.kind, "range");
  assert.equal(reruns.at(-1).meta.payload.comparison.kind, "yoy");
  await page.evaluate(() =>
    document
      .querySelector("iframe")
      .contentWindow.postMessage(
        { jsonrpc: "2.0", method: "ui/notifications/tool-input", params: { arguments: {} } },
        location.origin,
      ),
  );
  await widget.locator('article[aria-busy="true"] [data-chart-form="line"]').waitFor();
  await showCard(silent.result._meta);
  await widget.getByText("已完成一步中间查询，结果供回答使用").waitFor();
  assert.equal(await widget.getByRole("alert").count(), 0);

  // A card is explained in place under its own token; an attribution the model asked for stands
  // alone, and still acts on the card it explains.
  const explained = await queryCard({
    metrics: ["active_headcount", turnoverRate],
    group_by: [],
    compare_to: "yoy",
    present: { records: ["active_headcount"], kind: "people" },
  });
  await rosterAction.waitFor();
  await button(widget, "归因拆解").click();
  await rosterAction.waitFor({ state: "hidden" });
  await widget
    .getByRole("group", { name: "选择拆解指标" })
    .getByRole("button", { name: /在职人数/ })
    .click();
  await widget.locator('[data-breakdown="additive_change"]').waitFor();
  const lastCall = () => page.evaluate(() => window.__widgetToolCalls.at(-1));
  const token = { run_id: explained.payload.run_id, widget_token: explained.widget_token };
  const inline = await lastCall();
  assert.equal(inline.name, "explain_card");
  assert.deepEqual(inline.arguments, {
    ...token,
    measure: "active_headcount",
    dimensions: ["organization_name"],
  });
  const switchDim = async (label, key) => {
    await widget.getByRole("button", { name: /^切换拆解维度/ }).click();
    await widget.getByRole("menuitemradio", { name: label, exact: true }).click();
    await widget.locator(`[data-dimension="${key}"]`).waitFor();
  };
  await switchDim("职级", "job_level_band");
  assert.deepEqual((await lastCall()).arguments.dimensions, ["job_level_band"]);
  const callCount = () => page.evaluate(() => window.__widgetToolCalls.length);
  const switchedOnce = await callCount();
  await page.waitForFunction(
    () =>
      window.__widgetContexts.at(-1)?.structuredContent.attribution?.dimension === "job_level_band",
  );
  const beforeZoom = await contexts();
  const attributionId = beforeZoom.at(-1).structuredContent.attribution.run_id;
  assert.match(attributionId, /^attr_/);
  assert.deepEqual(beforeZoom.at(-1), {
    structuredContent: {
      run_id: explained.payload.run_id,
      attribution: {
        run_id: attributionId,
        measure: "active_headcount",
        dimension: "job_level_band",
      },
    },
  });
  await page.locator('iframe[title="crystal"]').evaluate((frame) => {
    frame.style.width = "1024px";
    frame.style.height = "800px";
  });
  await button(widget, "全屏").click();
  await button(widget, "退出全屏").waitFor();
  await assertIconToolbar(widget);
  await rosterAction.waitFor({ state: "hidden" });
  await widget.locator('[data-dimension="job_level_band"]').waitFor();
  await button(widget, "退出全屏").click();
  await button(widget, "全屏").waitFor();
  await rosterAction.waitFor({ state: "hidden" });
  await widget.locator('[data-dimension="job_level_band"]').waitFor();
  assert.deepEqual(await contexts(), beforeZoom);
  assert.equal(await callCount(), switchedOnce, "Full screen must preserve the active breakdown");
  await switchDim("事业部（一级组织）", "organization_name");
  assert.equal(await callCount(), switchedOnce + 1);
  assert.deepEqual((await lastCall()).arguments, inline.arguments);
  await page.waitForFunction(
    () =>
      window.__widgetContexts.at(-1)?.structuredContent.attribution?.dimension ===
      "organization_name",
  );
  await verifyFailedAttributionEdit(page, widget, button(widget, "按此维度查看主卡"));
  await widget.locator('[data-dimension="organization_name"]').waitFor();

  const { result: attribution } = await mcpCall("tools/call", {
    name: "explain",
    arguments: { run_id: explained.payload.run_id, measure: "active_headcount" },
  });
  assert.ok(!attribution.isError, JSON.stringify(attribution.content));
  assert.match(attribution.structuredContent.run_id, /^attr_/);
  await showCard(attribution._meta);
  await widget
    .getByRole("heading", { name: attribution._meta.payload.title, exact: true })
    .waitFor();
  await assertIconToolbar(widget);
  const scanned = await callCount();
  const heading = widget.getByRole("heading", {
    name: attribution._meta.payload.title,
    exact: true,
  });
  const headingTop = () => heading.evaluate((el) => el.getBoundingClientRect().top);
  const originalTop = await headingTop();
  await page.evaluate(() => {
    window.__rejectNextContext = true;
  });
  await switchDim("职级", "job_level_band");
  await widget.getByRole("status").filter({ hasText: "未能确认对话同步" }).waitFor();
  await button(widget, "复制当前结果引用").waitFor();
  assert.equal(await headingTop(), originalTop);
  await switchDim("事业部（一级组织）", "organization_name");
  await button(widget, "复制当前结果引用").waitFor({ state: "hidden" });
  assert.equal(await callCount(), scanned);
  await switchMeasure(widget, widget, /离职率/);
  await widget.locator('[data-breakdown="weighted_change"]').waitFor();
  const switched = await lastCall();
  assert.equal(switched.name, "explain_card");
  assert.equal(switched.arguments.run_id, explained.payload.run_id);
  assert.ok(switched.arguments.measure);
  assert.equal(switched.arguments.dimensions.length, 1);
  await widget.getByText(/构成贡献合计/).waitFor();
  assert.equal(await widget.getByRole("alert").count(), 0);
  await assertNoNativeControls(widget, "MCP attribution widget");

  // Age has employee-only axes. The staffing gap keeps only axes also known to the plan.
  const mixed = await queryCard({
    metrics: ["avg_age", "headcount_plan_gap"],
    clock: "2026-11",
    filters: [
      { column: "organization_name", value: "产品与技术事业部" },
      { column: "department_name", value: "工程研发" },
    ],
  });
  const [age, gap] = mixed.payload.columns.filter((c) => c.attribution);
  const ageAxis = age.attribution.default_dimension;
  const gapAxis = gap.attribution.default_dimension;
  assert.notEqual(ageAxis, gapAxis);
  const switchSources = async () => {
    await widget
      .locator(`[data-breakdown="weighted_deviation"][data-dimension="${ageAxis}"]`)
      .waitFor();
    await switchMeasure(widget, widget, /编制缺口/);
    await widget
      .locator(`[data-breakdown="additive_structure"][data-dimension="${gapAxis}"]`)
      .waitFor();
    assert.deepEqual((await lastCall()).arguments.dimensions, [gapAxis]);
    await switchMeasure(widget, widget, /平均年龄/);
    await widget
      .locator(`[data-breakdown="weighted_deviation"][data-dimension="${gapAxis}"]`)
      .waitFor();
    assert.equal(await widget.getByRole("alert").count(), 0);
  };
  await button(widget, "归因拆解").click();
  await widget
    .getByRole("group", { name: "选择拆解指标" })
    .getByRole("button", { name: /年龄/ })
    .click();
  await switchSources();
  const { result: ageSplit } = await mcpCall("tools/call", {
    name: "explain",
    arguments: { run_id: mixed.payload.run_id, measure: age.key, dimensions: [ageAxis] },
  });
  assert.ok(!ageSplit.isError, JSON.stringify(ageSplit.content));
  await showCard(ageSplit._meta);
  await widget.getByRole("heading", { name: ageSplit._meta.payload.title, exact: true }).waitFor();
  await switchSources();

  // A composed card carrying an inline aggregate shorthand works end-to-end inside the MCP widget:
  // reading its local metric recipe and rerunning with another grouping both preserve local_units.
  const widgetMix = await mcpCall("tools/call", {
    name: "query",
    arguments: {
      metrics: ["active_headcount", { aggregate: shanghaiAggregate }],
      group_by: ["organization_name"],
      clock: { kind: "latest" },
    },
  });
  assert.ok(!widgetMix.result.isError, JSON.stringify(widgetMix));
  await showCard(widgetMix.result._meta);
  await widget.locator('[data-stage="table"]').waitFor();
  await columnButton(widget, "上海在职人数").click();
  const localWidgetCaliber = widget.getByRole("dialog", {
    name: "「上海在职人数」的口径",
    exact: true,
  });
  await localWidgetCaliber.waitFor();
  await localWidgetCaliber.locator("[data-reading]").waitFor();
  await page.keyboard.press("Escape");
  await localWidgetCaliber.waitFor({ state: "hidden" });

  await button(await pick(/^分组/, "选择分组维度"), "职级").click();
  await controlPill(widget, /^分组\s*职级$/).waitFor();
  await widget.locator("thead").getByText("上海在职人数").waitFor();
  assert.equal(await widget.getByRole("alert").count(), 0);
  await assertNoNativeControls(widget, "MCP composed local-metric widget");
  await verifyWidgetLayout(page, widget, queryCard);
  assert.deepEqual(await page.evaluate(() => window.__widgetMessages), []);
}

/** Copies the source demo publication into an isolated versioned directory so E2E can atomically publish v2. */
async function prepareIsolatedSemanticData(dir) {
  const sourceBase = resolve(
    fileURLToPath(root),
    process.env.PA_DEMO_DATA_DIR || "data/demo_semantic_data",
  );
  const srcCurrent = join(sourceBase, "current");
  const manifest = JSON.parse(await readFile(join(srcCurrent, "manifest.json"), "utf8"));
  const v1 = String(manifest.vintage);
  assert.ok(v1.length > 0, "Demo manifest must declare a non-empty version");
  const semanticDir = join(dir, "semantic_data");
  const versionsDir = join(semanticDir, "versions");
  await mkdir(versionsDir, { recursive: true });
  await cp(srcCurrent, join(versionsDir, v1), { recursive: true, dereference: true });
  await symlink(join("versions", v1), join(semanticDir, "current"));
  return { semanticDir, versionsDir, v1, manifest };
}

/** Publishes a real revised vintage (+10 planned_headcount for engineering in 2026-11) and atomically swaps `current`. */
async function publishRevisedVintage({ semanticDir, versionsDir, v1, manifest }) {
  const v2 = `${v1}_rev2`;
  const v2Dir = join(versionsDir, v2);
  await cp(join(versionsDir, v1), v2Dir, { recursive: true });

  const planFile = "department_headcount_plan_fact.parquet";
  const planPath = join(v2Dir, planFile);
  const duck = await DuckDBInstance.create(":memory:");
  const conn = await duck.connect();
  try {
    await conn.run(
      `COPY (
        SELECT * REPLACE (
          CASE
            WHEN department_id = 'engineering' AND period_month = DATE '2026-11-01'
            THEN planned_headcount + 10
            ELSE planned_headcount
          END AS planned_headcount
        )
        FROM read_parquet('${planPath}')
      ) TO '${planPath}.next' (FORMAT parquet)`,
    );
  } finally {
    conn.closeSync();
    duck.closeSync();
  }
  await rename(`${planPath}.next`, planPath);

  const planSha = createHash("sha256")
    .update(await readFile(planPath))
    .digest("hex");
  const nextFiles = {
    ...manifest.files,
    [planFile]: { ...manifest.files[planFile], sha256: planSha },
  };
  await writeFile(
    join(v2Dir, "manifest.json"),
    `${JSON.stringify({ ...manifest, vintage: v2, files: nextFiles }, null, 2)}\n`,
  );

  const nextLink = join(semanticDir, "current.next");
  await symlink(join("versions", v2), nextLink);
  await rename(nextLink, join(semanticDir, "current"));
  return v2;
}

async function verifyMultiVintageDriftAndUpgrade(page, report, briefBoard, publication, mcpCall) {
  const call = async (name, args) => {
    const response = await mcpCall("tools/call", { name, arguments: args });
    assert.ok(response.result?.structuredContent, JSON.stringify(response).slice(0, 500));
    return response.result.structuredContent;
  };
  const plan = await call("query", {
    from: "headcount_plan_overview",
    clock: "2026-11",
    present: false,
  });
  const snapshot = await call("save_view", {
    run_id: plan.run_id,
    intent: "snapshot",
    title: "编制计划版本核验",
  });
  const v2 = await publishRevisedVintage(publication);
  const current = await call("query", {
    from: snapshot.view_id,
    compare_to: "latest",
  });
  assert.equal(current.publication_version, v2);
  assert.equal(current.comparison.reference_publication_version, plan.publication_version);
  const row = current.rows.find((r) => r.department_name === "工程研发");
  assert.deepEqual(
    [row.planned_headcount, row.planned_headcount__reference, row.planned_headcount__delta],
    [647, 637, 10],
  );
  await call("save_view", { action: "archive", view_id: snapshot.view_id });

  await page.goto(`/boards/${report.id}`);
  const gapTile = page.getByRole("region", { name: "编制缺口（定稿）" });
  const healthTile = page.getByRole("region", { name: "组织健康快照（定稿）" });
  await readyCard(gapTile).waitFor();
  await readyCard(healthTile).waitFor();

  // Both locked report tiles must detect the upstream vintage drift.
  const gapDriftBtn = gapTile.getByRole("button", { name: /有更新/ });
  const healthDriftBtn = healthTile.getByRole("button", { name: /有更新/ });
  await gapDriftBtn.waitFor();
  await healthDriftBtn.waitFor();

  // Open DriftCompareSheet on 编制缺口（定稿） and assert real numeric +10 delta rows.
  await gapDriftBtn.click();
  const sheet = page.getByRole("dialog", { name: "版本对比" });
  await sheet.getByText("数据", { exact: true }).waitFor();
  await sheet.locator("tbody tr").first().waitFor();
  await sheet.getByText("+10").first().waitFor();

  // Upgrade only 编制缺口（定稿）'s vintage pin.
  await button(sheet, "升级数据").click();
  await sheet.waitFor({ state: "hidden" });
  await gapDriftBtn.waitFor({ state: "detached" });
  assert.equal(
    await healthDriftBtn.count(),
    1,
    "Sibling locked tile must keep its original vintage pin and drift badge",
  );

  await gapTile.getByText("647").first().waitFor();
  // Full page reload must preserve the upgraded tile's new data (647) and keep sibling pinned to v1.
  await page.reload();
  await readyCard(gapTile).waitFor();
  await readyCard(healthTile).waitFor();
  assert.equal(await gapDriftBtn.count(), 0, "Upgraded tile must remain drift-free after reload");
  assert.equal(
    await healthDriftBtn.count(),
    1,
    "Sibling tile must remain pinned to v1 after reload",
  );
  // headcount_plan_overview renders directly as a table; verify engineering's upgraded plan (647) & gap (57).
  await gapTile.getByText("647").first().waitFor();
  await gapTile.getByText("57").first().waitFor();

  // Verify independent pins in saved views (exposed via expert tooltip, zero raw hash spam in visible text).
  await openSavedViews(page);
  const gapArtifactRow = page.getByRole("row").filter({ hasText: "编制缺口（定稿）" });
  const healthArtifactRow = page.getByRole("row").filter({ hasText: "组织健康快照（定稿）" });
  await gapArtifactRow.locator(`[title*="${v2}"]`).waitFor();
  await healthArtifactRow.locator(`[title*="${publication.v1}"]`).waitFor();
  assert.equal(
    await gapArtifactRow.getByText(v2).count(),
    0,
    "Saved views catalog must not dump raw publication hashes into visible cells",
  );

  // A live board's cards moved on to the new data; each paragraph written about the old one says so
  // until a person has rewritten it.
  await page.goto(briefBoard);
  await readyCard(page.getByRole("region", { name: derivedCardTitle })).waitFor();
  const stale = page.locator('[data-slot="stale-narrative"]');
  await stale.first().waitFor();
  const notices = await stale.count();
  await button(stale.first(), "编辑文本").click();
  const editor = page.getByRole("form", { name: "编辑文本" });
  await editor.getByLabel("内容（支持 Markdown）").fill("已按新版数据复核。");
  await button(editor, "保存").click();
  await editor.waitFor({ state: "hidden" });
  await page.getByText("已按新版数据复核。").waitFor();
  assert.equal(await stale.count(), notices - 1);
}

async function verifyTouchCatalogs(page, dashboardId) {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/explore");
  await button(page, "选择指标分析").tap();
  const catalog = page.getByRole("region", { name: "指标目录" });
  const search = catalog.getByRole("searchbox");
  await search.fill("在职");
  const clear = button(catalog, "清除");
  // Use the target's own coordinates so the opening sheet cannot move under the tap.
  await clear.tap({ position: { x: 21, y: 8 } });
  await page.waitForFunction((input) => !input.value, await search.elementHandle());
  await search.and(page.locator(":focus")).waitFor();
  const boxes = catalog.getByRole("checkbox");
  const rowHeight = (title) =>
    button(catalog, title).evaluate((node) => node.closest("li").offsetHeight);
  assert.equal(await rowHeight("在职人数"), await rowHeight("在职 FTE"), "说明入口不改变单行高度");
  await button(catalog, "展开说明").first().tap();
  await search.fill("不存在的指标名称");
  await button(catalog, "收起说明").first().waitFor({ state: "hidden" });
  await search.fill("");
  await button(catalog, "收起说明").first().tap();
  assert.equal(await catalog.getByRole("checkbox", { checked: true }).count(), 0);
  for (let i = 0; i < 12; i++) await boxes.nth(i).tap();
  const next = boxes.nth(12);
  const title = (await next.getAttribute("aria-label")).replace("勾选组合指标 ", "");
  await catalog.getByText("已达上限").waitFor();
  assert.ok(await next.isDisabled());
  assert.ok(await button(catalog, title).isDisabled());
  const clearAll = await button(catalog, "清空").boundingBox();
  const submit = await button(catalog, "组合查看（12 项）").boundingBox();
  assert.ok(Math.abs(clearAll.y - submit.y) < 3 && submit.x + submit.width <= 320);
  await boxes.nth(11).tap();
  assert.ok(await next.isEnabled());
  await button(catalog, title).tap();
  assert.ok(await next.isChecked());

  await page.goto(`/boards/${dashboardId}`);
  await button(page, "编辑").tap();
  await button(page, "添加视图").tap();
  const dialog = page.getByRole("dialog", { name: "添加视图" });
  const tabs = dialog.getByRole("tablist", { name: "视图来源" });
  await tabs.waitFor();
  assert.equal(await tabs.getByRole("tab").count(), 4);
  assert.ok(await tabs.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await button(dialog, "展开说明").first().tap();
  await button(dialog, "收起说明").tap();
  await tabs.getByRole("tab", { name: "已存视图" }).tap();
  await tabs.getByRole("tab", { name: "已存视图", selected: true }).waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
}

async function verifyMobileAndDarkTheme(page, boardPath) {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/explore?view=monthly_workforce_flow");
  const card = readyCard(page.getByRole("region", { name: "探索结果" }));
  const table = card.locator('[data-stage="table"]');
  await table.waitFor();
  await table.and(page.locator("[data-more-right]:not([data-more-left])")).waitFor();
  const offset = await table.evaluate((element) => {
    element.scrollLeft = element.scrollWidth;
    return element.scrollLeft;
  });
  assert.ok(offset > 0);
  await table.and(page.locator("[data-more-left]:not([data-more-right])")).waitFor();
  await columnButton(card, "当月净增人数").tap();
  const definition = page.getByRole("dialog", { name: "「当月净增人数」的口径", exact: true });
  await definition.waitFor();
  const bounds = await definition.boundingBox();
  assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 391);
  await page.keyboard.press("Escape");
  await definition.waitFor({ state: "hidden" });
  assert.equal(await table.evaluate((element) => element.scrollLeft), offset);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 4));
  await page.goto(boardPath);
  await readyCard(page).waitFor();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  assert.ok(overflow <= 4, `Mobile board should not horizontally overflow (got ${overflow}px)`);
  const tile = page.getByRole("region", { name: "各组织在职人数" });
  await readyCard(tile).waitFor();
  await button(tile, "卡片操作：各组织在职人数").tap();
  await page.getByRole("menuitem", { name: "放大查看" }).tap();
  const preview = page.getByRole("dialog", { name: "各组织在职人数 · 全屏预览" });
  await preview.waitFor();
  await page.keyboard.press("Escape");
  await preview.waitFor({ state: "hidden" });

  await page.setViewportSize({ width: 1440, height: 960 });
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "dark";
    document.documentElement.style.colorScheme = "dark";
  });
  await page.waitForTimeout(150);
  const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  assert.notEqual(
    bg,
    "rgb(255, 255, 255)",
    "Dark mode body background must switch away from white",
  );
}

async function startServer(env) {
  const server = spawn(process.execPath, ["web/serve.ts"], {
    cwd: root,
    env,
    stdio: ["ignore", "inherit", "inherit"],
  });
  try {
    const deadline = Date.now() + 30000;
    while (!(await fetch(`${env.PA_BASE_URL}/readyz`).catch(() => null))?.ok) {
      assert.ok(
        server.exitCode === null && Date.now() < deadline,
        "TanStack Start server failed readiness",
      );
      await delay(100);
    }

    return server;
  } catch (error) {
    await stopServer(server);
    throw error;
  }
}
async function stopServer(server) {
  if (server && server.exitCode === null && server.signalCode === null) {
    const stopped = once(server, "exit");
    server.kill("SIGTERM");
    await stopped;
  }
}

async function verifyWorkEmail(newPage, env, dir) {
  const smtp = await startSmtpFixture(dir);
  let server;
  try {
    const otpEnv = {
      ...env,
      ...smtp.env,
      PA_AUTH_MODE: "email_otp",
      PA_AUTH_EMAIL_ALLOWED_DOMAINS: "example.test",
      PA_SERVER_DATA_DIR: join(dir, "otp"),
    };
    delete otpEnv.PA_USER_PASSWORD;
    execFileSync(
      process.execPath,
      ["server/src/cli/create_user.ts", adminEmail, "验收管理员", "admin"],
      { cwd: root, env: otpEnv },
    );
    server = await startServer(otpEnv);
    async function signIn(page, email) {
      await page.getByLabel("工作邮箱", { exact: true }).fill(email);
      assert.equal(await page.locator('input[type="password"]').count(), 0);
      await button(page, "发送验证码").click();
      const input = page.locator('input[autocomplete="one-time-code"]');
      await input.waitFor();
      assert.equal(await input.getAttribute("inputmode"), "numeric");
      await input.pressSequentially("012a3");
      assert.equal(await input.inputValue(), "0123");
      assert.equal(await page.getByText(/请只粘贴/).count(), 0);
      await input.evaluate(
        (field, message) => {
          const clipboardData = new DataTransfer();
          clipboardData.setData("text/plain", message);
          field.dispatchEvent(
            new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
          );
        },
        await smtp.nextMessage(),
      );
    }
    const admin = await newPage();
    await admin.goto("/admin/users");
    await signIn(admin, adminEmail);
    await admin.waitForURL(/\/admin\/users/);
    await admin.getByRole("row").filter({ hasText: adminEmail }).waitFor();
    // An in-flight request can otherwise renew the fixture before the reload under test.
    await admin.waitForLoadState("networkidle");
    const authDb = new Database(join(otpEnv.PA_SERVER_DATA_DIR, "auth.db"));
    try {
      authDb
        .prepare("UPDATE session SET expiresAt=?")
        .run(new Date(Date.now() + 5 * 86400000).toISOString());
    } finally {
      authDb.close();
    }
    const renewal = await admin.reload();
    assert.ok(
      (await renewal.headerValues("set-cookie")).some((value) => value.includes("Max-Age=604800")),
      "session renewal must reach the browser",
    );
    await button(admin, "新建成员").click();
    const dialog = admin.getByRole("dialog", { name: "新建成员" });
    await dialog.getByLabel("姓名", { exact: true }).fill("验收成员");
    await dialog.getByLabel("工作邮箱", { exact: true }).fill(viewerEmail);
    assert.equal(await dialog.locator('input[type="password"]').count(), 0);
    await button(dialog, "创建成员").click();
    await dialog.waitFor({ state: "hidden" });
    const member = admin.getByRole("row").filter({ hasText: viewerEmail });
    await member.waitFor();
    const phone = await newPage({ hasTouch: true, viewport: { width: 360, height: 740 } });
    await verifyClientConsent(phone, env.PA_BASE_URL, () => signIn(phone, viewerEmail));
    await member.getByRole("button", { name: /成员操作/ }).click();
    assert.equal(await admin.getByRole("menuitem", { name: /重置密码/ }).count(), 0);
    await admin.getByRole("menuitem", { name: "撤销全部访问凭据" }).click();
    await button(admin, "撤销凭据").click();
    await admin.getByRole("alertdialog").waitFor({ state: "hidden" });
    await phone.goto("/boards");
    await phone.waitForURL(/\/login\?redirect=/);
    await phone.context().close();
    await admin.context().close();
  } finally {
    await stopServer(server);
    await smtp.close();
  }
}

async function main() {
  const mockLlm = await startMockOpenAiServer();
  const socket = createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = socket.address().port;
  await new Promise((resolve) => socket.close(resolve));
  const baseURL = `http://127.0.0.1:${port}`;
  const dir = await mkdtemp(join(tmpdir(), "pa-acceptance-"));
  const publication = await prepareIsolatedSemanticData(dir);
  const env = {
    ...process.env,
    PORT: String(port),
    PA_BASE_URL: baseURL,
    PA_BIND_HOST: "127.0.0.1",
    PA_AUTH_SECRET: randomBytes(32).toString("hex"),
    PA_ALLOW_OPEN: "0",
    PA_AUTH_MODE: "password",
    PA_USER_PASSWORD: password,
    PA_SERVER_DATA_DIR: dir,
    PA_SEMANTIC_PACKAGE_DIR: "demo",
    PA_SEMANTIC_DATA_DIR: publication.semanticDir,
    PA_WEB_DIR: "web/dist",
    PA_AGENT_BASE_URL: mockLlm.baseUrl,
    PA_AGENT_API_KEY: "acceptance-mock-key",
    PA_AGENT_MODEL: "acceptance-mock-model",
  };
  let server;
  let browser;
  try {
    const cli = (name, ...args) =>
      execFileSync(process.execPath, [`server/src/cli/${name}.ts`, ...args], {
        cwd: root,
        env,
        encoding: "utf8",
      });
    cli("seed_demo", "--packs-only");
    cli("create_user", adminEmail, "验收管理员", "admin", "--all-packs");
    cli("create_user", zeroPackAdminEmail, "零包管理员", "admin");
    const [dashboardId, reportId] = cli("seed_demo", adminEmail).trim().split("\n").slice(-2);
    const apiKey = cli("issue_key", adminEmail, "acceptance-mcp").trim();
    const dashboard = { id: dashboardId, title: "演示经营看板 · 经营总览" };
    const report = { id: reportId, title: "演示定稿汇报 · 组织健康" };

    const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
    browser = await chromium.launch({
      executablePath:
        process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ||
        (existsSync(chrome) ? chrome : undefined),
    });
    const errors = [];
    async function newPage(options = {}) {
      const context = await browser.newContext({
        baseURL,
        acceptDownloads: true,
        viewport: { width: 1440, height: 960 },
        ...options,
      });
      context.on("console", (msg) => {
        if (msg.type() === "error") {
          console.error("[BROWSER console.error]", msg.text());
          errors.push(`console.error: ${msg.text()}`);
        }
      });
      context.on("page", (p) => {
        p.on("pageerror", (e) => {
          console.error("[BROWSER pageerror]", e.message);
          errors.push(`pageerror: ${e.message}`);
        });
        p.on("response", (res) => {
          if (res.status() >= 400) {
            const entry = `http.${res.status()}: ${res.request().method()} ${res.url()}`;
            console.error("[BROWSER http error]", entry);
            errors.push(entry);
          }
        });
      });
      context.setDefaultTimeout(15000);
      return context.newPage();
    }

    await verifyWorkEmail(newPage, env, dir);
    console.log(
      "✓ 企业邮箱登录 · STARTTLS、整封邮件粘贴、深链回跳、无密码开户、移动端 MCP 授权与凭据撤销",
    );
    server = await startServer(env);
    const admin = await newPage();
    const zeroPackAdmin = await newPage();
    const viewer = await newPage();
    const scopedUser = await newPage();

    await admin.goto("/login");
    await verifyAppIcons(admin);
    await verifyLoginLayout(admin);
    const phoneLogin = await newPage({ hasTouch: true, viewport: { width: 320, height: 640 } });
    await phoneLogin.goto("/login");
    await verifyLoginLayout(phoneLogin);
    await phoneLogin.context().close();
    await login(admin, "/units", adminEmail);
    const responsive = await newPage({
      storageState: await admin.context().storageState(),
    });
    await verifyInitialShell(newPage, await admin.context().storageState());
    await responsive.goto("/units?tab=personal");
    await button(responsive, "打开 AI 助手").click();
    await responsive.getByLabel("向 AI 助手提问").and(responsive.locator(":focus")).waitFor();
    await responsive.keyboard.press("Escape");
    await button(responsive, "打开 AI 助手侧栏").and(responsive.locator(":focus")).waitFor();
    await verifyShellAndOverlays(responsive);
    console.log("✓ 页头操作与助手位置、弹窗和抽屉进退场、焦点与减少动态效果");
    await verifyRecordLayouts(responsive);
    await verifyListLayouts(responsive);
    await verifyCompactControls(responsive);
    await verifyExploreContinuity(responsive);
    console.log("✓ 探索窄屏首列数值、切卡反馈、返回筛选与助手焦点");
    await verifyChartStyle(responsive, report);
    await verifyReportContinuity(responsive, report);
    console.log("✓ 窄屏报告目录、读写位置与演示退出层级");
    await responsive.setViewportSize({ width: 1100, height: 790 });
    console.log("✓ 管理列表对齐、窄屏布局、指标分栏与列表焦点");
    await verifyRecalculation(responsive);
    await responsive.unroute("**/_serverFn/*");
    await verifyMobileNavigation(responsive);
    await verifyThemeMenu(responsive);
    await responsive.context().close();
    console.log("✓ 连续重算 · 标题与表格不跳位、键盘焦点保留，手机上可直接访问全部模块");
    await verifyUnitsExploreAndDrilldown(admin);
    await verifyOfficialOverviews(admin);
    console.log("✓ 指标字典与探索 · 官方指标、CSV 导出、实名明细搜索排序与固定视图");

    await verifyInlineRecords(admin);
    console.log("✓ AI 名单自动展开、调整字段、收起与历史重开");

    const session = await verifyAgentDefinitionBaselineAndCertify(admin, baseURL, publication);
    console.log("✓ AI 对话 · 过程、卡片与结论、调整卡片、基线对比、认证和指标上下游");

    const briefBoard = await verifyProposalAndBriefBoard(admin, session);
    console.log("✓ AI 提案确认执行，对话存为看板");

    await verifyAttribution(admin, mockLlm);
    console.log("✓ 归因拆解 · 单维切换与扫描、整维贡献、分组筛选与返回、AI 归因卡片");

    await verifyGlobalCopilot(admin, mockLlm, dashboard);
    console.log("✓ AI 助手 · 页面上下文、@ 引用、跨页面续答、指标引用与全屏切换");

    await verifyFrictionAndProvenance(admin);
    console.log("✓ 使用记录 · 没找到的内容、经提案确认与自动查询的来源");

    await verifyLongReply(admin, mockLlm);
    console.log("✓ 长回答分段生成、阅读位置、回到最新消息");
    await verifyReadableFailure(admin, errors);
    await verifyDeterministicCapsulesAndTrend(admin, mockLlm);
    console.log(
      "✓ Deterministic parameter capsule (right-censoring) + 6-month trend ECharts (0 LLM)",
    );

    await verifyExploreQueryControls(admin, mockLlm);
    console.log(
      "✓ 探索 · 二维交叉、同列多条件、组织下钻、同比、排序、浏览器前进与后退、增减指标和上下文恢复",
    );

    const transitions = await newPage();
    await login(transitions, "/boards", adminEmail);
    await verifyDraftNavigation(transitions, dashboard);
    await verifyWorkspaceKeys(transitions, dashboardId, mockLlm);
    await verifyWorkspaceReturns(transitions, dashboardId);
    await verifyBoardFeedback(transitions);
    await verifyDraftSignOut(transitions);
    await transitions.context().close();
    console.log("✓ 前台命令归属、表单离页保护、多跳返回和首轮会话交接");
    await verifyBoardRoundTrip(admin, dashboard);
    console.log("✓ 看板进入探索再返回，保留环比、团队共享范围和搜索词");
    await verifyPalette(admin, dashboard.title, dashboard.id);
    console.log("✓ Cmd+K palette navigates to boards");

    await verifyConsent(admin, baseURL);
    console.log("✓ Server-verified OAuth consent with client_id & redirect_uri");

    await verifyAgentReportEdit(admin);
    console.log("✓ 月报协作 · 保存后提问、重复段落精确改写、确认前后草稿与手改回读");
    await verifyAgentReportRevision(admin);
    console.log("✓ 月报协作 · 合并换图与重排，连续直接改稿，保留焦点并刷新核对");
    await verifyDocumentAutosave(admin);
    await verifyArchivedDraft(admin, errors);
    await verifyBoardsAndFreezeCow(admin, dashboard, report);
    console.log("✓ 看板 · 12 列拖放与撤销、趋势平移、同比、演示、Markdown、定稿副本与版本隔离");

    const boardPath = `/boards/${dashboard.id}`;
    await verifyAdminAndViewer(admin, viewer, scopedUser, boardPath, errors);
    console.log(
      "✓ 系统管理 · 数据权限包、列/表/组织隔离、明细字段授权、数据与发布、业务术语、使用记录与访问控制",
    );

    await verifyPermissionConvergence(admin, zeroPackAdmin, report, errors);
    console.log(
      "✓ 权限收敛 · SPA 无刷新缓存失效与恢复、零权限包管理员控制面、保留源规则与 409 并发锁",
    );

    // One key carries the whole flow, as a real client's does, so a limit too tight for it fails here.
    const mcpCall = await mcpClient(baseURL, apiKey);
    await verifyMcpAndWidget(admin, baseURL, mcpCall);
    console.log(
      "✓ Unified /mcp: console record links, no inspect_records, cryptographic widget_token, rerun token minting, widget token relay & attribution",
    );

    await verifyTrendStyle(admin, mcpCall);
    console.log("✓ 报告折线与柱图同步读数、紧凑年份、复制及定稿");
    await verifyMultiVintageDriftAndUpgrade(admin, report, briefBoard, publication, mcpCall);
    console.log(
      "✓ Multi-vintage publication switch: drift detection, numeric delta sheet, single-tile upgrade & reload isolation",
    );

    const mobile = await newPage({
      hasTouch: true,
      storageState: await admin.context().storageState(),
    });
    await verifyTouchCatalogs(mobile, dashboardId);
    await verifyMobileAndDarkTheme(mobile, boardPath);
    console.log("✓ Mobile viewport & dark theme verification");

    assert.deepEqual(errors, [], `Unexpected browser/network errors:\n${errors.join("\n")}`);
    console.log("ALL E2E ACCEPTANCE CHECKS PASSED (0 browser & HTTP>=400 errors)");
  } finally {
    await browser?.close();
    await stopServer(server);
    await mockLlm.close();
    await rm(dir, { recursive: true, force: true });
  }
}

await main();
