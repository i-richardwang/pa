import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";

const root = new URL("../", import.meta.url);
const password = randomBytes(24).toString("hex");
const adminEmail = "admin@example.test",
  viewerEmail = "viewer@example.test";
const button = (page, name) => page.getByRole("button", { name, exact: true });
async function json(page, path, body) {
  const r =
    body === undefined
      ? await page.request.get(path)
      : await page.request.post(path, { data: body });
  assert.ok(r.ok(), `${path} returned ${r.status()}`);
  return r.json();
}
async function response(page, suffix, act) {
  const [r] = await Promise.all([
    page.waitForResponse((r) => new URL(r.url()).pathname.endsWith(suffix)),
    act(),
  ]);
  assert.ok(r.ok(), `${suffix} returned ${r.status()}`);
  return r.json();
}
async function login(page, path, email) {
  await page.goto(path);
  await page.waitForURL(
    (url) => url.pathname === "/login" && url.searchParams.get("redirect") === path,
  );
  await page.getByLabel("邮箱").fill(email);
  await page.getByLabel("密码").fill(password);
  await button(page, "登录").click();
  await page.waitForURL((url) => url.pathname + url.search === path);
}
async function explore(page, cat) {
  const metric = cat.measures.find((m) => m.id === "active_headcount");
  const dim = cat.dimensions.find((d) => d.id === "organization_name");
  await button(page, "维度").click();
  await page.getByLabel("搜索目录").fill(dim.id);
  await page.getByRole("heading", { name: dim.title, exact: true }).waitFor();
  await page.locator(".facts").getByText("文本", { exact: true }).waitFor();
  const org = cat.org_directory.organizations[0];
  await page.getByLabel("搜索维度值").fill(org);
  await page.locator(".value-list").getByText(org, { exact: true }).waitFor();
  await page.getByLabel("搜索目录").fill("department_id");
  await page
    .locator(".facts")
    .getByText(cat.dimensions.find((d) => d.id === "department_name").title, { exact: true })
    .waitFor();
  await button(page, "业务术语").click();
  await page.getByLabel("搜索目录").fill(metric.title);
  await page.locator("article").getByRole("link", { name: metric.title }).click();
  await page.getByRole("heading", { name: metric.title, exact: true }).waitFor();
  await page.locator(".facts").getByText("期末值", { exact: true }).waitFor();
  await page.locator(".facts").getByText("整数 / 0", { exact: true }).waitFor();
  const first = await response(page, "/api/query/run", () =>
    page.getByRole("link", { name: "用此指标新建探索" }).click(),
  );
  assert.equal(new URL(page.url()).searchParams.get("metric"), metric.id);
  assert.ok(first.result.rows.length);
  await page
    .locator("summary")
    .getByText(cat.dimension_groups.find((g) => g.id === dim.dimension_group).title, {
      exact: true,
    })
    .click();
  await page.getByRole("checkbox", { name: dim.title, exact: true }).check();
  await button(page, "列时间覆盖 active_headcount").click();
  const run = await response(page, "/api/query/run", () => button(page, "运行查询").click());
  assert.deepEqual(run.query.dimensions, [dim.id]);
  assert.equal(run.query.columns[0].time.month, cat.as_of_month);
  assert.ok(run.result.rows.length > 1);

  const requests = [];
  const observe = (req) => {
    if (new URL(req.url()).pathname.startsWith("/api/")) requests.push(req.url());
  };
  page.on("request", observe);
  await button(page, "样式").click();
  await page.getByLabel("热力着色").selectOption({ index: 1 });
  await page.getByLabel("指标排列").selectOption("rows");
  await page.getByLabel("指标排列").selectOption("columns");
  await page.waitForLoadState("networkidle");
  page.off("request", observe);
  assert.deepEqual(requests, []);
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    button(page, "导出 CSV").click(),
  ]);
  assert.equal(await download.failure(), null);
  const csv = await readFile(await download.path(), "utf8");
  assert.ok(csv.includes(String(run.result.rows[0][dim.id])));
  const records = await response(page, "/api/query/records", () =>
    page.getByTitle("查看构成记录").first().click(),
  );
  assert.ok(records.rows.length);
  assert.ok(records.period_label);
  await page
    .getByRole("dialog")
    .getByText(
      `${records.title} · ${records.period_label} · 共 ${records.total_matched} 条 · 数据截至 ${records.data_as_of}`,
      { exact: true },
    )
    .waitFor();
  const search = String(records.rows[0][records.fields[0].member]);
  const searched = await response(page, "/api/query/records", () =>
    page.getByLabel("搜索记录").fill(search),
  );
  assert.ok(searched.rows.length > 0 && searched.total_matched <= records.total_matched);
  const sorted = await response(page, "/api/query/records", () =>
    page.locator(".records th button").first().click(),
  );
  assert.equal(sorted.total_matched, searched.total_matched);
  await button(page, "关闭").click();
  await page.getByLabel("报告标题").fill("验收报告");
  await button(page, "保存报告").click();
  await page.waitForURL(/\/reports\/[^/?]+$/);
  await page.getByText("v1", { exact: true }).waitFor();
  const reportUrl = new URL(page.url());
  const pending = Promise.withResolvers(),
    release = Promise.withResolvers();
  await page.route(
    `**/api${reportUrl.pathname}`,
    async (route) => {
      pending.resolve();
      await release.promise;
      await route.continue();
    },
    { times: 1 },
  );
  await page.getByLabel("报告标题").fill("修改后的报告");
  await button(page, "保存报告").click();
  await pending.promise;
  await page.getByLabel("报告标题").fill("保存期间继续编辑");
  const applied = page.waitForResponse(
    (r) =>
      r.request().method() === "PATCH" && new URL(r.url()).pathname === `/api${reportUrl.pathname}`,
  );
  release.resolve();
  assert.ok((await applied).ok());
  await page.getByText("报告已保存", { exact: true }).waitFor();
  assert.equal(await page.getByLabel("报告标题").inputValue(), "保存期间继续编辑");
  await Promise.all([
    page.waitForEvent("dialog").then(async (dialog) => {
      assert.equal(dialog.type(), "confirm");
      await dialog.dismiss();
    }),
    page.locator(".crumb").getByRole("link", { name: "报告与探索", exact: true }).click(),
  ]);
  assert.equal(page.url(), reportUrl.href);
  await button(page, "保存报告").click();
  await page.getByText("v3", { exact: true }).waitFor();
  await button(page, "版本历史").click();
  await page
    .getByRole("dialog")
    .locator(".row")
    .filter({ hasText: "v1 ·" })
    .getByRole("button", { name: "恢复" })
    .click();
  await page.getByText("已恢复所选版本").waitFor();
  assert.equal(await page.getByLabel("报告标题").inputValue(), "验收报告");
  const archived = await response(page, "/archive", () => button(page, "归档").click());
  assert.ok(archived.archived_at);
  const restored = await response(page, "/restore", () => button(page, "恢复报告").click());
  assert.equal(restored.archived_at, null);
  assert.equal(restored.revision, archived.revision + 1);
  await page.locator(".stage tbody tr").first().waitFor();
  return { run, records };
}
async function consent(page, base) {
  await page.goto("/consent?client_id=unverified");
  await page.getByText(/授权请求无效/).waitFor();
  assert.ok(await button(page, "允许访问").isDisabled());
  assert.ok(!(await page.locator("main").innerText()).includes("unverified"));
  const redirect = `${base}/callback`;
  const registration = await fetch(`${base}/api/auth/oauth2/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: base },
    body: JSON.stringify({
      client_name: "Acceptance client",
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
  const response = await page.request.get(`/api/auth/oauth2/authorize?${query}`, {
    maxRedirects: 0,
  });
  const location = response.headers().location ?? (await response.json()).url;
  assert.equal(new URL(location, base).pathname, "/consent");
  await page.goto(location);
  await page.getByText("Acceptance client 请求访问你的人员分析工作区。").waitFor();
  assert.ok(await button(page, "允许访问").isEnabled());
}
async function board(page, path) {
  await page.goto(path);
  await button(page, "编辑看板").click();
  await button(page, "文本卡片").click();
  await page.locator(".tile textarea").fill("## 验收说明");
  await page.getByLabel("启用组织筛选").check();
  await button(page, "保存看板").click();
  await page.getByRole("heading", { name: "验收说明" }).waitFor();
  assert.equal(
    await page.locator(".tile.text").evaluate((el) => getComputedStyle(el).borderTopWidth),
    "0px",
  );
  const changed = await response(page, "/run", () => page.getByLabel("保持报告默认").check());
  assert.equal(changed.time_override_status, "applied");
  const previous = new Date(`${changed.query.time.month}-01T00:00:00Z`);
  previous.setUTCMonth(previous.getUTCMonth() - 1);
  const month = previous.toISOString().slice(0, 7);
  const yearInput = page.getByLabel("期间年份");
  if ((await yearInput.inputValue()) !== month.slice(0, 4)) {
    await yearInput.fill(month.slice(0, 4));
    await response(page, "/run", () => yearInput.blur());
  }
  const tile = await response(page, "/run", () =>
    page.getByLabel("期间月份").selectOption(month.slice(5)),
  );
  assert.equal(tile.query.time.month, month);
  const kpi = page.locator(".tile.report .rv-kpis");
  await kpi.getByText(month, { exact: true }).waitFor();
  assert.equal(
    Number((await kpi.locator(".rv-value").innerText()).replaceAll(",", "")),
    tile.result.rows[0].active_headcount,
  );
}
async function enterpriseTree(page) {
  const departments = [];
  function add(id, name, ancestors, parent_id = ancestors.at(-1) ?? null, covered_by = ancestors) {
    departments.push({
      department_id: id,
      department_id_path: `/${[...ancestors, id].join("/")}/`,
      department_name: name,
      organization: "示例组织",
      parent_id,
      covered_by,
    });
  }
  const ancestors = [];
  for (let i = 1; i <= 6; i++) {
    add(String(i), `分部 ${i}`, [...ancestors]);
    ancestors.push(String(i));
  }
  add("moved", "跨期移动的下级", ["former", "1"], "1", []);
  for (let i = 0; i < 5000; i++) add(`team${i}`, `小组 ${i}`, ancestors);
  await page.route("**/api/catalog/org-directory", (route) =>
    route.fulfill({ json: { organizations: ["示例组织"], departments } }),
  );
  await page.goto("/admin");
  await button(page, "新建用户").click();
  const dialog = page.getByRole("dialog"),
    tree = dialog.getByRole("region", { name: "部门树" });
  const expand = button(tree, "展开分部 1");
  await expand.waitFor();
  assert.equal(await expand.getAttribute("aria-expanded"), "false");
  assert.equal(await tree.getByRole("checkbox").count(), 1);
  await expand.click();
  assert.equal(await button(tree, "收起分部 1").getAttribute("aria-expanded"), "true");
  await tree.getByRole("checkbox", { name: "分部 1", exact: true }).check();
  await tree.getByRole("checkbox", { name: "跨期移动的下级" }).waitFor();
  assert.equal(await tree.getByText("已含于上级", { exact: true }).count(), 1);
  await button(tree, "收起分部 1").click();
  const search = dialog.getByLabel("搜索组织或部门");
  await search.fill("小组 4999");
  await tree.getByRole("checkbox", { name: "小组 4999", exact: true }).check();
  assert.equal(await tree.getByRole("checkbox").count(), 7);
  await button(dialog, "移除部门小组 4999").click();
  assert.equal(
    await tree.getByRole("checkbox", { name: "小组 4999", exact: true }).isChecked(),
    false,
  );
  await search.fill("小组");
  await tree.getByText(/细化搜索/).waitFor();
  assert.equal(await tree.getByRole("checkbox").count(), 200);
  await button(dialog, "清除选择").click();
  await search.fill("");
  assert.equal(await tree.getByRole("checkbox").count(), 1);
  assert.equal(
    await tree.getByRole("checkbox", { name: "分部 1", exact: true }).isChecked(),
    false,
  );
  for (let i = 1; i <= 6; i++) await button(tree, `展开分部 ${i}`).click();
  const teams = tree.getByRole("checkbox", { name: /^小组 / });
  const firstPage = await teams.count();
  assert.ok(firstPage > 0 && firstPage <= 200);
  const remaining = departments.length - (await tree.getByRole("checkbox").count());
  await button(tree, `显示更多（还有 ${remaining} 个部门）`).click();
  assert.equal(await teams.count(), firstPage + 200);
  await page.unroute("**/api/catalog/org-directory");
}
async function governance(page, viewer, cat, boardPath) {
  await page.goto("/admin");
  await button(page, "新建用户").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("姓名").fill("验收成员");
  await dialog.getByLabel("邮箱").fill(viewerEmail);
  await dialog.getByLabel("密码").fill(password);
  await dialog.getByLabel("组织范围").selectOption("all");
  await button(dialog, "保存用户").click();
  const row = page.getByRole("row").filter({ hasText: viewerEmail });
  await button(row, "编辑权限").click();
  assert.equal(await dialog.locator("textarea").count(), 0);
  await dialog.getByLabel("组织范围").selectOption("scoped");
  const org = cat.org_directory.organizations[0];
  const dept = cat.org_directory.departments.find((d) => d.organization === org);
  await dialog.getByLabel("搜索组织或部门").fill(String(dept.department_name));
  const deptBox = dialog
    .getByRole("checkbox", { name: String(dept.department_name), exact: true })
    .first();
  await deptBox.check();
  await dialog.getByLabel("搜索组织或部门").fill(org);
  await dialog.getByRole("checkbox", { name: org, exact: true }).check();
  await button(dialog, "保存用户").click();
  await dialog.waitFor({ state: "hidden" });
  await login(viewer, boardPath, viewerEmail);
  const principal = await json(viewer, "/api/me");
  assert.deepEqual(principal.orgScope.department_ids, [dept.department_id]);
  const scoped = await json(viewer, "/api/catalog");
  assert.deepEqual(scoped.org_directory.organizations, [org]);
  assert.ok(scoped.measures.length < cat.measures.length);
  await viewer.locator(".orgpicker summary").click();
  await viewer.getByRole("checkbox", { name: org, exact: true }).waitFor();
  assert.equal(
    await viewer
      .getByRole("checkbox", { name: cat.org_directory.organizations[1], exact: true })
      .count(),
    0,
  );
  const query = {
    dimensions: ["organization_name"],
    time: { kind: "latest_month" },
    columns: [{ kind: "metric", metric: "active_headcount", key: "count" }],
  };
  const scopedRun = await json(viewer, "/api/query/run", { query });
  assert.deepEqual(
    scopedRun.result.rows.map((r) => r.organization_name),
    [org],
  );
  await viewer.goto("/admin");
  await viewer.getByRole("heading", { name: "无权访问管理页面" }).waitFor();
  assert.equal(await viewer.locator('nav a[href="/admin"]').count(), 0);

  await button(page, "数据能力地图").click();
  for (const lane of ["dimension_groups", "datasets", "domains"]) {
    await page.locator(`.react-flow__node[data-id^="${lane}/"]`).first().waitFor();
  }
  await page.locator('.react-flow__node[data-id^="datasets/"]').first().click();
  await page.locator(".profile-panel a").first().waitFor();
  const connected = page.locator('.react-flow__edge-path[style*="--pa-accent"]').first();
  await connected.waitFor({ state: "attached" });
  assert.equal(await connected.evaluate((path) => getComputedStyle(path).strokeWidth), "3px");
  const topic = "验收业务术语",
    detail = "来自缺口反馈的业务背景";
  await json(viewer, "/api/feedback", { ask: topic, detail });
  await json(viewer, "/api/feedback", { ask: "另一个缺口", detail });
  await button(page, "缺口反馈").click();
  const other = page.locator(".feedback-item").filter({ hasText: "另一个缺口" });
  await other.getByLabel("处理说明").fill("保留反馈");
  await button(other, "拒绝").click();
  await other.waitFor({ state: "hidden" });
  await button(page, "转为业务术语").click();
  assert.equal(await dialog.getByLabel("术语名称").inputValue(), topic);
  assert.equal(await dialog.getByLabel("业务背景").inputValue(), detail);
  await dialog.getByLabel("定义", { exact: true }).fill("验收定义");
  await dialog.getByLabel("搜索成员").fill("organization_name");
  await dialog.getByRole("checkbox", { name: /organization_name/ }).check();
  await button(dialog, "保存术语").click();
  await dialog.waitFor({ state: "hidden" });
  await page.getByLabel("反馈状态").selectOption("accepted");
  await page.locator(".feedback-item").getByRole("heading", { name: topic }).waitFor();
  await button(page, "使用概览").click();
  await page.getByLabel("统计周期").selectOption("30");
  await page
    .getByRole("row")
    .filter({ hasText: "run_query" })
    .getByText("ok", { exact: true })
    .waitFor();
  await page.goto("/catalog");
  await button(page, "业务术语").click();
  await page.getByLabel("搜索目录").fill(topic);
  await button(page, "编辑术语").click();
  await dialog.getByLabel("定义", { exact: true }).fill("修订后的定义");
  await button(dialog, "保存术语").click();
  await page.getByText("修订后的定义", { exact: true }).waitFor();
  await button(page, "归档术语").click();
  await page.getByText("未找到业务术语").waitFor();
  await page.getByLabel("已归档").check();
  await button(page, "恢复术语").click();
  await page.getByText("未找到业务术语").waitFor();
  await page.getByLabel("已归档").uncheck();
  await page.locator('article a[href*="member=organization_name"]').click();
  await page.getByRole("heading", { name: "维度值预览" }).waitFor();
  await page.goto("/admin");
  await button(row, "封禁").click();
  await row.getByText("已封禁", { exact: true }).waitFor();
  assert.equal((await viewer.request.get("/api/me")).status(), 401);
  await viewer.goto(boardPath);
  await viewer.waitForURL(/\/login\?redirect=/);
}
async function widgets(page, { run, records }) {
  await page.route("**/test-widget-host", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><link rel="icon" href="data:,"><main></main>',
    }),
  );
  await page.goto("/test-widget-host");
  await page.evaluate(
    ({ run, records }) => {
      const frames = new Map();
      addEventListener("message", (e) => {
        const payload = frames.get(e.source);
        if (!payload || e.origin !== location.origin) return;
        const send = (msg) => e.source.postMessage({ jsonrpc: "2.0", ...msg }, e.origin);
        if (e.data.method === "ui/initialize") {
          send({
            id: e.data.id,
            result: {
              protocolVersion: e.data.params.protocolVersion,
              hostInfo: { name: "Acceptance", version: "1" },
              hostCapabilities: {},
              hostContext: { theme: "light" },
            },
          });
        } else if (e.data.method === "ui/notifications/initialized") {
          send({
            method: "ui/notifications/tool-result",
            params: { content: [], _meta: { payload } },
          });
        }
      });
      for (const [name, payload] of Object.entries({ result: run, records })) {
        const frame = document.createElement("iframe");
        frame.title = name;
        frame.src = `/widget/${name}.html`;
        document.body.append(frame);
        frames.set(frame.contentWindow, payload);
      }
    },
    { run, records },
  );
  const result = page.frameLocator('iframe[title="result"]');
  await result.locator("tbody tr").first().waitFor();
  await page
    .frameLocator('iframe[title="records"]')
    .getByRole("button", { name: "查看", exact: true })
    .first()
    .waitFor();
  const link = result.getByRole("link", { name: /在控制台打开/ });
  assert.equal(new URL(await link.getAttribute("href")).searchParams.get("from_run"), run.run_id);
  const [explorer] = await Promise.all([page.waitForEvent("popup"), link.click()]);
  await explorer.locator(".stage tbody tr").first().waitFor();
  assert.equal(new URL(explorer.url()).searchParams.get("from_run"), run.run_id);
}
async function main() {
  const socket = createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = socket.address().port;
  await new Promise((resolve) => socket.close(resolve));
  const baseURL = `http://127.0.0.1:${port}`;
  const dir = await mkdtemp(join(tmpdir(), "pa-acceptance-"));
  const env = {
    ...process.env,
    PORT: String(port),
    PA_BASE_URL: baseURL,
    PA_BIND_HOST: "127.0.0.1",
    PA_AUTH_SECRET: randomBytes(32).toString("hex"),
    PA_ALLOW_OPEN: "0",
    PA_USER_PASSWORD: password,
    PA_SERVER_DATA_DIR: dir,
    PA_SEMANTIC_PACKAGE_DIR: "demo",
    PA_SEMANTIC_DATA_DIR: process.env.PA_DEMO_DATA_DIR || "data/demo_semantic_data",
    PA_WEB_DIR: "web/dist",
    PA_POLL_INTERVAL_MS: "0",
  };
  let server, browser;
  try {
    const cli = (name, ...args) =>
      execFileSync(process.execPath, [`server/dist/cli/${name}.js`, ...args], {
        cwd: root,
        env,
        encoding: "utf8",
      });
    cli("create_user", adminEmail, "验收管理员", "admin");
    const boardId = cli("seed_demo", adminEmail).trim().split("\n").at(-1);
    server = spawn(process.execPath, ["server/dist/index.js"], {
      cwd: root,
      env,
      stdio: ["ignore", "inherit", "inherit"],
    });
    const deadline = Date.now() + 30000;
    while (!(await fetch(`${baseURL}/readyz`).catch(() => null))?.ok) {
      assert.ok(server.exitCode === null && Date.now() < deadline, "Server failed readiness");
      await delay(100);
    }
    const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
    browser = await chromium.launch({
      executablePath:
        process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ||
        (existsSync(chrome) ? chrome : undefined),
    });
    const errors = [];
    async function page() {
      const context = await browser.newContext({ baseURL, viewport: { width: 1440, height: 960 } });
      context.on("console", (msg) => {
        if (msg.type() === "error") errors.push(msg.text());
      });
      context.on("page", (page) => page.on("pageerror", (e) => errors.push(e.message)));
      context.setDefaultTimeout(8000);
      return context.newPage();
    }
    const admin = await page(),
      viewer = await page();
    await login(admin, "/catalog", adminEmail);
    const catalog = await json(admin, "/api/catalog");
    const results = await explore(admin, catalog);
    console.log("Passed catalog, exploration, export, drilldown and revisions");
    const org_filter = { organizations: [catalog.org_directory.organizations[0]] };
    const scoped = await json(admin, "/api/query/run", { query: results.run.query, org_filter });
    await admin.goto(`/explore?from_run=${scoped.run_id}`);
    await admin.getByRole("button", { name: /移除临时组织范围/ }).waitFor();
    const rerun = await response(admin, "/api/query/run", () => button(admin, "运行查询").click());
    assert.deepEqual(rerun.result.rows, scoped.result.rows);
    assert.deepEqual(
      (await json(admin, `/api/query/runs/${rerun.run_id}`)).metadata.org_filter,
      org_filter,
    );
    await admin.getByRole("button", { name: /移除临时组织范围/ }).click();
    await admin.getByText("条件已更改，运行后更新结果。").waitFor();
    await consent(admin, baseURL);
    console.log("Passed scoped run replay and server-verified OAuth consent");
    const boardPath = `/boards/${boardId}`;
    await board(admin, boardPath);
    await admin.goto("/explore?metric=q12_respondent_count");
    await admin.getByLabel("时间模式").selectOption({ label: "观测期次" });
    await admin.getByLabel("观测期次", { exact: true }).waitFor();
    await enterpriseTree(admin);
    await governance(admin, viewer, catalog, boardPath);
    console.log("Passed board filters, scoped viewer, governance and session revocation");
    await widgets(admin, results);
    assert.deepEqual(errors, []);
    console.log("Passed MCP App iframes and deep link; 0 console errors, 0 page errors");
  } finally {
    await browser?.close();
    if (server && server.exitCode === null && server.signalCode === null) {
      const stopped = once(server, "exit");
      server.kill("SIGTERM");
      await stopped;
    }
    await rm(dir, { recursive: true, force: true });
  }
}
await main();
