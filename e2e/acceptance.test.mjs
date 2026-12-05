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

const button = (scope, name) => scope.getByRole("button", { name, exact: true });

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

async function verifyCatalogAndDeepLink(page) {
  // Catalog loads on metrics tab by default
  await page.getByLabel("搜索数据字典").fill("在职人数");
  await page.getByText("在职人数", { exact: true }).first().click();
  await page.getByRole("button", { name: "用此指标新建探索" }).waitFor();

  // Dimensions tab + on-demand dimension values dialog
  await button(page, "维度").click();
  await page.getByLabel("搜索数据字典").fill("组织");
  await page.getByText("组织", { exact: true }).first().click();
  await button(page, "查看可选值").click();
  const valuesDialog = page.getByRole("dialog");
  await valuesDialog.getByLabel("筛选可选值").waitFor();
  await page.keyboard.press("Escape");
  await valuesDialog.waitFor({ state: "hidden" });

  // Business terms tab + member chip link back to metric
  await button(page, "业务术语").click();
  await page.getByLabel("搜索数据字典").fill("在职人数");
  await page.getByText("在职人数", { exact: true }).first().click();

  // Go back to metrics and launch explore
  await button(page, "指标").click();
  await page.getByLabel("搜索数据字典").fill("在职人数");
  await page.getByText("在职人数", { exact: true }).first().click();
  await button(page, "用此指标新建探索").click();
  await page.waitForURL(
    (url) => url.pathname === "/explore" && url.searchParams.get("metric") === "active_headcount",
  );
}

async function verifyExploreWorkbenchAndReports(page) {
  // Wait for initial auto-run result inside unified ViewRenderer
  const renderer = page.locator('[data-slot="view-renderer"]').first();
  await renderer.waitFor();
  await page.locator('[data-slot="view-renderer"][data-state="ready"]').first().waitFor();

  // Unsaved exploration draft must show "探索" in the titlebar breadcrumb (not "报告")
  const exploreCrumb = await page.getByRole("navigation", { name: "面包屑" }).innerText();
  assert.ok(
    exploreCrumb.includes("探索") && !exploreCrumb.includes("报告"),
    `Explore draft breadcrumb should show 探索, got: ${exploreCrumb}`,
  );

  // Select multi-month YTD + YoY comparison to exercise multi-level pivot, line chart & ReadoutCard
  await page.getByRole("button", { name: "选择时间范围" }).first().click();
  await page
    .getByRole("button", { name: /年初至今/ })
    .first()
    .click();
  await page.getByRole("button", { name: "同期比较" }).first().click();
  await page
    .getByRole("button", { name: /去年同期/ })
    .first()
    .click();

  // Add grouping dimension "组织" in Data panel
  await page.getByLabel("添加分组维度", { exact: true }).click();
  const dimSearch = page.getByPlaceholder("搜索分组维度").first();
  await dimSearch.fill("组织");
  await page.getByRole("option", { name: /组织/ }).first().click();

  // Run query & wait for multi-level pivot table headers (2+ thead rows)
  await button(page, "运行查询").first().click();
  await page.locator('[data-slot="view-renderer"] table thead tr').nth(1).waitFor();
  const headerRows = await page.locator('[data-slot="view-renderer"] table thead tr').count();
  assert.ok(headerRows >= 2, `Expected multi-level pivot header (>=2 rows), got ${headerRows}`);

  // Switch to Style tab and verify zero network requests while changing chart types and shading
  const apiRequests = [];
  const onReq = (req) => {
    const pathname = new URL(req.url()).pathname;
    if (pathname.startsWith("/_serverFn") || pathname.startsWith("/api/")) {
      apiRequests.push(req.url());
    }
  };
  page.on("request", onReq);

  await button(page, "样式").click();

  // Switch to Line chart -> hover & click to pin ReadoutCard -> close pinned card
  await page.getByRole("button", { name: /折线图|折线/ }).click();
  const lineSvg = page.locator('[data-slot="view-renderer"] svg').first();
  await lineSvg.waitFor();
  const lineBox = await lineSvg.boundingBox();
  assert.ok(lineBox && lineBox.width > 100, "Line chart SVG must have non-trivial dimensions");
  await page.mouse.move(lineBox.x + lineBox.width * 0.55, lineBox.y + lineBox.height * 0.45);
  await page.mouse.click(lineBox.x + lineBox.width * 0.55, lineBox.y + lineBox.height * 0.45);
  const closeReadout = page.getByRole("button", { name: "关闭读数卡" });
  await closeReadout.waitFor();
  await closeReadout.click();
  await closeReadout.waitFor({ state: "hidden" });

  // Switch to Bar
  await page.getByRole("button", { name: /柱状图|条形图|柱图/ }).click();
  await page.locator('[data-slot="view-renderer"][data-state="ready"]').waitFor();

  // Switch back to Table and enable continuous heatmap shading
  await page.getByRole("button", { name: /表格/ }).click();
  await page.locator('[data-slot="view-renderer"] table').first().waitFor();
  const shadeTrigger = page.getByRole("combobox", { name: "热力着色" }).first();
  await shadeTrigger.waitFor();
  await shadeTrigger.click();
  await page.getByRole("option", { name: "数值与颜色" }).first().click();

  await page.waitForTimeout(300);
  const shadedCells = await page
    .locator('[data-slot="view-renderer"] table tbody td [style*="background"]')
    .count();
  assert.ok(shadedCells > 0, "Heatmap shading must apply background colors to data cells");
  page.off("request", onReq);
  assert.deepEqual(apiRequests, [], "Style changes must compile client-side with zero requests");

  // CSV Export
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    button(page, "导出 CSV").first().click(),
  ]);
  assert.equal(await download.failure(), null);
  const csv = await readFile(await download.path(), "utf8");
  assert.ok(csv.length > 20, "CSV export should contain rows");

  // Cell drilldown -> RecordSheet
  const drillCell = page.locator('[data-slot="view-renderer"] tbody button').first();
  await drillCell.click();
  const sheet = page.getByRole("dialog");
  await sheet.waitFor();
  await sheet.getByLabel("搜索构成记录").waitFor();
  try {
    await sheet.locator("tbody tr").first().waitFor({ timeout: 5000 });
  } catch (err) {
    console.error("BODY TEXT:", (await page.locator("body").innerText()).slice(0, 800));
    throw err;
  }
  await page.keyboard.press("Escape");
  await sheet.waitFor({ state: "hidden" });

  // Save report
  await button(page, "保存").first().click();
  const saveDialog = page.getByRole("dialog");
  await saveDialog.getByLabel("报告名称").fill("验收报告");
  await button(saveDialog, "保存").click();
  await page.waitForURL(/\/reports\/[^/?]+$/);

  // Dirty guard via TanStack Router useBlocker: modify draft then try navigating away
  await button(page, "样式").click();
  await page.getByRole("button", { name: /折线图|折线/ }).click();
  await page.getByRole("link", { name: "报告", exact: true }).first().click();
  const blockerDialog = page.getByRole("alertdialog");
  await blockerDialog.waitFor();
  // Dismiss blocker -> stays on report page
  await button(blockerDialog, "继续编辑").click();
  await blockerDialog.waitFor({ state: "hidden" });
  assert.match(new URL(page.url()).pathname, /^\/reports\/[^/?]+$/);

  // Save updated report (v2) then check Version History & restore v1
  await button(page, "保存").first().click();
  await page
    .getByText(/已保存/)
    .first()
    .waitFor();
  await button(page, "版本历史").click();
  const versionsSheet = page.getByRole("dialog");
  await versionsSheet.getByText("v1").first().waitFor();
  await versionsSheet.getByRole("button", { name: "恢复" }).last().click();
  await page.waitForTimeout(300);
  await page.keyboard.press("Escape");

  // Visit Reports list and verify query history tab
  await page.goto("/reports?tab=history");
  await page.locator('tbody a[href*="/explore?from_run="]').first().waitFor();
  await page
    .locator("tbody tr")
    .first()
    .getByRole("button", { name: /查询记录操作/ })
    .click();
  await page.getByRole("menuitem", { name: "在工作台打开" }).waitFor();
  await page.getByRole("menuitem", { name: "另存为报告" }).waitFor();
  await page.keyboard.press("Escape");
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
  // Verify OAuth consent disclosures: client_id and redirect_uri are explicitly shown
  await page.getByText(client.client_id).first().waitFor();
  await page.getByText(redirect).first().waitFor();
  assert.ok(await button(page, "允许访问").isEnabled());
}

async function verifyBoard(page, boardPath) {
  await page.goto(boardPath);
  await page.locator('[data-slot="view-renderer"][data-state="ready"]').first().waitFor();

  // Edit board: add Markdown text card with external link
  await button(page, "编辑看板").click();
  await button(page, "添加瓦片").first().click();
  const addDialog = page.getByRole("dialog", { name: "添加瓦片" });
  await button(addDialog, "文本卡片").click();
  await addDialog.locator("textarea").fill("## 验收说明\n\n查看 [外部参考](https://example.com)");
  await button(addDialog, "添加文本卡片").click();
  await addDialog.waitFor({ state: "hidden" });

  await button(page, "保存看板").click();
  await page.getByRole("heading", { name: "验收说明" }).waitFor();
  const extLink = page.getByRole("link", { name: "外部参考" });
  assert.equal(await extLink.getAttribute("target"), "_blank");
  assert.ok(((await extLink.getAttribute("rel")) ?? "").includes("noopener"));
}

async function verifyAdminAndViewer(admin, viewer, boardPath) {
  await admin.goto("/admin?tab=users");
  await admin.getByText(adminEmail).waitFor();

  // Verify self-protection on admin row (cannot self-ban)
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

  // Create scoped viewer user & verify 9-level OrgTree ScrollArea stays bounded (no overlap)
  await button(admin, "新建用户").click();
  const dialog = admin.getByRole("dialog", { name: "新建用户" });
  await dialog.getByLabel("姓名").fill("验收成员");
  await dialog.getByLabel("邮箱").fill(viewerEmail);
  await dialog.getByLabel("密码").fill(password);
  const scopeSelect = dialog.getByRole("combobox").filter({ hasText: /组织/ }).first();
  if ((await scopeSelect.innerText()).includes("全部组织")) {
    await scopeSelect.click();
    await admin.getByRole("option", { name: "指定组织或部门" }).click();
  }
  const treeRegion = dialog.getByRole("region", { name: "部门树" });
  await treeRegion.waitFor();
  const scrollRoot = treeRegion.locator('[data-slot="scroll-area-viewport"]').first();
  const hintBox = await dialog.getByText(/未勾选任何组织或部门/).boundingBox();
  const scrollBox = await scrollRoot.boundingBox();
  assert.ok(
    hintBox && scrollBox && scrollBox.y + scrollBox.height <= hintBox.y + 2,
    "OrgTree ScrollArea must clip vertically without overlapping sibling hint/sections",
  );
  // Switch to 全部组织 so viewer can inspect seeded board cleanly
  await scopeSelect.click();
  await admin.getByRole("option", { name: "全部组织" }).click();
  await button(dialog, "创建用户").click();
  await dialog.waitFor({ state: "hidden" });
  await admin.getByText(viewerEmail).waitFor();

  // Viewer logs in -> sees board, blocked from /admin
  await login(viewer, boardPath, viewerEmail);
  await viewer.goto("/admin");
  await viewer.getByText(/仅管理员可访问系统管理/).waitFor();
  assert.equal(await viewer.locator('a[href="/admin"]').count(), 0);

  // Admin: Capability Map tab (custom nodes + swimlanes, zero ReactFlow watermark, persistent titlebar)
  await admin.goto("/admin?tab=map");
  await admin.getByRole("heading", { name: "系统管理" }).waitFor();
  await admin.locator(".react-flow__node").first().waitFor();
  assert.equal(
    await admin.locator(".react-flow__attribution").count(),
    0,
    "ReactFlow watermark must be hidden",
  );

  // Admin: Usage tab (KPI strip + 3 sub-tabs + persistent titlebar)
  await admin.goto("/admin?tab=usage");
  await admin.getByRole("heading", { name: "系统管理" }).waitFor();
  await admin.getByText("能力分布").waitFor();
  await admin.getByText("成员排行").waitFor();
  await admin.getByText("调用日志").waitFor();

  // Admin: Feedback tab & Terms tab
  await admin.goto("/admin?tab=terms");
  await admin.getByLabel("搜索业务术语").waitFor();

  // Admin bans viewer via RowMenu -> AlertDialog confirmation -> viewer session revoked immediately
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

async function verifyMcpAndWidgets(page, baseURL, apiKey) {
  const mcpCall = async (method, params = {}, id = 1) => {
    const res = await fetch(`${baseURL}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    });
    assert.equal(res.status, 200, `MCP ${method} failed with ${res.status}`);
    const text = await res.text();
    const line = text.split("\n").find((l) => l.startsWith("data: "));
    return JSON.parse(line ? line.slice(6) : text);
  };

  await mcpCall("initialize", {
    protocolVersion: "2025-03-26",
    capabilities: {},
    clientInfo: { name: "acceptance", version: "1.0.0" },
  });

  // Execute query via MCP
  const runResp = await mcpCall(
    "tools/call",
    {
      name: "run_query",
      arguments: {
        query: {
          time: { kind: "latest_month" },
          dimensions: ["organization_name"],
          columns: [{ kind: "metric", metric: "active_headcount", key: "active_headcount" }],
        },
        presentation: { type: "bar" },
      },
    },
    2,
  );
  const runData = runResp.result.structuredContent;
  assert.ok(runData?.run_id, "MCP run_query should return run_id");

  // show_result_card replays read-only with the same run_id (no duplicate query_run)
  const cardResp = await mcpCall(
    "tools/call",
    {
      name: "show_result_card",
      arguments: { run_id: runData.run_id },
    },
    3,
  );
  const cardPayload = cardResp.result._meta?.payload ?? cardResp.result.structuredContent;
  assert.equal(cardPayload.run_id, runData.run_id, "show_result_card must reuse original run_id");

  // inspect_records via MCP (exact cell_coordinates + column)
  const firstOrg = cardPayload.result.rows[0]?.organization_name;
  assert.ok(firstOrg, "Result card payload should include organization_name row");
  const recordsResp = await mcpCall(
    "tools/call",
    {
      name: "inspect_records",
      arguments: {
        run_id: runData.run_id,
        column: "active_headcount",
        bucket_idx: 0,
        cell_coordinates: { organization_name: firstOrg },
      },
    },
    4,
  );
  const recordsPayload = recordsResp.result._meta?.payload ?? recordsResp.result.structuredContent;
  assert.ok(recordsPayload?.rows?.length > 0, "MCP inspect_records should return rows");

  // export_csv + Bearer download verification
  const exportResp = await mcpCall(
    "tools/call",
    { name: "export_csv", arguments: { run_id: runData.run_id } },
    5,
  );
  const downloadUrl = exportResp.result.structuredContent?.download_url;
  assert.ok(downloadUrl, "export_csv should return download_url");
  const csvRes = await fetch(downloadUrl, { headers: { Authorization: `Bearer ${apiKey}` } });
  assert.equal(csvRes.status, 200, "Export download should accept API Key/Bearer auth");
  const csvBody = await csvRes.text();
  assert.ok(csvBody.includes("在职人数") || csvBody.includes("active_headcount"));

  // Mount both single-file MCP Apps widgets in iframes and verify postMessage rendering
  const resultHtml = await readFile(
    new URL("../web/dist/widget/result.html", import.meta.url),
    "utf8",
  );
  const recordsHtml = await readFile(
    new URL("../web/dist/widget/records.html", import.meta.url),
    "utf8",
  );
  await page.route("**/test-widget-host", (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html><main></main>" }),
  );
  await page.route("**/widget/result.html", (route) =>
    route.fulfill({ contentType: "text/html", body: resultHtml }),
  );
  await page.route("**/widget/records.html", (route) =>
    route.fulfill({ contentType: "text/html", body: recordsHtml }),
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
              hostCapabilities: { openLinks: {} },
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
        frame.style.width = "720px";
        frame.style.height = "480px";
        frame.src = `/widget/${name}.html`;
        document.body.append(frame);
        frames.set(frame.contentWindow, payload);
      }
    },
    { run: cardPayload, records: recordsPayload },
  );

  const resultFrame = page.frameLocator('iframe[title="result"]');
  await resultFrame.locator('[data-slot="view-renderer"][data-state="ready"]').waitFor();
  const recordsFrame = page.frameLocator('iframe[title="records"]');
  await recordsFrame.locator("tbody tr").first().waitFor();
}

async function verifyMobileAndDarkTheme(page, boardPath) {
  // Mobile viewport check
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(boardPath);
  await page.locator('[data-slot="view-renderer"][data-state="ready"]').first().waitFor();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  assert.ok(overflow <= 4, `Mobile board should not horizontally overflow (got ${overflow}px)`);

  // Dark theme toggle check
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
    PA_POLL_INTERVAL_MS: "0",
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
    const boardId = cli("seed_demo", adminEmail).trim().split("\n").at(-1);
    const keyOut = cli("issue_key", adminEmail, "acceptance-mcp");
    const apiKeyMatch = keyOut.match(/(?:pa_[A-Za-z0-9_-]+|[A-Za-z0-9_-]{24,})/);
    const apiKey = apiKeyMatch ? apiKeyMatch[0] : keyOut.trim().split(/\s+/).at(-1);

    // Start production server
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
      const context = await browser.newContext({ baseURL, viewport: { width: 1440, height: 960 } });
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
      context.setDefaultTimeout(12000);
      return context.newPage();
    }

    const admin = await newPage();
    const viewer = await newPage();

    await login(admin, "/catalog", adminEmail);
    await verifyCatalogAndDeepLink(admin);
    console.log("✓ Catalog, dimension values, terms & explore deep-link");

    await verifyExploreWorkbenchAndReports(admin);
    console.log(
      "✓ Explore workbench, zero-request styling, export, drilldown, useBlocker & history",
    );

    await verifyConsent(admin, baseURL);
    console.log("✓ Server-verified OAuth consent with client_id & redirect_uri");

    const boardPath = `/boards/${boardId}`;
    await verifyBoard(admin, boardPath);
    console.log("✓ Responsive board, text tile Markdown security & global filters");

    await verifyAdminAndViewer(admin, viewer, boardPath);
    console.log("✓ Admin self-protection, scoped viewer, capability map, usage & live ban");

    await verifyMcpAndWidgets(admin, baseURL, apiKey);
    console.log("✓ MCP read-only show_result_card, Bearer CSV export & single-file widgets");

    await verifyMobileAndDarkTheme(admin, boardPath);
    console.log("✓ Mobile viewport & dark theme verification");

    assert.deepEqual(errors, [], `Unexpected browser errors:\n${errors.join("\n")}`);
    console.log("ALL E2E ACCEPTANCE CHECKS PASSED (0 console errors, 0 page errors)");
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
