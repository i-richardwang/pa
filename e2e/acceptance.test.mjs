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

const sectionTrigger = (page, title) =>
  page.locator('[data-slot="inspector-section-trigger"]').filter({ hasText: title });

// 右栏「选项」默认收起；图型切换后分区可能重建，用到前先确保展开。
async function openOptions(page) {
  const toggle = page.getByRole("button", { name: "选项", exact: true });
  if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
}

async function pickCompare(page, name) {
  await sectionTrigger(page, "对比").click();
  await page.getByRole("menuitemcheckbox", { name, exact: true }).click();
}

async function waitForAutoRun(page) {
  await page
    .locator(
      '[data-slot="workbench-stage"]:not(:has([aria-busy="true"])) [data-slot="view-renderer"][data-state="ready"]',
    )
    .waitFor();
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

async function verifyCatalogAndDeepLink(page) {
  await page.getByLabel("搜索数据字典").fill("在职人数");
  await page.getByText("在职人数", { exact: true }).first().click();
  await page.getByRole("button", { name: "用此指标新建探索" }).waitFor();

  await button(page, "维度").click();
  await page.getByLabel("搜索数据字典").fill("组织");
  await page.getByText("组织", { exact: true }).first().click();
  await button(page, "查看可选值").click();
  const valuesDialog = page.getByRole("dialog");
  await valuesDialog.getByLabel("筛选可选值").waitFor();
  await page.keyboard.press("Escape");
  await valuesDialog.waitFor({ state: "hidden" });

  await button(page, "业务术语").click();
  await page.getByLabel("搜索数据字典").fill("在职人数");
  await page.getByText("在职人数", { exact: true }).first().click();

  await button(page, "指标").click();
  await page.getByLabel("搜索数据字典").fill("在职人数");
  await page.getByText("在职人数", { exact: true }).first().click();
  await button(page, "用此指标新建探索").click();
  await page.waitForURL(
    (url) => url.pathname === "/explore" && url.searchParams.get("metric") === "active_headcount",
  );
}

async function verifyExploreWorkbenchAndReports(page) {
  const renderer = page.locator('[data-slot="view-renderer"]').first();
  await renderer.waitFor();
  await page.locator('[data-slot="view-renderer"][data-state="ready"]').first().waitFor();

  const exploreCrumb = await page.getByRole("navigation", { name: "面包屑" }).innerText();
  assert.ok(
    exploreCrumb.includes("探索") && !exploreCrumb.includes("报告"),
    `Explore draft breadcrumb should show 探索, got: ${exploreCrumb}`,
  );

  await page.getByRole("combobox", { name: "时间窗口" }).click();
  await page.getByRole("option", { name: "年初至今", exact: true }).click();
  await pickCompare(page, "去年同期");

  await sectionTrigger(page, "分组").click();
  const dimSearch = page.getByPlaceholder("搜索分组维度").first();
  await dimSearch.fill("组织");
  await page.getByRole("option", { name: /组织/ }).first().click();
  await waitForAutoRun(page);
  await page.getByRole("button", { name: /表格/ }).click();
  await page.locator('[data-slot="view-renderer"] table thead tr').nth(1).waitFor();
  const headerRows = await page.locator('[data-slot="view-renderer"] table thead tr').count();
  assert.ok(headerRows >= 2, `Expected multi-level pivot header (>=2 rows), got ${headerRows}`);

  const apiRequests = [];
  const onReq = (req) => {
    const pathname = new URL(req.url()).pathname;
    if (pathname.startsWith("/_serverFn") || pathname.startsWith("/api/")) {
      apiRequests.push(req.url());
    }
  };
  page.on("request", onReq);

  await page.getByRole("button", { name: /折线图|折线/ }).click();
  const lineSvg = page.locator('[data-slot="view-renderer"] svg').first();
  await lineSvg.waitFor();
  const lineBox = await lineSvg.boundingBox();
  assert.ok(lineBox && lineBox.width > 100, "Line chart SVG must have non-trivial dimensions");
  await page.mouse.move(lineBox.x + lineBox.width * 0.55, lineBox.y + lineBox.height * 0.45);
  await page.mouse.click(lineBox.x + lineBox.width * 0.55, lineBox.y + lineBox.height * 0.45);
  const readout = page.locator(".pa-popup-surface-card");
  const closeReadout = readout.getByRole("button", { name: "关闭读数卡" });
  await closeReadout.waitFor();
  const readoutHint = readout.getByText("点击系列查看构成记录", { exact: true });
  await readoutHint.waitFor();
  const drillableSeries = readout.getByRole("button", { name: /产品与技术事业部/ });
  await drillableSeries.waitFor();
  assert.equal(
    await drillableSeries.getAttribute("aria-describedby"),
    await readoutHint.getAttribute("id"),
  );
  await closeReadout.click();
  await closeReadout.waitFor({ state: "hidden" });

  const barButton = button(page, "柱状图");
  assert.equal(await barButton.isDisabled(), false);
  await barButton.click();
  await page.locator('[data-slot="view-renderer"] svg').first().waitFor();
  await openOptions(page);
  const horizontal = button(page, "横向");
  const vertical = button(page, "纵向");
  assert.equal(await vertical.getAttribute("aria-pressed"), "true");
  await horizontal.click();
  await renderer.locator('[data-slot="chart-scroll-area"] svg').waitFor();
  assert.equal(await horizontal.getAttribute("aria-pressed"), "true");
  await vertical.click();
  await renderer.locator('[data-slot="chart-scroll-area"]').waitFor({ state: "detached" });
  assert.equal(await page.getByRole("button", { name: /饼图/ }).isDisabled(), true);

  await page.getByRole("button", { name: /表格/ }).click();
  await page.locator('[data-slot="view-renderer"] table').first().waitFor();
  await openOptions(page);
  const shadeTrigger = page.getByRole("combobox", { name: "热力着色" }).first();
  await shadeTrigger.waitFor();
  await shadeTrigger.click();
  await page.getByRole("option", { name: "数值与颜色" }).first().click();

  await page
    .locator('[data-slot="view-renderer"] table tbody td [style*="background"]')
    .first()
    .waitFor();
  page.off("request", onReq);
  assert.deepEqual(apiRequests, [], "Style changes must compile client-side with zero requests");

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    button(page, "导出 CSV").first().click(),
  ]);
  assert.equal(await download.failure(), null);
  const csv = await readFile(await download.path(), "utf8");
  assert.ok(csv.length > 20, "CSV export should contain rows");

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

  await button(page, "保存").first().click();
  const saveDialog = page.getByRole("dialog");
  await saveDialog.getByLabel("报告名称").fill("验收报告");
  await button(saveDialog, "保存").click();
  await page.waitForURL(/\/reports\/[^/?]+$/);

  await page.getByRole("button", { name: /折线图|折线/ }).click();
  await page.getByRole("link", { name: "报告", exact: true }).first().click();
  const blockerDialog = page.getByRole("alertdialog");
  await blockerDialog.waitFor();
  await button(blockerDialog, "继续编辑").click();
  await blockerDialog.waitFor({ state: "hidden" });
  assert.match(new URL(page.url()).pathname, /^\/reports\/[^/?]+$/);

  const savedLineSvg = page.locator('[data-slot="view-renderer"] svg').first();
  await savedLineSvg.waitFor();
  const savedLineBox = await savedLineSvg.boundingBox();
  assert.ok(savedLineBox && savedLineBox.width > 100, "Saved line chart SVG must be visible");
  await page.mouse.move(
    savedLineBox.x + savedLineBox.width * 0.55,
    savedLineBox.y + savedLineBox.height * 0.45,
  );
  await page.mouse.click(
    savedLineBox.x + savedLineBox.width * 0.55,
    savedLineBox.y + savedLineBox.height * 0.45,
  );
  const pinnedReadout = page.locator(".pa-popup-surface-card");
  const seriesDrillButton = pinnedReadout.getByRole("button", { name: /产品与技术事业部/ });
  await seriesDrillButton.waitFor();
  await seriesDrillButton.focus();
  await page.keyboard.press("Enter");
  const keyboardSheet = page.locator('[data-slot="sheet-popup"]');
  await keyboardSheet.waitFor();
  await keyboardSheet.getByLabel("搜索构成记录").waitFor();
  await keyboardSheet.locator("tbody tr").first().waitFor({ timeout: 5000 });
  assert.ok(
    (await keyboardSheet.innerText()).includes("产品与技术事业部"),
    "Keyboard drilldown from pinned readout must open records for the selected series",
  );
  await page.keyboard.press("Escape");
  await keyboardSheet.waitFor({ state: "hidden" });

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

  await page.goto("/explore?metric=active_headcount&dim=organization_name");
  await renderer.waitFor();
  await button(page, "月").click();
  await waitForAutoRun(page);
  await button(page, "柱状图").click();
  await openOptions(page);
  await vertical.click();
  await horizontal.click();
  const stack = page.getByRole("checkbox", { name: "堆叠显示" });
  await stack.click();
  await page.getByRole("checkbox", { name: "堆叠显示", checked: true }).waitFor();
  await page
    .getByRole("button", { name: /^系列样式：/ })
    .first()
    .click();
  const form = page.getByRole("combobox", { name: "系列形态" });
  await form.click();
  await page.getByRole("option", { name: "折线", exact: true }).click();
  assert.equal(await vertical.getAttribute("aria-pressed"), "true");
  assert.equal(await horizontal.isDisabled(), true);
  await page.getByRole("checkbox", { name: "堆叠显示", checked: false }).waitFor();
  assert.equal(await renderer.locator('[data-slot="view-fallback"]').count(), 0);
  await form.click();
  await page.getByRole("option", { name: "柱形", exact: true }).click();
  assert.equal(await horizontal.isEnabled(), true);
  assert.equal(await horizontal.getAttribute("aria-pressed"), "true");
  await page.goto("/explore?metric=active_headcount");
  await page.locator('[data-slot="view-renderer"][data-state="ready"]').waitFor();
  await button(page, "指标卡").click();
  await sectionTrigger(page, "分组").click();
  await page.getByPlaceholder("搜索分组维度").fill("组织");
  await page.getByRole("option", { name: /组织/ }).first().click();
  await button(page, "保存").first().click();
  await page.getByText("指标卡不支持按业务维度分组", { exact: true }).waitFor();
  assert.equal(await page.getByRole("dialog", { name: "保存报告", exact: true }).count(), 0);
  await page.getByText("已切换为表格", { exact: true }).waitFor();
  await renderer.locator('[data-slot="view-fallback"]').waitFor();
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

async function verifyBoard(page, boardPath) {
  await page.goto(boardPath);
  await page.locator('[data-slot="view-renderer"][data-state="ready"]').first().waitFor();

  await button(page, "全局时间筛选").click();
  await page.getByRole("button", { name: /^最新月份/ }).click();
  const lineTile = page
    .locator('[data-slot="board-tile"]')
    .filter({ hasText: "年初至今人员流动趋势" });
  const banner = lineTile.locator('[data-slot="view-fallback"]');
  await banner.waitFor();
  assert.equal(await banner.count(), 1);
  assert.match(await banner.innerText(), /折线图需要多个连续期间/);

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

  await page.goto("/boards");
  await button(page, "新建看板").click();
  const createBoard = page.getByRole("dialog", { name: "新建看板" });
  await createBoard.getByLabel("名称", { exact: true }).fill("组织筛选验收看板");
  await button(createBoard, "创建").click();
  await page.waitForURL(/\/boards\/[^/?]+$/);
  await button(page, "编辑看板").first().click();
  await button(page, "添加瓦片").first().click();
  await button(addDialog, "已有报告").click();
  await button(
    addDialog.getByRole("listitem").filter({ hasText: "组织人员规模与上月对比" }),
    "添加",
  ).click();
  await addDialog.waitFor({ state: "hidden" });
  await button(page, "保存看板").click();
  const tile = page
    .locator('[data-slot="board-tile"]')
    .filter({ hasText: "组织人员规模与上月对比" });
  const readyTile = tile.locator('[data-slot="view-renderer"][data-state="ready"]');
  await readyTile.waitFor();

  await button(page, "全局时间筛选").click();
  await page.getByRole("button", { name: /^最新月份/ }).click();
  await readyTile.waitFor();
  await button(page, "同期比较").click();
  await button(page, "与去年同月比较").click();
  await page.waitForURL((url) => url.searchParams.get("time") === "latest_month|cmp:previous_year");
  await readyTile.waitFor();
  await page.reload();
  await button(page, "同期比较").getByText("与去年同月比较").waitFor();
  await readyTile.waitFor();

  await button(page, "全局组织筛选").click();
  await page.getByRole("region", { name: "组织归属" }).getByRole("checkbox").first().click();
  await page.waitForURL((url) => url.searchParams.has("org"));
  const org = new URL(page.url()).searchParams.get("org");
  await page.keyboard.press("Escape");

  const filteredRows = readyTile.locator("tbody:not([aria-label]) tr");
  await filteredRows.getByRole("cell", { name: org, exact: true }).waitFor();
  assert.equal(await filteredRows.count(), 1, "The tile must show only the selected organization");
  const fromBoard = new URL(page.url()).pathname.split("/").at(-1);
  await button(tile, "瓦片操作").click();
  await page.getByRole("menuitem", { name: "在探索中打开" }).click();
  await page.waitForURL(
    (url) =>
      url.pathname === "/explore" &&
      url.searchParams.has("from_run") &&
      url.searchParams.get("from_board") === fromBoard,
  );
  const returnToBoard = page.getByRole("link", { name: "返回看板" });
  assert.equal(await returnToBoard.getAttribute("href"), `/boards/${fromBoard}`);
  const scopeChip = button(page, `清除组织筛选：${org}`);
  await scopeChip.waitFor();
  await pickCompare(page, "上月");
  await returnToBoard.click();
  const dirtyNavigation = page.getByRole("alertdialog", { name: "放弃未保存的改动？" });
  await button(dirtyNavigation, "继续编辑").click();
  await dirtyNavigation.waitFor({ state: "hidden" });
  await waitForAutoRun(page);
  const rows = page.locator('[data-slot="view-renderer"] tbody:not([aria-label]) tr');
  await rows.getByRole("cell", { name: org, exact: true }).waitFor();
  assert.equal(await rows.count(), 1);

  const reportName = "组织范围验收报告";
  await button(page, "保存").click();
  const saveDialog = page.getByRole("dialog", { name: "保存报告" });
  await saveDialog.getByLabel("报告名称").fill(reportName);
  await button(saveDialog, "保存").click();
  await page.waitForURL(/\/reports\/[^/?]+$/);
  await scopeChip.waitFor();

  await button(page, "添加到看板").click();
  const addToBoard = page.getByRole("dialog", { name: `添加到看板 · ${reportName}` });
  const [publicationConflict] = await Promise.all([
    page.waitForResponse(
      (response) => response.status() === 409 && response.request().method() === "POST",
    ),
    addToBoard.getByRole("button", { name: /演示看板 · 人员分析/ }).click(),
  ]);
  const consent = page.getByRole("alertdialog", { name: "共享报告并添加到看板？" });
  await consent.getByRole("listitem").filter({ hasText: reportName }).waitFor();
  await button(consent, "一并设为团队共享并添加").click();
  await addToBoard.waitFor({ state: "hidden" });
  await page.getByRole("tab", { name: "关于" }).click();
  await page
    .locator('[data-slot="workbench-inspector"]')
    .getByText("共享", { exact: true })
    .waitFor();
  await page.getByRole("tab", { name: "探索" }).click();

  await scopeChip.click();
  await scopeChip.waitFor({ state: "hidden" });
  await waitForAutoRun(page);
  await button(page, "放弃改动").click();
  await scopeChip.waitFor();
  return { fromBoard, conflictUrl: publicationConflict.url() };
}

async function verifyBoardSaveConsentAndArchiveUndo(page, boardId) {
  await page.goto(`/boards/${boardId}`);
  await button(page, "编辑看板").click();
  await button(page, "添加瓦片").first().click();
  const addDialog = page.getByRole("dialog", { name: "添加瓦片" });
  const privateReport = addDialog.getByRole("listitem").filter({
    has: page.getByText("验收报告", { exact: true }),
  });
  await button(privateReport, "添加").click();
  await addDialog.waitFor({ state: "hidden" });
  await button(page, "看板设置").click();
  await page.getByRole("combobox", { name: "可见性" }).click();
  await page.getByRole("option", { name: "团队共享" }).click();
  await button(page, "看板设置").click();
  const [conflict] = await Promise.all([
    page.waitForResponse(
      (response) => response.status() === 409 && response.request().method() === "POST",
    ),
    button(page, "保存看板").click(),
  ]);
  const consent = page.getByRole("alertdialog", { name: "共享报告并保存看板？" });
  await consent.getByRole("listitem").getByText("验收报告", { exact: true }).waitFor();
  await button(consent, "一并设为团队共享并保存").click();
  await button(page, "编辑看板").waitFor();

  await button(page, "更多看板操作").click();
  await page.getByRole("menuitem", { name: "归档看板" }).click();
  await button(page, "恢复看板").waitFor();
  await button(page, "撤销").click();
  await button(page, "编辑看板").waitFor();
  return conflict.url();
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
  await scopeSelect.click();
  await admin.getByRole("option", { name: "全部组织" }).click();
  await button(dialog, "创建用户").click();
  await dialog.waitFor({ state: "hidden" });
  await admin.getByText(viewerEmail).waitFor();

  await login(viewer, boardPath, viewerEmail);
  await viewer.goto("/admin");
  await viewer.getByText(/仅管理员可访问系统管理/).waitFor();
  assert.equal(await viewer.locator('a[href="/admin"]').count(), 0);

  await admin.goto("/admin?tab=map");
  await admin.getByRole("heading", { name: "系统管理" }).waitFor();
  await admin.locator(".react-flow__node").first().waitFor();
  assert.equal(
    await admin.locator(".react-flow__attribution").count(),
    0,
    "ReactFlow watermark must be hidden",
  );

  await admin.goto("/admin?tab=usage");
  await admin.getByRole("heading", { name: "系统管理" }).waitFor();
  await button(admin, "概览与分布").waitFor();
  await button(admin, "未解决诊断").waitFor();
  await button(admin, "调用明细").waitFor();
  await admin.getByText("能力分布").waitFor();
  await admin.getByText("成员排行").waitFor();
  const capabilityAction = admin.getByRole("table").first().getByRole("button").first();
  const capabilityLabel = await capabilityAction.innerText();
  await capabilityAction.press("Enter");
  await admin.waitForURL("/admin?tab=usage&usage_view=logs");
  const capabilityFilter = admin.getByRole("combobox", { name: "按能力筛选" });
  await capabilityFilter.getByText(capabilityLabel, { exact: true }).waitFor();
  await button(admin, "未解决诊断").click();
  await admin.getByRole("heading", { name: "目录检索缺口概览" }).waitFor();
  await admin.getByRole("heading", { name: "报错归类" }).waitFor();
  await admin.getByRole("link", { name: "查看缺口反馈" }).click();
  await admin.waitForURL("/admin?tab=feedback");
  await admin.getByText(/暂无.*的反馈/).waitFor();
  await admin.getByRole("tab", { name: "使用统计", exact: true }).click();
  await button(admin, "调用明细").click();
  await admin.getByLabel("搜索调用记录").waitFor();
  await admin.getByRole("columnheader", { name: "报错摘要" }).waitFor();

  await admin.goto("/admin?tab=terms");
  await admin.getByLabel("搜索业务术语").waitFor();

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

async function verifyMcpAndWidgets(page, baseURL, apiKey, reportsApiKey) {
  const mcpCall = async (method, params = {}, id = 1, key = apiKey) => {
    const res = await fetch(`${baseURL}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${key}`,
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

  const chartQuery = {
    time: { kind: "latest_month" },
    dimensions: ["department_id"],
    columns: [
      { kind: "metric", metric: "active_headcount", key: "n" },
      { kind: "metric", metric: "active_fte", key: "fte" },
      {
        kind: "calc",
        key: "average",
        title: "人均 FTE",
        expr: { op: "/", left: "fte", right: "n" },
      },
    ],
  };
  const bar = {
    type: "bar",
    x: "department_id",
    y: ["n", "fte"],
    orientation: "horizontal",
    stack: true,
  };
  const runResp = await mcpCall(
    "tools/call",
    {
      name: "run_query",
      arguments: {
        query: chartQuery,
        presentation: bar,
      },
    },
    2,
  );
  const runData = runResp.result.structuredContent;
  assert.ok(runData?.run_id, "MCP run_query should return run_id");

  const cardResp = await mcpCall(
    "tools/call",
    {
      name: "show_result_card",
      arguments: { run_id: runData.run_id },
    },
    3,
  );
  const cardPayload = cardResp.result._meta.payload;
  assert.equal(cardPayload.run_id, runData.run_id, "show_result_card must reuse original run_id");

  assert.equal(cardPayload.presentation.orientation, "horizontal");

  const department = cardPayload.result.rows[0]?.department_id;
  assert.ok(department, "Result card should include a department coordinate");
  const recordsResp = await mcpCall(
    "tools/call",
    {
      name: "inspect_records",
      arguments: {
        source: { kind: "run", run_id: runData.run_id },
        column: "n",
        cell_coordinates: { department_id: department, bucket_idx: 0 },
      },
    },
    4,
  );
  const recordsPayload = recordsResp.result._meta.payload;
  assert.ok(recordsPayload?.rows?.length > 0, "MCP inspect_records should return rows");

  const exportResp = await mcpCall(
    "tools/call",
    { name: "export_csv", arguments: { run_id: runData.run_id } },
    5,
  );
  const downloadUrl = exportResp.result.structuredContent?.download_url;
  const resourceUri = exportResp.result.structuredContent?.resource_uri;
  assert.ok(downloadUrl, "export_csv should return download_url");
  assert.ok(
    typeof resourceUri === "string" && resourceUri.startsWith("pa://export/"),
    "export_csv should return pa://export/{ticket} resource_uri",
  );
  const mcpResourceResp = await mcpCall("resources/read", { uri: resourceUri }, 6);
  const resourceCsv = mcpResourceResp.result?.contents?.[0]?.text ?? "";
  assert.ok(
    resourceCsv.includes("在职人数") || resourceCsv.includes("active_headcount"),
    "MCP export resource should serve CSV text",
  );
  const csvRes = await fetch(downloadUrl, { headers: { Authorization: `Bearer ${apiKey}` } });
  assert.equal(csvRes.status, 200, "Export download should accept API Key/Bearer auth");
  const csvBody = Buffer.from(await csvRes.arrayBuffer()).toString("utf8");
  assert.equal(csvBody, resourceCsv, "MCP and HTTP must return the same CSV for one ticket");

  const foundReports = await mcpCall(
    "tools/call",
    { name: "find_reports", arguments: {} },
    7,
    reportsApiKey,
  );
  assert.ok(
    foundReports.result.structuredContent?.reports?.length >= 1,
    "find_reports should list seeded shared reports",
  );
  const savedReport = await mcpCall(
    "tools/call",
    {
      name: "manage_report",
      arguments: {
        operation: {
          action: "save",
          name: "MCP 验收报告",
          source: { kind: "run", run_id: runData.run_id },
        },
      },
    },
    8,
    reportsApiKey,
  );
  const createdReport = savedReport.result.structuredContent?.reports?.[0];
  assert.ok(createdReport?.id, "manage_report should save a report from a run");
  const archivedReply = await mcpCall(
    "tools/call",
    {
      name: "manage_report",
      arguments: {
        operation: {
          action: "archive",
          report_id: createdReport.id,
          if_revision: createdReport.revision,
        },
      },
    },
    9,
    reportsApiKey,
  );
  const archivedReport = archivedReply.result.structuredContent?.reports?.[0];
  assert.equal(archivedReport?.id, createdReport.id);
  assert.ok(archivedReport.archived_at);
  assert.equal(archivedReport.revision, createdReport.revision + 1);

  const restoredReply = await mcpCall(
    "tools/call",
    {
      name: "manage_report",
      arguments: {
        operation: {
          action: "restore",
          report_id: archivedReport.id,
          if_revision: archivedReport.revision,
        },
      },
    },
    10,
    reportsApiKey,
  );
  const restoredReport = restoredReply.result.structuredContent?.reports?.[0];
  assert.equal(restoredReport?.id, archivedReport.id);
  assert.equal(restoredReport.archived_at, null);
  assert.equal(restoredReport.revision, archivedReport.revision + 1);

  await page.goto(`/reports/${restoredReport.id}`);
  await page.locator('[data-slot="view-renderer"][data-state="ready"]').waitFor();
  await openOptions(page);
  const stacked = page.getByRole("checkbox", { name: "堆叠显示" });
  await page.getByRole("checkbox", { name: "堆叠显示", checked: true }).waitFor();
  const firstSeries = page.getByRole("button", { name: /^系列样式：/ }).first();
  await firstSeries.click();
  await button(page, "右轴").click();
  await page.keyboard.press("Escape");
  await page.getByRole("checkbox", { name: "堆叠显示", checked: false }).waitFor();
  assert.equal(await button(page, "柱状图").getAttribute("aria-pressed"), "true");
  await firstSeries.click();
  await button(page, "左轴").click();
  await page.keyboard.press("Escape");
  await stacked.click();
  await page.getByRole("checkbox", { name: "堆叠显示", checked: true }).waitFor();
  await page.getByRole("checkbox", { name: "人均 FTE" }).click();
  await page.getByRole("checkbox", { name: "堆叠显示", checked: false }).waitFor();
  assert.equal(await button(page, "柱状图").getAttribute("aria-pressed"), "true");
  await page.reload();
  await page.locator('[data-slot="view-renderer"][data-state="ready"]').waitFor();
  await button(page, "半年").click();
  await waitForAutoRun(page);
  await page.locator('[data-slot="chart-legend"]').waitFor();
  await openOptions(page);
  const measures = page.getByRole("radiogroup", { name: "选择显示指标" });
  await measures.getByRole("radio", { name: "在职人数", checked: true }).press("ArrowDown");
  await measures
    .getByRole("radio", { name: "在职FTE", checked: true })
    .and(page.locator(":focus"))
    .waitFor();
  assert.equal(await button(page, "柱状图").getAttribute("aria-pressed"), "true");
  assert.equal(await page.locator('[data-slot="view-fallback"]').count(), 0);

  const fallbackRun = await mcpCall("tools/call", {
    name: "run_query",
    arguments: { query: chartQuery, presentation: { type: "line" } },
  });
  const fallbackReply = await mcpCall("tools/call", {
    name: "show_result_card",
    arguments: { run_id: fallbackRun.result.structuredContent.run_id },
  });
  const fallbackCard = fallbackReply.result._meta.payload;
  const recordCard = await mcpCall("tools/call", {
    name: "show_record_card",
    arguments: {
      run_id: runData.run_id,
      column: "n",
      cell_coordinates: { department_id: department, bucket_idx: 0 },
    },
  });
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
    (results) => {
      const frames = new Map();
      addEventListener("message", (e) => {
        const meta = frames.get(e.source);
        if (!meta || e.origin !== location.origin) return;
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
            params: { content: [], _meta: meta },
          });
        }
      });
      for (const [name, meta] of Object.entries(results)) {
        const frame = document.createElement("iframe");
        frame.title = name;
        frame.style.width = "720px";
        frame.style.height = "480px";
        frame.src = name === "records" ? "/widget/records.html" : "/widget/result.html";
        document.body.append(frame);
        frames.set(frame.contentWindow, meta);
      }
    },
    {
      result: cardResp.result._meta,
      records: recordCard.result._meta,
      fallback: fallbackReply.result._meta,
    },
  );

  const resultFrame = page.frameLocator('iframe[title="result"]');
  await resultFrame.locator('[data-slot="view-renderer"][data-state="ready"]').waitFor();
  const scrollArea = resultFrame.locator('[data-slot="chart-scroll-area"]');
  await scrollArea.waitFor();
  assert.ok(
    await scrollArea.evaluate((el) => el.clientHeight === 352 && el.scrollHeight > el.clientHeight),
  );
  const cardFallback = page
    .frameLocator('iframe[title="fallback"]')
    .locator('[data-slot="view-fallback"]');
  await cardFallback.waitFor();
  assert.equal(await cardFallback.count(), 1);
  assert.equal(await cardFallback.innerText(), fallbackCard.presentation_fallback.reason);
  const recordsFrame = page.frameLocator('iframe[title="records"]');
  await recordsFrame.locator("tbody tr").first().waitFor();
}

async function verifyMobileAndDarkTheme(page, boardPath) {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(boardPath);
  await page.locator('[data-slot="view-renderer"][data-state="ready"]').first().waitFor();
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
    const apiKey = cli("issue_key", adminEmail, "acceptance-mcp-results").trim();
    const reportsApiKey = cli("issue_key", adminEmail, "acceptance-mcp-reports").trim();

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
          errors.push({ text: `console.error: ${msg.text()}`, url: msg.location().url });
        }
      });
      context.on("page", (p) =>
        p.on("pageerror", (e) => {
          console.error("[BROWSER pageerror]", e.message);
          errors.push({ text: `pageerror: ${e.message}` });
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
    const { fromBoard, conflictUrl } = await verifyBoard(admin, boardPath);
    const savedBoardConflict = await verifyBoardSaveConsentAndArchiveUndo(admin, fromBoard);
    const expectedConflictUrls = new Set([conflictUrl, savedBoardConflict]);
    console.log("✓ Responsive board, text tile Markdown security & global filters");

    await verifyAdminAndViewer(admin, viewer, boardPath);
    console.log("✓ Admin self-protection, scoped viewer, capability map, usage & live ban");

    await verifyMcpAndWidgets(admin, baseURL, apiKey, reportsApiKey);
    console.log("✓ MCP read-only show_result_card, Bearer CSV export & single-file widgets");

    await verifyMobileAndDarkTheme(admin, boardPath);
    console.log("✓ Mobile viewport & dark theme verification");

    const unexpectedErrors = errors
      .filter(
        ({ text, url }) =>
          !expectedConflictUrls.has(url) ||
          text !==
            "console.error: Failed to load resource: the server responded with a status of 409 ()",
      )
      .map(({ text }) => text);
    assert.deepEqual(
      unexpectedErrors,
      [],
      `Unexpected browser errors:\n${unexpectedErrors.join("\n")}`,
    );
    console.log("ALL E2E ACCEPTANCE CHECKS PASSED (0 unexpected browser errors)");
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
