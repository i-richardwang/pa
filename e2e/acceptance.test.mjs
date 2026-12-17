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
const adminEmail = "admin@example.test";
const viewerEmail = "viewer@example.test";
const savedTitle = "验收卡片 · 在职人数";

const MODEL_TOOLS = [
  "analyze",
  "crystallize",
  "discover_workspace",
  "manage_artifacts",
  "show_crystal_card",
];
const APP_TOOLS = ["compare_baseline", "export_csv", "inspect_records", "rerun_card"];

const button = (scope, name) => scope.getByRole("button", { name, exact: true });

/** A CrystalBox card that finished (re)computing inside `scope`. */
const readyCard = (scope) => scope.locator('article[aria-busy="false"]').first();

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

async function verifyUnitsAndStudio(page) {
  await page.getByRole("tablist", { name: "积木库" }).waitFor();
  const unitRow = page.getByRole("row").filter({ hasText: "在职人数（按组织）" });
  await button(unitRow, "运行").click();
  await page.waitForURL(
    (url) => url.pathname === "/studio" && url.searchParams.get("unit") === "active_headcount",
  );
  const stage = page.getByRole("main", { name: "卡片舞台" });
  const card = readyCard(stage);
  await card.getByRole("heading", { name: "在职人数（按组织）" }).waitFor();
  await card.locator('[data-trust="certified"]').waitFor();

  const download = page.waitForEvent("download");
  await button(card, "导出 CSV").click();
  assert.match((await download).suggestedFilename(), /\.csv$/);

  const drillable = card.locator('button[title="查看构成记录"]');
  if ((await drillable.count()) > 0) {
    await drillable.first().click();
    const sheet = page.getByRole("dialog", { name: "构成记录" });
    await sheet.locator("tbody tr").first().waitFor();
    await page.keyboard.press("Escape");
    await sheet.waitFor({ state: "hidden" });
  }

  await button(stage, "存为卡片").click();
  const dialog = page.getByRole("dialog", { name: "存为卡片" });
  await dialog.getByLabel("卡片标题").fill(savedTitle);
  await dialog.getByRole("radio", { name: "团队共享" }).click();
  await button(dialog, "保存卡片").click();
  await dialog.waitFor({ state: "hidden" });

  await page.goto("/units?tab=artifacts");
  const artifactRow = page.getByRole("row").filter({ hasText: savedTitle });
  await button(artifactRow, savedTitle).click();
  await page.waitForURL((url) => url.pathname === "/studio" && url.searchParams.has("artifact"));
  await readyCard(stage).getByRole("heading").first().waitFor();
  await stage.getByText(/^逻辑 /).waitFor();

  await page.goto("/units?tab=sources");
  await page.getByText("员工月末快照").first().waitFor();

  await page.goto("/studio");
  const launcher = page.getByRole("region", { name: "官方积木速选" });
  await launcher.getByLabel("搜索官方积木").fill("敬业度");
  await launcher
    .getByRole("button", { name: /敬业度/ })
    .first()
    .click();
  await readyCard(stage)
    .getByRole("heading", { name: /敬业度/ })
    .waitFor();
}

async function verifyAgentRoute(page, baseURL) {
  const anonymous = await fetch(`${baseURL}/api/agent/stream`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message: "在职人数是多少？" }),
  });
  assert.equal(anonymous.status, 401);

  const unconfigured = await page.request.post("/api/agent/stream", {
    data: { message: "在职人数是多少？" },
  });
  assert.equal(unconfigured.status(), 503);
  assert.equal((await unconfigured.json()).error.code, "SERVICE_UNAVAILABLE");
}

async function verifyPalette(page, dashboardTitle, dashboardId) {
  await page.goto("/studio");
  await page.getByRole("region", { name: "官方积木速选" }).waitFor();
  await page.keyboard.press("ControlOrMeta+k");
  const search = page.getByRole("combobox", { name: "全局搜索" });
  await search.fill(dashboardTitle.slice(0, 6));
  await page
    .getByRole("option", { name: new RegExp(dashboardTitle.slice(0, 6)) })
    .first()
    .click();
  await page.waitForURL(`/boards/${dashboardId}`);
}

async function verifyConsent(page, base) {
  await page.goto("/consent?client_id=unverified");
  await page
    .getByText(/授权请求无效|无法验证/)
    .first()
    .waitFor();
  assert.ok(!(await page.locator("body").innerText()).includes("unverified"));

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
  const res = await page.request.get(`/api/auth/oauth2/authorize?${query}`, { maxRedirects: 0 });
  const location = res.headers().location ?? (await res.json()).url;
  assert.equal(new URL(location, base).pathname, "/consent");
  await page.goto(location);
  await page.getByText("Acceptance client").first().waitFor();
  await page.getByText(client.client_id).first().waitFor();
  await page.getByText(redirect).first().waitFor();
  assert.ok(await button(page, "允许访问").isEnabled());
}

async function verifyBoards(page, dashboard, report) {
  await page.goto("/boards");
  await page.getByRole("link", { name: dashboard.title }).waitFor();
  await page.getByRole("link", { name: report.title }).waitFor();

  await page.getByRole("link", { name: dashboard.title }).click();
  await page.waitForURL(`/boards/${dashboard.id}`);
  const tile = page.getByRole("region", { name: "各组织在职人数" });
  await readyCard(tile).getByRole("heading").first().waitFor();

  await page.getByRole("switch", { name: "查看最新版本" }).click();
  await readyCard(tile).getByRole("heading").first().waitFor();
  await button(page, "重置").click();

  await button(page, "添加卡片").first().click();
  const addDialog = page.getByRole("dialog", { name: "添加卡片" });
  await addDialog.getByLabel("搜索已存卡片").fill("验收卡片");
  await addDialog.getByRole("button", { name: new RegExp(savedTitle) }).click();
  await addDialog.waitFor({ state: "hidden" });
  await readyCard(page.getByRole("region", { name: savedTitle })).waitFor();

  await button(page, "添加文本").click();
  const textDialog = page.getByRole("dialog", { name: "添加文本瓦片" });
  await textDialog
    .getByLabel("内容（支持 Markdown）")
    .fill('**验收文本**\n\n<img src="x" onerror="window.__pwned = true">');
  await button(textDialog, "保存").click();
  await textDialog.waitFor({ state: "hidden" });
  const textTile = page.getByRole("region", { name: "文本" }).filter({ hasText: "验收文本" });
  await textTile.locator("strong", { hasText: "验收文本" }).waitFor();
  assert.equal(await textTile.locator("img").count(), 0, "Markdown tiles must not render raw HTML");
  assert.equal(await page.evaluate(() => window.__pwned), undefined);

  await page.reload();
  await readyCard(page.getByRole("region", { name: savedTitle })).waitFor();

  await page.goto(`/boards/${report.id}`);
  await page.getByText("定稿汇报").first().waitFor();
  await readyCard(page.getByRole("region", { name: "编制缺口（定稿）" })).waitFor();
  assert.equal(await button(page, "冻结为汇报").count(), 0);

  await page.goto("/boards");
  await button(page, "新建画布").first().click();
  const createDialog = page.getByRole("dialog", { name: "新建画布" });
  await createDialog.getByRole("textbox").first().fill("验收临时画布");
  await button(createDialog, "创建").click();
  await page.waitForURL(/\/boards\/[^/?]+$/);
  await page.getByText("画布还是空的").waitFor();
  await button(page, "归档").click();
  await page.waitForURL("/boards");
  await page.getByRole("link", { name: dashboard.title }).waitFor();
  assert.equal(await page.getByRole("link", { name: "验收临时画布" }).count(), 0);
}

async function verifyAdminAndViewer(admin, viewer, boardPath) {
  await admin.goto("/admin?tab=users");
  await admin.getByText(adminEmail).waitFor();

  const adminRow = admin.getByRole("row").filter({ hasText: adminEmail });
  await adminRow.getByRole("button", { name: /成员操作/ }).click();
  const selfBanItem = admin.getByRole("menuitem", { name: /不能封禁当前登录账号/ });
  await selfBanItem.waitFor();
  assert.equal(
    await selfBanItem.getAttribute("aria-disabled"),
    "true",
    "Admin must not be able to ban themselves",
  );
  await admin.keyboard.press("Escape");

  await button(admin, "新建用户").click();
  const dialog = admin.getByRole("dialog", { name: "新建用户" });
  await dialog.getByLabel("姓名").fill("验收成员");
  await dialog.getByLabel("邮箱").fill(viewerEmail);
  await dialog.getByLabel(/初始密码/).fill(password);
  const scopeSelect = dialog.getByRole("combobox").filter({ hasText: /组织/ }).first();
  if (!(await scopeSelect.innerText()).includes("全部组织")) {
    await scopeSelect.click();
    await admin.getByRole("option", { name: "全部组织" }).click();
  }
  await button(dialog, "创建用户").click();
  await dialog.waitFor({ state: "hidden" });
  await admin.getByText(viewerEmail).waitFor();

  await login(viewer, boardPath, viewerEmail);
  await readyCard(viewer.getByRole("region", { name: "各组织在职人数" })).waitFor();
  await viewer.goto("/admin");
  await viewer.getByText("仅管理员可访问系统管理").waitFor();
  assert.equal(await viewer.locator('a[href="/admin"]').count(), 0);

  await admin.goto("/admin?tab=governance");
  await admin.getByRole("heading", { name: "数据源水位" }).waitFor();
  await admin.getByText("员工月末快照").first().waitFor();

  await admin.goto("/admin?tab=terms");
  await admin.getByText("月末在职人数").first().waitFor();

  await admin.goto("/admin?tab=feedback");
  await admin.getByRole("tablist", { name: "系统管理模块" }).waitFor();

  await admin.goto("/admin?tab=audit");
  await admin.getByRole("heading", { name: "调用明细" }).waitFor();
  await admin
    .getByRole("cell", { name: /^(分析|存为卡片)$/ })
    .first()
    .waitFor();

  await admin.goto("/admin?tab=users");
  const viewerRow = admin.getByRole("row").filter({ hasText: viewerEmail });
  await viewerRow.getByRole("button", { name: /成员操作/ }).click();
  await admin.getByRole("menuitem", { name: "封禁账号" }).click();
  const banAlert = admin.getByRole("alertdialog");
  await banAlert.waitFor();
  await button(banAlert, "确认封禁").click();
  await banAlert.waitFor({ state: "hidden" });
  await viewerRow.getByText("已封禁").waitFor();

  await viewer.goto(boardPath);
  await viewer.waitForURL(/\/login\?redirect=/);
}

async function verifyMcpAndWidget(page, baseURL, apiKey) {
  const anonymous = await fetch(`${baseURL}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  assert.equal(anonymous.status, 401);
  assert.match(anonymous.headers.get("www-authenticate") ?? "", /resource_metadata/);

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

  await mcpCall("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "acceptance", version: "1.0.0" },
  });

  const { tools } = (await mcpCall("tools/list")).result;
  const visibility = (tool) => tool._meta?.ui?.visibility ?? ["model"];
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

  const analyzed = await mcpCall("tools/call", {
    name: "analyze",
    arguments: { mode: "certified", unit_id: "active_headcount", clock: { kind: "latest" } },
  });
  const runId = analyzed.result.structuredContent?.run_id;
  assert.ok(runId, `MCP analyze should return run_id: ${JSON.stringify(analyzed).slice(0, 600)}`);

  const shown = await mcpCall("tools/call", {
    name: "show_crystal_card",
    arguments: { run_id: runId },
  });
  assert.equal(shown.result._meta.payload.run_id, runId);
  assert.ok(
    !JSON.stringify(shown.result.content).includes('"rows"'),
    "Card rows stay in private _meta, out of the model-visible content",
  );

  const exported = await mcpCall("tools/call", {
    name: "export_csv",
    arguments: { run_id: runId },
  });
  assert.match(exported.result.structuredContent.filename, /\.csv$/);

  const resource = await mcpCall("resources/read", { uri: "ui://pa/crystal.html" });
  assert.match(resource.result.contents[0].text, /<!doctype html>/i);

  const crystalHtml = await readFile(new URL("../web/dist/widget/crystal.html", import.meta.url));
  await page.route("**/test-widget-host", (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html><main></main>" }),
  );
  await page.route("**/widget/crystal.html", (route) =>
    route.fulfill({ contentType: "text/html", body: crystalHtml }),
  );
  await page.goto("/test-widget-host");
  await page.evaluate((meta) => {
    const frame = document.createElement("iframe");
    frame.title = "crystal";
    frame.style.width = "720px";
    frame.style.height = "560px";
    addEventListener("message", (e) => {
      if (e.source !== frame.contentWindow || e.origin !== location.origin) return;
      const send = (msg) => e.source.postMessage({ jsonrpc: "2.0", ...msg }, e.origin);
      if (e.data.method === "ui/initialize") {
        send({
          id: e.data.id,
          result: {
            protocolVersion: e.data.params.protocolVersion,
            hostInfo: { name: "Acceptance", version: "1" },
            hostCapabilities: { openLinks: {} },
            hostContext: { theme: "light" },
          },
        });
      } else if (e.data.method === "ui/notifications/initialized") {
        send({ method: "ui/notifications/tool-result", params: { content: [], _meta: meta } });
      }
    });
    frame.src = "/widget/crystal.html";
    document.body.append(frame);
  }, shown.result._meta);
  const widget = page.frameLocator('iframe[title="crystal"]');
  await widget.getByRole("heading", { name: "在职人数（按组织）" }).waitFor();
}

async function verifyMobileAndDarkTheme(page, boardPath) {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(boardPath);
  await readyCard(page).waitFor();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  assert.ok(overflow <= 4, `Mobile board should not horizontally overflow (got ${overflow}px)`);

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
    // The acceptance run covers the quick-launcher Studio; the agent loop has its own tests.
    PA_AGENT_BASE_URL: "",
    PA_AGENT_API_KEY: "",
    PA_AGENT_MODEL: "",
  };
  let server;
  let browser;
  try {
    const cli = (name, ...args) =>
      execFileSync(process.execPath, [`server/dist/cli/${name}.js`, ...args], {
        cwd: root,
        env,
        encoding: "utf8",
      });
    cli("create_user", adminEmail, "验收管理员", "admin");
    const [dashboardId, reportId] = cli("seed_demo", adminEmail).trim().split("\n").slice(-2);
    const apiKey = cli("issue_key", adminEmail, "acceptance-mcp").trim();
    const dashboard = { id: dashboardId, title: "演示经营看板 · 人员分析" };
    const report = { id: reportId, title: "演示定稿汇报 · 组织健康" };

    server = spawn(process.execPath, ["web/serve.js"], {
      cwd: root,
      env,
      stdio: ["ignore", "inherit", "inherit"],
    });
    const deadline = Date.now() + 30000;
    while (!(await fetch(`${baseURL}/readyz`).catch(() => null))?.ok) {
      assert.ok(
        server.exitCode === null && Date.now() < deadline,
        "TanStack Start server failed readiness",
      );
      await delay(100);
    }

    const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
    browser = await chromium.launch({
      executablePath:
        process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ||
        (existsSync(chrome) ? chrome : undefined),
    });
    const errors = [];
    async function newPage() {
      const context = await browser.newContext({
        baseURL,
        acceptDownloads: true,
        viewport: { width: 1440, height: 960 },
      });
      context.on("console", (msg) => {
        if (msg.type() === "error") {
          console.error("[BROWSER console.error]", msg.text());
          errors.push(`console.error: ${msg.text()}`);
        }
      });
      context.on("page", (p) =>
        p.on("pageerror", (e) => {
          console.error("[BROWSER pageerror]", e.message);
          errors.push(`pageerror: ${e.message}`);
        }),
      );
      context.setDefaultTimeout(15000);
      return context.newPage();
    }

    const admin = await newPage();
    const viewer = await newPage();

    await login(admin, "/units", adminEmail);
    await verifyUnitsAndStudio(admin);
    console.log(
      "✓ 积木库 → 工作台: certified run, CSV export, drilldown, 3-pin save & quick launcher",
    );

    await verifyAgentRoute(admin, baseURL);
    console.log("✓ /api/agent/stream requires a session and reports an unconfigured model");

    await verifyPalette(admin, dashboard.title, dashboard.id);
    console.log("✓ Cmd+K palette navigates to boards");

    await verifyConsent(admin, baseURL);
    console.log("✓ Server-verified OAuth consent with client_id & redirect_uri");

    await verifyBoards(admin, dashboard, report);
    console.log("✓ 画布: viewport, add card & safe Markdown tile, frozen report, create & archive");

    const boardPath = `/boards/${dashboard.id}`;
    await verifyAdminAndViewer(admin, viewer, boardPath);
    console.log("✓ 系统管理: self-protection, governance, terms, audit, scoped viewer & live ban");

    await verifyMcpAndWidget(admin, baseURL, apiKey);
    console.log("✓ Unified /mcp: model/app tool split, private card payload, CSV & crystal widget");

    await verifyMobileAndDarkTheme(admin, boardPath);
    console.log("✓ Mobile viewport & dark theme verification");

    assert.deepEqual(errors, [], `Unexpected browser errors:\n${errors.join("\n")}`);
    console.log("ALL E2E ACCEPTANCE CHECKS PASSED (0 browser errors)");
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
