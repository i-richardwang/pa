import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { test } from "bun:test";
import { type Config, readConfig } from "../src/config.ts";
import { type Accounts, localAdmin, openAuth } from "../src/core/auth.ts";
import { EXPORT_TICKET_TTL_MS, ExportTicketStore } from "../src/kernel/export_tickets.ts";
import { serveKernelMcp } from "../src/kernel/mcp.ts";
import type { KernelService } from "../src/kernel/service.ts";
import {
  createKernelToolSurface,
  type ExportDeps,
  sharedToolSurface,
} from "../src/kernel/tools.ts";
import type { Principal } from "../src/platform/principal.ts";
import type { SqliteDatabase } from "../src/storage/sqlite.ts";
import {
  agentFor,
  call,
  converse,
  lastToolResult,
  REVOKE_RUN,
  say,
  scripted,
  sessionOf,
} from "./agent_fixture.ts";
import { demoTest } from "./demo_fixture.ts";
import { defineAndQuery, PACK_IDS, PRINCIPALS, withKernel } from "./kernel_fixture.ts";
import { protocolFixture } from "./protocol_fixture.ts";

const { admin, analystA } = PRINCIPALS;
const BASE = "https://pa.example";
const GONE = "链接无效或已使用，请重新生成";
const grant = { userId: "u1", runId: "r1", channel: "mcp" as const };

test("a ticket is spent by its first use, lapses after ten minutes and is held only as a digest", () => {
  const store = new ExportTicketStore();
  const { ticket, expiresAt } = store.issue(grant, 1_000);
  assert.match(ticket, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(expiresAt, 1_000 + EXPORT_TICKET_TTL_MS);
  const held = [...(store as unknown as { tickets: Map<string, unknown> }).tickets];
  assert.equal(held[0]![0], createHash("sha256").update(ticket).digest("hex"));
  assert.ok(!JSON.stringify(held).includes(ticket));
  assert.deepEqual(store.consume(ticket, expiresAt - 1), { ...grant, expiresAt });
  assert.equal(store.consume(ticket, expiresAt - 1), undefined);
  const late = store.issue(grant, 1_000);
  assert.equal(store.consume(late.ticket, late.expiresAt), undefined);
  assert.equal(store.consume(late.ticket, 1_000), undefined, "a lapsed ticket is spent too");
  assert.equal(store.consume("unknown"), undefined);
});

test("the store stays bounded, dropping lapsed tickets before the oldest, and forgets one user", () => {
  const store = new ExportTicketStore(2);
  const lapsed = store.issue(grant, 0).ticket;
  const first = store.issue(grant, EXPORT_TICKET_TTL_MS).ticket;
  const second = store.issue({ ...grant, userId: "u2" }, EXPORT_TICKET_TTL_MS).ticket;
  assert.equal(store.consume(lapsed, 1), undefined);
  const third = store.issue(grant, EXPORT_TICKET_TTL_MS).ticket;
  const now = EXPORT_TICKET_TTL_MS + 1;
  assert.equal(store.consume(first, now), undefined, "the oldest made room");
  store.revokeUser("u1");
  assert.equal(store.consume(third, now), undefined);
  assert.equal(store.consume(second, now)?.userId, "u2");
});

const byDepartment = {
  title: "部门在职人数",
  steps: [
    { id: "base", op: "scan", source: "staff", time: "at(clock)" },
    {
      id: "by_dept",
      op: "aggregate",
      from: "base",
      by: ["department_id"],
      measures: { headcount: { op: "count_distinct", column: "employee_id", title: "在职人数" } },
    },
  ],
};
const audits = (db: SqliteDatabase) =>
  db
    .prepare(
      "SELECT action, outcome, channel, user_id, run_id, row_count FROM kernel_audit_log ORDER BY id",
    )
    .all()
    .map((row) => ({ ...(row as Record<string, unknown>) }));

/** The handlers and tools over one ticket store, as the runtime wires them. */
function harness(config: Config, db: SqliteDatabase, service: KernelService, accounts?: Accounts) {
  const exports: ExportDeps = { baseUrl: config.baseUrl, tickets: new ExportTicketStore() };
  const { handlers, services } = protocolFixture(config, db, service, accounts, undefined, exports);
  const surface = createKernelToolSurface({ kernel: service, exports });
  const create = async (principal: Principal, run_id: string) => {
    const outcome = await surface
      .modelToolsFor(principal)
      .find((t) => t.name === "create_export")!
      .execute(principal, { run_id }, { channel: "agent" });
    assert.ok(outcome.ok, JSON.stringify(outcome));
    return outcome.structured as Record<string, unknown> & { download_url: string };
  };
  const download = (url: string, init?: RequestInit) =>
    handlers.handleExportDownload(new Request(url, init));
  const gone = async (url: string) => {
    const response = await download(url);
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { error: { code: "NOT_FOUND", message: GONE } });
  };
  return { exports, surface, services, create, download, gone };
}
const openConfig = (dir: string) =>
  readConfig({ PA_ALLOW_OPEN: "1", PA_BASE_URL: BASE, PA_SERVER_DATA_DIR: dir });

const shownTo = async (service: KernelService, p: Principal, raw: object) => {
  const run = await service.queries.runAlgebraicQuery(p, raw);
  assert.ok(run.ok, JSON.stringify(run));
  return run.payload;
};

test("create_export describes the file it links to, and the link delivers exactly that once", () =>
  withKernel(async ({ db, service, dir }) => {
    const { create, download, gone } = harness(openConfig(dir), db, service);
    const compared = await shownTo(service, localAdmin, {
      metrics: ["headcount_by_org"],
      clock: "2026-10",
      compare_to: "mom",
    });
    const made = await create(localAdmin, compared.run_id);
    assert.match(made.download_url, /^https:\/\/pa\.example\/api\/exports\/[\w-]{43}$/);
    assert.deepEqual(
      [made.run_id, made.row_count, made.single_use, made.expires_in_seconds, made.encoding],
      [compared.run_id, 2, true, 600, "utf-8-sig"],
    );

    // Neither asking for the headers nor preloading the link spends it.
    const probe = await download(made.download_url, { method: "HEAD" });
    assert.deepEqual([probe.status, probe.headers.get("allow")], [405, "GET"]);
    for (const name of ["Purpose", "Sec-Purpose"]) {
      const headers = { [name]: "prefetch;prerender" };
      assert.equal((await download(made.download_url, { headers })).status, 403);
    }
    const foreign = { headers: { Origin: "https://elsewhere.example" } };
    assert.equal((await download(made.download_url, foreign)).status, 403);

    const response = await download(made.download_url);
    assert.equal(response.status, 200);
    const body = Buffer.from(await response.arrayBuffer());
    const header = (name: string) => response.headers.get(name);
    assert.equal(header("content-type"), "text/csv; charset=utf-8");
    assert.equal(header("content-length"), String(body.byteLength));
    assert.equal(header("cache-control"), "no-store");
    assert.equal(header("referrer-policy"), "no-referrer");
    assert.equal(header("x-content-type-options"), "nosniff");
    assert.equal(header("x-robots-tag"), "noindex");
    const disposition = header("content-disposition")!;
    assert.match(
      disposition,
      /^attachment; filename="[\x20-\x7e]+\.csv"; filename\*=UTF-8''[!-~]+$/,
    );
    assert.equal(decodeURIComponent(disposition.split("UTF-8''")[1]!), made.filename);
    const [first, ...rows] = body.toString("utf8").slice(1).trimEnd().split("\r\n");
    assert.equal(first, (made.columns as { title: string }[]).map((c) => c.title).join(","));
    assert.equal(rows.length, made.row_count);
    await gone(made.download_url);

    assert.deepEqual(
      audits(db).map((a) => [a.action, a.outcome, a.channel, a.run_id, a.row_count]),
      [
        ["query", "ok", null, compared.run_id, 2],
        ["tool.create_export", "ok", "agent", compared.run_id, 2],
        ["export_csv", "ok", "agent", compared.run_id, 2],
      ],
    );
  }));

demoTest(
  "an export states the overall figures beside the file, never as one of its rows",
  async ({ service }) => {
    const exports = { baseUrl: BASE, tickets: new ExportTicketStore() };
    const surface = createKernelToolSurface({ kernel: service, exports });
    const run = async (name: string, input: unknown) => {
      const outcome = await surface
        .modelToolsFor(localAdmin)
        .find((t) => t.name === name)!
        .execute(localAdmin, input);
      assert.ok(outcome.ok, JSON.stringify(outcome));
      return outcome.structured;
    };
    const read = await run("query", {
      metrics: ["active_headcount"],
      group_by: ["job_level_band"],
      compare_to: "mom",
    });
    assert.ok(read.overall_row);
    const made = await run("create_export", { run_id: read.run_id });
    assert.deepEqual(made.overall_row, read.overall_row);
    assert.equal(made.row_count, read.total_rows);
    const { overall_delta } = read.comparison as { overall_delta: unknown[] };
    assert.equal(overall_delta.length, 1);
    assert.deepEqual(made.comparison, read.comparison);
    const { content } = await service.queries.exportCsv(localAdmin, { run_id: read.run_id });
    assert.equal(content.trimEnd().split("\r\n").length, 1 + (made.row_count as number));
  },
);

test("a promised download keeps the runs behind it, a comparison's reference included", () =>
  withKernel(async ({ db, service, dir }) => {
    const { create } = harness(openConfig(dir), db, service);
    const compared = await shownTo(service, localAdmin, {
      metrics: ["headcount_by_org"],
      clock: "2026-10",
      compare_to: "mom",
    });
    const soon = new Date(Date.now() + 60_000).toISOString();
    db.prepare("UPDATE kernel_run SET expires_at = ?").run(soon);
    await create(localAdmin, compared.run_id);
    const leases = db.prepare("SELECT expires_at FROM kernel_run").all() as {
      expires_at: string;
    }[];
    assert.equal(leases.length, 2);
    assert.ok(leases.every((run) => run.expires_at > soon));
  }));

test("an export says what the file hides and refuses a run its caller cannot open", () =>
  withKernel(async ({ db, service, dir }) => {
    const { create, surface } = harness(openConfig(dir), db, service);
    const run = await defineAndQuery(service, admin, byDepartment, "2026-10");
    assert.ok(run.ok);
    const made = await create(admin, run.payload.run_id);
    assert.deepEqual([made.suppressed_mark, made.suppressed_cell_count], ["—", 1]);
    assert.ok(!JSON.stringify(made).includes("D21"));
    const refused = await surface
      .modelToolsFor(analystA)
      .find((t) => t.name === "create_export")!
      .execute(analystA, { run_id: run.payload.run_id });
    assert.ok(!refused.ok && refused.error.code === "NOT_FOUND");
    const { action, outcome, run_id } = audits(db).at(-1)!;
    assert.deepEqual(
      [action, outcome, run_id],
      ["tool.create_export", "error", run.payload.run_id],
    );
  }));

test("an export tells of its comparison what a query does, and notes only what its file holds", () =>
  withKernel(async ({ db, service, dir }) => {
    const { surface, create } = harness(openConfig(dir), db, service);
    const compared = await shownTo(service, localAdmin, {
      metrics: ["headcount_by_org"],
      clock: "2026-10",
      compare_to: "mom",
    });
    const made = await create(localAdmin, compared.run_id);
    const told = await surface
      .modelToolsFor(localAdmin)
      .find((t) => t.name === "query")!
      .execute(localAdmin, { from: compared.run_id });
    assert.ok(told.ok);
    assert.deepEqual(made.comparison, told.structured.comparison);
    assert.equal((made.comparison as { suppressed_delta_count: number }).suppressed_delta_count, 0);
    const notes = (made.notes as string[]).join("\n");
    assert.match(notes, /0\.01 即 1 个百分点/);
    assert.match(notes, /对比列留空.*不是 0/);
    // Neither note belongs to a file without a comparison or a rate.
    const plain = await shownTo(service, localAdmin, { metrics: ["headcount_by_org"] });
    const { notes: fewer, ...bare } = await create(localAdmin, plain.run_id);
    assert.doesNotMatch((fewer as string[]).join("\n"), /百分点|对比列|overall_row/);
    assert.equal("comparison" in bare, false);
    const grouped = await shownTo(service, localAdmin, {
      clock: "2026-10",
      metrics: [
        {
          aggregate: {
            title: "离职人数",
            source: "leavers",
            time: "during(clock - 2 month, clock)",
            measures: { departures: { op: "count_distinct", column: "employee_id" } },
          },
        },
      ],
      group_by: ["org_name"],
    });
    const withOverall = await create(localAdmin, grouped.run_id);
    assert.ok(withOverall.overall_row);
    assert.match((withOverall.notes as string[]).join("\n"), /overall_row/);
  }));

test("a file announces its headers as it writes them, and any title can name it", () =>
  withKernel(async ({ db, service, dir }) => {
    const { create, download } = harness(openConfig(dir), db, service);
    const [scan, aggregate] = byDepartment.steps;
    const title = `${"汉".repeat(59)}📊`;
    const run = await shownTo(service, localAdmin, {
      metrics: [
        {
          inline: {
            title,
            steps: [
              scan,
              {
                ...aggregate,
                by: ["org_name"],
                measures: {
                  a: { op: "count_distinct", column: "employee_id", title: "=x" },
                  b: { op: "count_distinct", column: "employee_id", title: "'=x" },
                },
              },
            ],
          },
        },
      ],
      clock: "2026-10",
    });
    const made = await create(localAdmin, run.run_id);
    const response = await download(made.download_url);
    assert.equal(response.status, 200);
    const encoded = response.headers.get("content-disposition")!.split("UTF-8''")[1]!;
    assert.equal(decodeURIComponent(encoded), made.filename);
    assert.ok((made.filename as string).startsWith(`${title}_`));
    const [header] = (await response.text()).replace(/^\uFEFF/, "").split("\r\n");
    const announced = (made.columns as { title: string }[]).map((c) => c.title);
    assert.equal(header, announced.join(","));
    assert.equal(new Set(announced).size, 3);
  }));

test("the audit of an export names every source accessed by the card and its reference side", () =>
  withKernel(async ({ db, service, dir }) => {
    const { create, download } = harness(openConfig(dir), db, service);
    const leavers = await defineAndQuery(
      service,
      localAdmin,
      {
        based_on: { unit_id: "headcount_by_org" },
        title: "各组织离职人数",
        steps: [
          { id: "base", op: "scan", source: "leavers", time: "all_history" },
          {
            id: "by_org",
            op: "aggregate",
            from: "base",
            by: ["org_name"],
            measures: {
              headcount: { op: "count_distinct", column: "employee_id", title: "在职人数" },
            },
          },
        ],
      },
      "2026-10",
    );
    assert.ok(leavers.ok, JSON.stringify(leavers));
    const compared = await shownTo(service, localAdmin, {
      metrics: ["headcount_by_org"],
      clock: "2026-10",
      compare_to: leavers.payload.run_id,
    });
    assert.equal(compared.comparison?.comparable, true);
    const plain = await shownTo(service, localAdmin, {
      metrics: ["headcount_by_org"],
      clock: "2026-10",
    });
    for (const { run_id } of [compared, plain]) {
      const { download_url } = await create(localAdmin, run_id);
      assert.equal((await download(download_url)).status, 200);
    }
    const sources = db
      .prepare(
        "SELECT action, accessed_sources_json AS sources FROM kernel_audit_log WHERE action IN ('tool.create_export', 'export_csv') ORDER BY id",
      )
      .all()
      .map((row) => Object.values(row as Record<string, string>));
    assert.deepEqual(sources, [
      ["tool.create_export", '["leavers","staff"]'],
      ["export_csv", '["leavers","staff"]'],
      ["tool.create_export", '["staff"]'],
      ["export_csv", '["staff"]'],
    ]);
  }));

for (const [when, limits] of [
  ["", undefined],
  // So tight that every step folds, which rewrites the turn that is still running.
  [" while it folds", { high: 1, low: 0, max: 1_000_000 }],
] as const)
  test(`a conversation keeps no download link at any point of its turn${when}, and depends on the run`, () =>
    withKernel(async ({ db, service, dir }) => {
      const { surface } = harness(openConfig(dir), db, service);
      // Computed outside the conversation, which only ever names it.
      const { run_id } = await shownTo(service, analystA, {
        metrics: ["headcount_by_org"],
        clock: "2026-10",
        compare_to: "mom",
      });
      const stored = () =>
        JSON.stringify(
          db.prepare("SELECT content, messages_json, trace_json FROM kernel_agent_turn").all(),
        );
      const LINK = /\/api\/exports\/[\w-]{43}/;
      const NOTE = "（一次性下载链接未持久保存，如需下载请重新调用 create_export）";
      const checkpoints: string[] = [];
      const { provider, requests } = scripted([
        () => [call("query", { metrics: ["headcount_by_org"], clock: "2026-09" })],
        () => [call("create_export", { run_id })],
        () => {
          checkpoints.push(stored());
          return [call("lookup", { kind: "organizations" })];
        },
        () => {
          checkpoints.push(stored());
          return [say("已生成。")];
        },
        () => [say("好。")],
      ]);
      const agent = agentFor(service, db, provider, { surface, ...(limits && { limits }) });
      const session_id = sessionOf(await converse(agent, analystA, { message: "导出" }));
      const url = JSON.parse(lastToolResult(requests[2]!)).download_url as string;
      assert.match(url, LINK, "the model reads the link itself");
      const folded = requests[2]!.messages.filter((m) => m.content.includes("较早查询结果已折叠"));
      assert.equal(folded.length, limits ? 1 : 0);
      assert.ok(checkpoints[0]!.includes(NOTE));
      for (const text of [...checkpoints, stored()]) {
        assert.doesNotMatch(text, LINK);
        assert.ok(!text.includes(url.split("/").at(-1)!));
      }

      const bound = db
        .prepare(
          "SELECT r.presented FROM kernel_agent_turn_run r JOIN kernel_agent_turn t ON t.id = r.turn_id WHERE t.session_id = ? AND r.comparison_id = ?",
        )
        .all(session_id, run_id)
        .map((row) => ({ ...(row as object) }));
      assert.deepEqual(bound, [{ presented: 0 }]);
      await converse(agent, analystA, { message: "继续", session_id });
      assert.doesNotMatch(JSON.stringify(requests.at(-1)), LINK);

      const locked = async (principal: Principal) => {
        assert.equal((await agent.getSession(principal, session_id))?.locked, true);
        await assert.rejects(
          converse(agent, principal, { message: "再说一遍", session_id }),
          /已锁定/,
        );
      };
      assert.notEqual((await agent.getSession(analystA, session_id))?.locked, true);
      await locked({ ...analystA, orgScope: { kind: "scoped", department_ids: ["D11"] } });
      // The exported run alone out of reach locks it too: only its binding can tell.
      const { base } = db
        .prepare("SELECT base_run_id AS base FROM kernel_run_comparison WHERE id = ?")
        .get(run_id) as { base: string };
      db.prepare(REVOKE_RUN).run(base);
      await locked(analystA);
    }));

test("the shared surface is kept per export store, and without one the tool is not offered", () =>
  withKernel(async ({ service }) => {
    const exports = { baseUrl: BASE, tickets: new ExportTicketStore() };
    const deps = { kernel: service, exports };
    assert.equal(sharedToolSurface({ ...deps }), sharedToolSurface({ ...deps }));
    const names = (surface: ReturnType<typeof sharedToolSurface>) =>
      surface.modelToolsFor(admin).map((t) => t.name);
    assert.ok(names(sharedToolSurface(deps)).includes("create_export"));
    assert.ok(!names(sharedToolSurface({ kernel: service })).includes("create_export"));
  }));

test("invalid, expired and foreign tickets read alike and leave no trace in the audit", () =>
  withKernel(async ({ db, service, dir }) => {
    const { exports, gone } = harness(openConfig(dir), db, service);
    const run = await shownTo(service, localAdmin, { metrics: ["headcount_by_org"] });
    const before = audits(db).length;
    const url = (ticket: string) => `${BASE}/api/exports/${ticket}`;
    const issue = (userId: string, now?: number) =>
      exports.tickets.issue({ userId, runId: run.run_id, channel: "mcp" }, now).ticket;
    for (const ticket of ["", "short", "x".repeat(43), "x".repeat(200), "a/b", "..%2f"])
      await gone(url(ticket));
    await gone(url(issue("local", Date.now() - EXPORT_TICKET_TTL_MS)));
    // Open mode resolves any id to the local administrator, who is not the one it was issued to.
    await gone(url(issue("someone-else")));
    assert.equal(audits(db).length, before);
  }));

test("a ticket answers to its account as it is at the download", () =>
  withKernel(async ({ db, service, dir }) => {
    const config = readConfig({
      PA_AUTH_SECRET: randomBytes(32).toString("hex"),
      PA_BASE_URL: BASE,
      PA_SERVER_DATA_DIR: dir,
    });
    const accounts = await openAuth(config);
    try {
      const { services, exports, create, download, gone } = harness(config, db, service, accounts);
      const everything = {
        role: "user" as const,
        orgScope: { kind: "all" as const },
        packIds: [PACK_IDS.standard],
      };
      const password = randomBytes(18).toString("base64url");
      const { id, revision } = await services.users.create(localAdmin, {
        name: "Member",
        email: "member@example.com",
        password,
        ...everything,
      });
      const member: Principal = {
        ...admin,
        ...everything,
        userId: id,
      };
      const { run_id } = await shownTo(service, member, {
        metrics: ["headcount_by_org"],
        clock: "2026-10",
      });
      const link = async () => (await create(member, run_id)).download_url;
      assert.equal((await download(await link())).status, 200);

      const narrowed = await link();
      const updated = await services.users.updateAuthorization(localAdmin, id, {
        ...everything,
        orgScope: { kind: "scoped", organizations: ["Org A"] },
        revision,
      });
      await gone(narrowed);
      const { action, outcome, user_id } = audits(db).at(-1)!;
      assert.deepEqual([action, outcome, user_id], ["export_csv", "error", id]);
      await services.users.updateAuthorization(localAdmin, id, {
        ...everything,
        revision: updated.revision,
      });

      // Suspended outside the console, so the ticket itself is still there to be refused.
      const { internalAdapter } = await accounts.auth.$context;
      const banned = await link();
      await internalAdapter.updateUser(id, { banned: true });
      await gone(banned);
      await internalAdapter.updateUser(id, { banned: false });

      const ticketOf = (url: string) => url.split("/").at(-1)!;
      const reset = await link();
      await services.users.resetPassword(localAdmin, id, `${password}x`);
      assert.equal(exports.tickets.consume(ticketOf(reset)), undefined);
      const suspended = await link();
      await services.users.setBanned(localAdmin, id, true);
      await services.users.setBanned(localAdmin, id, false);
      await gone(suspended);
    } finally {
      accounts.db.close();
    }
  }));

test("a card tool called without its card sends a model to its own tool, a card to a new query", () =>
  withKernel(async ({ db, service, webDir }) => {
    const call = async (name: string, args: Record<string, unknown>) => {
      const response = await serveKernelMcp(
        new Request(`${BASE}/mcp`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json, text/event-stream",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name, arguments: args },
          }),
        }),
        admin,
        { kernel: service, exports: { baseUrl: BASE, tickets: new ExportTicketStore() } },
        false,
        webDir,
      );
      const text = await response.text();
      const { result } = JSON.parse(/^data: ?(.+)$/m.exec(text)?.[1] ?? text);
      assert.equal(result.isError, true);
      return JSON.parse(result.content[0].text);
    };
    for (const widget_token of [undefined, "", "  "]) {
      const refused = await call("export_csv", { run_id: "r", widget_token });
      assert.deepEqual([refused.code, refused.disposition], ["FORBIDDEN", "retry_with_fix"]);
      assert.match(refused.message, /请调用 create_export/);
      assert.match(refused.next_action, /create_export/);
    }
    for (const [tool, expected] of [
      ["rerun_card", /query.*from/],
      ["list_dimension_values", /lookup/],
      ["compare_baseline", /baseline/],
      ["metric_recipe", /catalog.*inspect/],
      ["explain_card", /explain/],
    ] as const) {
      const other = await call(tool, { run_id: "r" });
      assert.deepEqual([other.code, other.disposition], ["FORBIDDEN", "retry_with_fix"]);
      assert.match(other.message, /仅供卡片界面使用，请勿直接调用/);
      assert.match(other.next_action, expected);
    }
    const expired = await call("export_csv", { run_id: "r", widget_token: "a.b" });
    assert.deepEqual([expired.code, expired.disposition], ["FORBIDDEN", "stop_and_explain"]);
    assert.equal(expired.message, "这张卡片已过期，请在对话里重新查询");
    assert.ok(audits(db).every((a) => a.outcome === "error" && a.channel === "mcp"));
  }));
