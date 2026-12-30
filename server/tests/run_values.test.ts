import { strict as assert } from "node:assert";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "bun:test";
import { type CrystalBoxPayload, CrystalBoxPayloadSchema } from "@pa/kernel";
import { formatQueryForAgent } from "../src/kernel/agent_format.ts";
import { boardMonthClock, KernelBoardService } from "../src/kernel/boards.ts";
import { describeKernelError, KernelRequestError, kernelErrors } from "../src/kernel/errors.ts";
import { type ExecutionEnvelope, ExecutionGate } from "../src/kernel/execution.ts";
import { queryInput } from "../src/kernel/inputs.ts";
import { defineInput } from "../src/kernel/metric_definition.ts";
import { KernelStore } from "../src/kernel/store.ts";
import { sharedToolSurface } from "../src/kernel/tools.ts";
import { PlatformError } from "../src/platform/errors.ts";
import { RuntimeLifecycle } from "../src/platform/lifecycle.ts";
import type { SqliteDatabase } from "../src/storage/sqlite.ts";
import {
  HEADCOUNT_UNIT,
  MONTHLY_PLAN,
  PRINCIPALS,
  VINTAGE_1,
  VINTAGE_2,
  withKernel,
} from "./kernel_fixture.ts";

const { admin, analystA, viewerB } = PRINCIPALS;
const query = { metrics: ["headcount_by_org"], clock: "2026-10" };
const EXPIRED = "2000-01-01T00:00:00.000Z";

type Row = Record<string, string | number | null>;
const all = (db: SqliteDatabase, sql: string, ...args: string[]) =>
  (db.prepare(sql).all(...args) as Row[]).map((row) => ({ ...row }));
const count = (db: SqliteDatabase, table: string) =>
  Number(all(db, `SELECT count(*) AS n FROM ${table}`)[0]!.n);
const audits = (db: SqliteDatabase) =>
  all(
    db,
    "SELECT action, channel, target_id, run_id, outcome, error_code FROM kernel_audit_log ORDER BY id",
  );
/** Everything a run is, apart from the lease that keeps it. */
const values = (db: SqliteDatabase) =>
  all(db, "SELECT * FROM kernel_run ORDER BY id").map(({ expires_at: _, ...value }) => value);

/** A payload as it reads back from storage: absent optional fields are absent, not undefined. */
const asStored = <T>(value: T): T => JSON.parse(JSON.stringify(value));

const staleCard = (card: CrystalBoxPayload) => ({
  ...card,
  stale: true,
  columns: card.columns.map(({ drilldown, ...column }) =>
    drilldown ? { ...column, records_unavailable: "stale" } : column,
  ),
});

const refused = (status: number, code: string) => (error: unknown) => {
  assert.ok(error instanceof KernelRequestError, String(error));
  assert.deepEqual([error.status, error.code], [status, code]);
  return true;
};
const untilAborted = (signal: AbortSignal) =>
  new Promise<never>((_, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
  });
const turn = () => new Promise((resolve) => setImmediate(resolve));

test("an equal run is one stored value, served without entering the execution gate", () =>
  withKernel(async ({ service, db, publish }) => {
    const first = asStored(
      await service.queries.runAlgebraicQuery(admin, query, undefined, { channel: "web" }),
    );
    assert.ok(first.ok);
    const stored = values(db);
    // A cancelled call fails as soon as it asks for a DuckDB slot; a stored value never asks.
    const cancelled = () => ({ signal: AbortSignal.abort(), channel: "web" }) as const;
    const again = await service.queries.runAlgebraicQuery(admin, query, undefined, cancelled());
    assert.ok(again.ok);
    assert.deepEqual(again.payload, first.payload);
    assert.deepEqual(values(db), stored);
    await assert.rejects(
      service.queries.runAlgebraicQuery(
        admin,
        { ...query, clock: "2026-11" },
        undefined,
        cancelled(),
      ),
      { name: "AbortError" },
    );
    const run_id = first.payload.run_id;
    assert.deepEqual(audits(db), [
      { action: "query", channel: "web", target_id: null, run_id, outcome: "ok", error_code: null },
      { action: "query", channel: "web", target_id: null, run_id, outcome: "ok", error_code: null },
      {
        action: "query",
        channel: "web",
        target_id: null,
        run_id: null,
        outcome: "error",
        error_code: "ABORTED",
      },
    ]);

    const twin = { ...admin, userId: "admin_twin", email: "twin@example.test", name: "twin" };
    const others = [
      await service.queries.runAlgebraicQuery(twin, query),
      await service.queries.runAlgebraicQuery(admin, { ...query, clock: "2026-11" }),
      await service.queries.runAlgebraicQuery(admin, { ...query, limit: 1 }),
      await service.queries.runAlgebraicQuery(admin, {
        ...query,
        org_scope: [{ kind: "scoped", organizations: ["Org A"] }],
      }),
      await service.queries.runAlgebraicQuery(analystA, query),
    ];
    const ids = others.map((result) => {
      assert.ok(result.ok, JSON.stringify(result));
      return result.payload.run_id;
    });
    assert.equal(new Set([run_id, ...ids]).size, 6);
    assert.deepEqual(others[0]!.ok && others[0].payload.rows, first.payload.rows);
    await assert.rejects(service.cards.getCrystalPayload(twin, run_id), refused(404, "NOT_FOUND"));
    await assert.rejects(
      service.cards.getCrystalPayload(admin, ids[0]!),
      refused(404, "NOT_FOUND"),
    );

    await publish(VINTAGE_2);
    const republished = await service.queries.runAlgebraicQuery(admin, query);
    assert.ok(republished.ok);
    assert.notEqual(republished.payload.run_id, run_id);
    assert.equal(republished.payload.publication_version, VINTAGE_2);
    assert.equal(count(db, "kernel_run"), 7);
  }));

/** Queries whose view goes by an id made up for the occasion, in each way one can be asked. */
const unnamedViews = [
  { ...query, metrics: [{ unit_id: "headcount_by_org", as: "people" }] },
  {
    ...query,
    metrics: [
      { unit_id: "headcount_by_org", as: "people" },
      { unit_id: "headcount_by_org", as: "staff" },
    ],
  },
  { ...query, sort: [{ column: "headcount", direction: "desc" }], limit: 1 },
];
/** What a card goes by, whichever way it was reached. */
const namesOf = (payload: CrystalBoxPayload) => [
  payload.run_id,
  payload.view_spec.id,
  payload.title,
];

test("a run served again is its own card, down to the names made up for its view", () =>
  withKernel(async ({ service, publish }) => {
    const ask = async (input: object) => {
      const result = await service.queries.runAlgebraicQuery(admin, input);
      assert.ok(result.ok, JSON.stringify(result));
      return asStored(result.payload);
    };
    const cards: CrystalBoxPayload[] = [];
    for (const input of unnamedViews) {
      const [first, again] = [await ask(input), await ask(input)];
      assert.deepEqual(namesOf(again), namesOf(first), JSON.stringify(input));
      assert.deepEqual(again, first);
      cards.push(first);
    }
    assert.equal(new Set(cards.map((c) => c.run_id)).size, cards.length);
    // And read back from the store, before and after newer data is published.
    const stored = async (card: CrystalBoxPayload) =>
      asStored(await service.cards.getCrystalPayload(admin, card.run_id));
    for (const card of cards) assert.deepEqual(await stored(card), card);
    await publish(VINTAGE_2);
    for (const card of cards) {
      assert.deepEqual(await stored(card), staleCard(card));
    }
  }));

test("equal runs racing each other are all served the card of the one that was stored", () =>
  withKernel(async ({ service }) => {
    for (const input of unnamedViews) {
      const raced = await Promise.all(
        Array.from({ length: 4 }, () => service.queries.runAlgebraicQuery(admin, input)),
      );
      const cards = raced.map((result) => {
        assert.ok(result.ok, JSON.stringify(result));
        return asStored(result.payload);
      });
      const kept = await service.cards.getCrystalPayload(admin, cards[0]!.run_id);
      for (const card of cards) assert.deepEqual(card, asStored(kept), JSON.stringify(input));
    }
  }));

test("equal runs racing each other settle on the one that was stored first", () =>
  withKernel(async ({ service, db }) => {
    const raced = await Promise.all(
      Array.from({ length: 4 }, () => service.queries.runAlgebraicQuery(admin, query)),
    );
    const ids = raced.map((result) => (result.ok ? result.payload.run_id : undefined));
    assert.equal(new Set(ids).size, 1);
    assert.deepEqual(
      all(db, "SELECT id FROM kernel_run").map((row) => row.id),
      [ids[0]],
    );
  }));

test("a comparison is an immutable record over two runs and its card restores whole", () =>
  withKernel(async ({ service, db }) => {
    const plain = asStored(await service.queries.runAlgebraicQuery(admin, query));
    assert.ok(plain.ok);
    const base = plain.payload.run_id;
    const stored = values(db);

    const compared = asStored(
      await service.queries.runAlgebraicQuery(admin, { ...query, compare_to: "mom" }),
    );
    assert.ok(compared.ok && compared.comparison);
    const card = compared.payload.run_id;
    const reference = compared.comparison.reference_run_id!;
    const [storedComparison] = all(db, "SELECT comparison_json FROM kernel_run_comparison");
    assert.deepEqual(JSON.parse(String(storedComparison!.comparison_json)), {
      kind: "mom",
      compare_to: "mom",
      point_pairs: [{ current_label: "2026-10", reference_label: "2026-09" }],
      reference_run_id: reference,
    });
    assert.equal(new Set([base, card, reference]).size, 3);
    assert.deepEqual(compared.payload, {
      ...plain.payload,
      view_spec: { ...plain.payload.view_spec, compare_to: "mom" },
      run_id: card,
      comparison: compared.comparison,
    });
    assert.deepEqual(
      all(db, "SELECT id, base_run_id, reference_run_id FROM kernel_run_comparison"),
      [{ id: card, base_run_id: base, reference_run_id: reference }],
    );
    assert.deepEqual(
      values(db).filter((run) => run.id === base),
      stored,
    );
    assert.equal(count(db, "kernel_run"), 2);

    assert.deepEqual(await service.cards.getCrystalPayload(admin, card), compared.payload);
    assert.deepEqual(await service.cards.getCrystalPayload(admin, base), plain.payload);
    const reopened = await service.queries.runAlgebraicQuery(admin, { from: card });
    assert.ok(reopened.ok);
    assert.deepEqual(reopened.payload, compared.payload);
    const repeated = await service.queries.runAlgebraicQuery(admin, {
      ...query,
      compare_to: "mom",
    });
    assert.ok(repeated.ok);
    assert.equal(repeated.payload.run_id, card);
    const rerun = await service.queries.rerunCard(admin, { run_id: card, compare_to: "mom" });
    assert.ok(rerun.ok);
    assert.equal(rerun.payload.run_id, card);
    assert.equal(count(db, "kernel_run_comparison"), 1);
    assert.equal(count(db, "kernel_run"), 2);

    // A card compared against a comparison card is measured against that card's run.
    const againstCard = await service.queries.runAlgebraicQuery(admin, {
      ...query,
      clock: "2026-11",
      compare_to: card,
    });
    assert.ok(againstCard.ok);
    assert.equal(againstCard.comparison?.reference_run_id, base);

    assert.equal((await service.queries.exportCsv(admin, { run_id: card })).row_count, 2);
    const saved = await service.views.saveArtifact(admin, { run_id: card });
    assert.deepEqual(saved.view_spec.metrics, plain.payload.view_spec.metrics);
    assert.deepEqual(
      audits(db).map((a) => [a.action, a.run_id]),
      [
        ["query", base],
        ["query", card],
        ["query", card],
        ["query", card],
        ["card_rerun", card],
        ["query", againstCard.payload.run_id],
        ["export_csv", card],
        ["artifact_save", card],
      ],
    );

    // Reclaiming a run reclaims the comparisons over it.
    db.prepare("UPDATE kernel_run SET expires_at = ? WHERE id = ?").run(EXPIRED, reference);
    await assert.rejects(service.cards.getCrystalPayload(admin, card), refused(404, "NOT_FOUND"));
    new KernelStore(db).purgeExpiredRuns();
    assert.deepEqual(
      all(db, "SELECT id FROM kernel_run_comparison").map((row) => row.id),
      [againstCard.payload.run_id],
    );
    assert.deepEqual(await service.cards.getCrystalPayload(admin, base), plain.payload);
  }));

test("a card on an earlier publication is stale, a card the caller no longer covers is refused", () =>
  withKernel(async ({ service, publish }) => {
    const ran = asStored(await service.queries.runAlgebraicQuery(analystA, query));
    assert.ok(ran.ok);
    const { run_id } = ran.payload;
    assert.deepEqual(await service.cards.resolveCard(analystA, run_id), {
      payload: ran.payload,
      stale: false,
    });
    await publish(VINTAGE_2);
    assert.deepEqual(await service.cards.resolveCard(analystA, run_id), {
      payload: staleCard(ran.payload),
      stale: true,
    });
    await assert.rejects(
      service.cards.resolveCard({ ...analystA, orgScope: viewerB.orgScope }, run_id),
      refused(403, "FORBIDDEN"),
    );
  }));

test("新发布只阻断原本可查的明细，权限和不支持原因在旧卡及直接请求中保持一致", () =>
  withKernel(async ({ service, publish }) => {
    const plan = await service.queries.runAlgebraicQuery(admin, {
      clock: "2026-12",
      metrics: [{ inline: MONTHLY_PLAN }],
      group_by: ["plan_month"],
    });
    const limited = await service.queries.runAlgebraicQuery(analystA, query);
    const granted = await service.queries.runAlgebraicQuery(admin, query);
    assert.ok(plan.ok && limited.ok && granted.ok);
    await publish(VINTAGE_2);
    for (const [reader, run, measure, reason, code] of [
      [admin, plan, "planned", "unsupported", "FORBIDDEN"],
      [analystA, limited, "headcount", "permission", "PII_UNAUTHORIZED"],
      [admin, granted, "headcount", "stale", "STALE_PUBLICATION"],
    ] as const) {
      const { run_id } = run.payload;
      const payload = await service.cards.openCrystalCard(reader, run_id);
      assert.equal(payload.stale, true);
      assert.equal(payload.columns.find((c) => c.key === measure)?.records_unavailable, reason);
      const summary = formatQueryForAgent(payload);
      assert.equal(summary.stale, true);
      assert.deepEqual(summary.record_actions, [{ measure, unavailable: reason }]);
      await assert.rejects(
        service.drilldown.inspectRecords(reader, { kind: "people", run_id, row: 0, measure }),
        {
          code,
        },
      );
    }
  }));

test("the execution gate bounds concurrency, admits waiters in arrival order and refuses overflow", async () => {
  const gate = new ExecutionGate(new RuntimeLifecycle(), {
    maxConcurrentQueries: 2,
    maxQueuedQueries: 1,
  });
  const started: string[] = [];
  const finish = new Map<string, () => void>();
  const hold = (name: string, signal?: AbortSignal) =>
    gate.run({ signal }, () => {
      started.push(name);
      return new Promise<string>((resolve) => finish.set(name, () => resolve(name)));
    });
  const [a, b, c] = [hold("a"), hold("b"), hold("c")];
  await turn();
  assert.deepEqual(started, ["a", "b"]);
  await assert.rejects(hold("overflow"), refused(429, "TOO_MANY_REQUESTS"));

  finish.get("a")!();
  assert.equal(await a, "a");
  await turn();
  assert.deepEqual(started, ["a", "b", "c"]);

  // A waiter whose caller gives up leaves the queue to the next one.
  const controller = new AbortController();
  const abandoned = hold("abandoned", controller.signal);
  controller.abort();
  await assert.rejects(abandoned, { name: "AbortError" });
  const d = hold("d");
  finish.get("b")!();
  finish.get("c")!();
  assert.deepEqual(await Promise.all([b, c]), ["b", "c"]);
  await turn();
  finish.get("d")!();
  assert.equal(await d, "d");
  assert.deepEqual(started, ["a", "b", "c", "d"]);
});

test("the gate's deadline covers queueing and reads as a timeout, a caller's cancellation stays a cancellation", async () => {
  const gate = new ExecutionGate(new RuntimeLifecycle(), {
    queryTimeoutMs: 20,
    maxConcurrentQueries: 1,
  });
  for (const pending of [gate.run({}, untilAborted), gate.run({}, untilAborted)])
    await assert.rejects(pending, refused(504, "QUERY_TIMEOUT"));
  await assert.rejects(gate.run({ timeoutMs: 1 }, untilAborted), refused(504, "QUERY_TIMEOUT"));
  const controller = new AbortController();
  const cancelled = gate.run({ signal: controller.signal }, untilAborted);
  controller.abort();
  await assert.rejects(cancelled, { name: "AbortError" });
  assert.equal(await gate.run({}, async () => "free"), "free");
});

test("capacity failures tell the model to wait and a timeout tells it to narrow", () => {
  const described = (error: unknown) => {
    const { code, disposition } = describeKernelError(error);
    return [code, disposition];
  };
  assert.deepEqual(described(kernelErrors.busy()), ["TOO_MANY_REQUESTS", "retry_later"]);
  assert.deepEqual(described(new PlatformError(429, "限流")), ["TOO_MANY_REQUESTS", "retry_later"]);
  assert.deepEqual(described(new PlatformError(503, "维护中")), [
    "SERVICE_UNAVAILABLE",
    "retry_later",
  ]);
  assert.deepEqual(described(kernelErrors.timeout(30_000)), ["QUERY_TIMEOUT", "retry_with_fix"]);
  assert.match(describeKernelError(kernelErrors.busy()).next_action, /不要修改入参/);
  assert.match(describeKernelError(kernelErrors.timeout(30_000)).message, /30 秒/);
  assert.match(describeKernelError(kernelErrors.timeout(30_000)).next_action, /不要原样重试/);
  // The message is shown to people; how a tool caller recovers stands apart from it.
  const gone = describeKernelError(kernelErrors.unreplayable("固定的那份历史数据已清理"));
  assert.equal(gone.message, "固定的那份历史数据已清理");
  assert.match(gone.next_action, /pin_mode: "latest"/);
  assert.match(describeKernelError(kernelErrors.notFound("找不到视图")).next_action, /catalog/);
  assert.match(describeKernelError(kernelErrors.stale()).next_action, /query/);
  assert.match(describeKernelError(kernelErrors.conflict("版本冲突")).next_action, /catalog/);
  const parseErr = (result: { success: boolean; error?: unknown }) => {
    assert.equal(result.success, false);
    return describeKernelError(result.error);
  };
  for (const [sample, expectedPath] of [
    [
      queryInput.safeParse({ metrics: [{ inline: { title: "测试", steps: 123 } }] }),
      /metrics\.0\.inline\.steps/,
    ],
    [queryInput.safeParse({ metrics: [{ inline: {} }] }), /metrics\.0\.inline\.title/],
    [
      queryInput.safeParse({ metrics: [{ aggregate: { title: "测试", source: "s" } }] }),
      /metrics\.0\.aggregate\.time/,
    ],
    [defineInput.safeParse({ title: "测试", steps: 123 }), /steps/],
  ] as const) {
    const describedErr = parseErr(sample);
    assert.match(describedErr.next_action, /include_guide: true/);
    assert.match(describedErr.message, expectedPath);
  }
  assert.match(
    parseErr(queryInput.safeParse({ filters: { add: [{ column: "org_name", op: "bad" }] } }))
      .message,
    /filters\.add\.0\.op/,
  );
  assert.match(
    parseErr(queryInput.safeParse({ org_scope: { organizations: [123] } })).message,
    /org_scope\.organizations\.0/,
  );
  for (const plainBad of [
    queryInput.safeParse({ metrics: [123] }),
    queryInput.safeParse({ metrics: [{}] }),
    queryInput.safeParse({ metrics: [{ unit_id: "foo", version: 123 }] }),
    queryInput.safeParse({ limit: 0 }),
  ])
    assert.doesNotMatch(parseErr(plainBad).next_action, /include_guide/);
});

test("a saturated kernel refuses the queries it cannot admit and serves them once it is free", () =>
  withKernel(
    async ({ service, db }) => {
      const tool = sharedToolSurface({ kernel: service })
        .modelToolsFor(admin)
        .find((t) => t.name === "query")!;
      const inputs = Array.from({ length: 6 }, (_, i) => ({ ...query, limit: i + 1 }));
      const outcomes = await Promise.all(
        inputs.map((input) => tool.execute(admin, input, { channel: "agent" })),
      );
      const busy = outcomes.flatMap((outcome) => (outcome.ok ? [] : [outcome.error]));
      assert.ok(busy.length > 0 && busy.length < outcomes.length, JSON.stringify(busy));
      for (const error of busy)
        assert.deepEqual([error.code, error.disposition], ["TOO_MANY_REQUESTS", "retry_later"]);
      assert.equal(count(db, "kernel_run"), outcomes.length - busy.length);
      assert.deepEqual(
        audits(db)
          .map((a) => [a.action, a.channel, a.error_code])
          .sort(),
        outcomes
          .map((outcome) => ["query", "agent", outcome.ok ? null : "TOO_MANY_REQUESTS"])
          .sort(),
      );
      for (const input of inputs) assert.equal((await tool.execute(admin, input)).ok, true);
      assert.equal(count(db, "kernel_run"), inputs.length);
    },
    { maxConcurrentQueries: 1, maxQueuedQueries: 0 },
  ));

test("a query past its time budget is interrupted with a narrowing diagnostic and stores nothing", () =>
  withKernel(
    async ({ service, db }) => {
      const tool = sharedToolSurface({ kernel: service })
        .modelToolsFor(admin)
        .find((t) => t.name === "query")!;
      const outcomes = await Promise.all(
        Array.from({ length: 6 }, (_, i) => tool.execute(admin, { ...query, limit: i + 1 })),
      );
      const late = outcomes.flatMap((outcome) => (outcome.ok ? [] : [outcome.error]));
      assert.ok(late.length > 0);
      for (const error of late)
        assert.deepEqual([error.code, error.disposition], ["QUERY_TIMEOUT", "retry_with_fix"]);
      assert.equal(count(db, "kernel_run"), outcomes.length - late.length);
      assert.equal(audits(db).filter((a) => a.error_code === "QUERY_TIMEOUT").length, late.length);
    },
    { queryTimeoutMs: 1, maxConcurrentQueries: 1 },
  ));

test("every action leaves one audit entry naming its channel and target", () =>
  withKernel(async ({ service, db, publish }) => {
    const surface = sharedToolSurface({ kernel: service });
    const tool = (name: string) =>
      [...surface.modelToolsFor(admin), ...surface.appTools].find((t) => t.name === name)!;
    const boards = new KernelBoardService({ db, kernel: service });
    const seen = () => audits(db).map((a) => [a.action, a.channel, a.target_id, a.run_id]);
    const web = () => ({ channel: "web" }) as const;

    const compared = await tool("query").execute(
      admin,
      { ...query, compare_to: "mom" },
      { channel: "agent" },
    );
    assert.ok(compared.ok);
    const card = compared.structured.run_id as string;
    const rerun = await tool("rerun_card").execute(
      admin,
      { run_id: card, clock: "2026-11" },
      {
        channel: "mcp",
      },
    );
    assert.ok(rerun.ok);
    const saved = await service.views.saveArtifact(
      admin,
      { run_id: card, visibility: "shared" },
      web(),
    );
    const board = await boards.create(
      admin,
      {
        title: "审计看板",
        tiles: [{ kind: "artifact", artifact_id: saved.id, layout: { x: 0, y: 0, w: 6, h: 4 } }],
      },
      web(),
    );
    const ref = { board_id: board.id, tile_id: board.tiles[0]!.id };
    const tile = await boards.runTile(admin, { ...ref, compare_to: "mom" }, web());
    await boards.update(admin, board.id, { title: "审计看板（改）" }, web());
    await publish(VINTAGE_2);
    const drift = await boards.compareTileDrift(admin, ref, web());
    await boards.archive(admin, board.id, web());
    assert.deepEqual(seen(), [
      ["query", "agent", null, card],
      ["card_rerun", "mcp", null, rerun.structured.run_id],
      ["artifact_save", "web", saved.id, card],
      ["board_create", "web", board.id, null],
      ["board_tile_run", "web", board.id, tile.payload.run_id],
      ["board_update", "web", board.id, null],
      ["board_tile_drift", "web", board.id, drift.latest.run_id],
      ["board_archive", "web", board.id, null],
    ]);
  }));

test("a tile compares one reference period and says why when that period cannot run", () =>
  withKernel(async ({ service, db }) => {
    const boards = new KernelBoardService({ db, kernel: service });
    const ran = await service.queries.runAlgebraicQuery(admin, query);
    assert.ok(ran.ok);
    const saved = await service.views.saveArtifact(admin, { run_id: ran.payload.run_id });
    const board = await boards.create(admin, {
      title: "对比看板",
      tiles: [{ kind: "artifact", artifact_id: saved.id, layout: { x: 0, y: 0, w: 6, h: 4 } }],
    });
    const ref = { board_id: board.id, tile_id: board.tiles[0]!.id };
    const runs = () => count(db, "kernel_run");

    const tile = await boards.runTile(admin, ref);
    assert.notEqual(tile.payload.run_id, ran.payload.run_id);
    const before = runs();
    const compared = await boards.runTile(admin, { ...ref, compare_to: "mom" });
    assert.equal(compared.payload.comparison?.kind, "mom");
    assert.deepEqual(compared.payload.meta.clock_points, ["2026-10"]);
    // The saved view has its own identity. Comparing it adds only the reference period.
    assert.equal(runs(), before + 1);
    const reference = await service.cards.getCrystalPayload(
      admin,
      compared.payload.comparison.reference_run_id!,
    );
    assert.deepEqual(reference.meta.clock_points, ["2026-09"]);
    assert.equal(reference.comparison, undefined);
    assert.equal(
      (await boards.runTile(admin, { ...ref, compare_to: "mom" })).payload.run_id,
      compared.payload.run_id,
    );
    assert.equal(runs(), before + 1);

    // A year has no month-over-month reference: the card stands and names the reason.
    const comparisons = count(db, "kernel_run_comparison");
    const yearly = await boards.runTile(admin, { ...ref, clock: "2025", compare_to: "mom" });
    assert.deepEqual(yearly.payload.meta.clock_points, ["2025"]);
    const missing = CrystalBoxPayloadSchema.parse(yearly.payload).comparison!;
    assert.equal(missing.comparable, false);
    assert.match(missing.note!, /^对照期无法计算：.*年份粒度仅支持同比/);
    assert.equal(missing.reference_run_id, undefined);
    assert.deepEqual(missing.deltas, []);
    assert.equal(count(db, "kernel_run_comparison"), comparisons);
    assert.equal(
      (await service.cards.getCrystalPayload(admin, yearly.payload.run_id)).comparison,
      undefined,
    );
    assert.deepEqual(
      audits(db)
        .slice(-3)
        .map((a) => [a.action, a.outcome, a.run_id]),
      [
        ["board_tile_run", "ok", compared.payload.run_id],
        ["board_tile_run", "ok", compared.payload.run_id],
        ["board_tile_run", "ok", yearly.payload.run_id],
      ],
    );
  }));

test("pinned-versus-latest is one comparison whether asked from a query or from a tile", () =>
  withKernel(async ({ service, db, publish }) => {
    const boards = new KernelBoardService({ db, kernel: service });
    const ran = await service.queries.runAlgebraicQuery(admin, query);
    assert.ok(ran.ok);
    const saved = await service.views.saveArtifact(admin, { run_id: ran.payload.run_id });
    const board = await boards.create(admin, {
      title: "漂移看板",
      tiles: [{ kind: "artifact", artifact_id: saved.id, layout: { x: 0, y: 0, w: 6, h: 4 } }],
    });
    await publish(VINTAGE_2);
    const drift = await boards.compareTileDrift(admin, {
      board_id: board.id,
      tile_id: board.tiles[0]!.id,
    });
    const asked = await service.queries.runAlgebraicQuery(admin, {
      from: saved.id,
      compare_to: "latest",
    });
    assert.ok(asked.ok && asked.comparison);
    assert.deepEqual(
      [asked.comparison.reference_run_id, asked.comparison.kind, asked.comparison.deltas],
      [drift.pinned.run_id, drift.comparison.kind, drift.comparison.deltas],
    );
    assert.equal(drift.pinned.publication_version, VINTAGE_1);
    assert.equal(drift.latest.publication_version, VINTAGE_2);
    assert.deepEqual(
      await service.cards.getCrystalPayload(admin, asked.payload.run_id),
      asStored({ ...drift.latest, run_id: asked.payload.run_id, comparison: asked.comparison }),
    );
  }));

test("a board month moves day, quarter and year clocks by whole periods of their own grain", () => {
  type Pin = Parameters<typeof boardMonthClock>[0];
  const pin = (clock_spec: Pin["clock_spec"]): Pin => ({
    mode: "fixed",
    resolved_points: [],
    clock_spec,
  });
  const at = (clock: string, month: string) =>
    boardMonthClock(pin({ kind: "point", at: clock }), month);
  assert.deepEqual(at("2026-02-15", "2026-05"), { kind: "point", at: "2026-05-15" });
  assert.deepEqual(at("2026-Q1", "2026-08"), { kind: "point", at: "2026-Q2" });
  assert.deepEqual(at("2026-Q1", "2026-09"), { kind: "point", at: "2026-Q3" });
  assert.deepEqual(at("2026-Q3", "2025-12"), { kind: "point", at: "2025-Q4" });
  assert.deepEqual(at("2025", "2026-11"), { kind: "point", at: "2025" });
  assert.deepEqual(at("2025", "2026-12"), { kind: "point", at: "2026" });
  assert.deepEqual(
    boardMonthClock(pin({ kind: "series", points: ["2025-Q3", "2025-Q4"] }), "2026-12"),
    { kind: "series", points: ["2026-Q3", "2026-Q4"] },
  );
  assert.deepEqual(
    boardMonthClock(
      pin({ kind: "range", grain: "quarter", from: "2025-Q1", to: "2025-Q4" }),
      "2026-07",
    ),
    { kind: "range", grain: "quarter", from: "2025-Q3", to: "2026-Q2" },
  );
  assert.deepEqual(
    boardMonthClock(pin({ kind: "range", grain: "year", from: "2023", to: "2025" }), "2027-12"),
    { kind: "range", grain: "year", from: "2025", to: "2027" },
  );
  assert.deepEqual(
    boardMonthClock(
      {
        mode: "relative",
        resolved_points: [],
        clock_spec: { kind: "latest" },
        relative: { kind: "trailing", unit: "year", count: 3 },
      },
      "2027-01",
    ),
    { kind: "series", points: ["2025-01", "2026-01", "2027-01"] },
  );
  assert.deepEqual(boardMonthClock(pin({ kind: "latest" }), "2027-01"), {
    kind: "point",
    at: "2027-01",
  });
});

test("no caller can opt out of the audit trail or be charged twice for one action", () =>
  withKernel(async ({ service, db }) => {
    const forged = { channel: "web", audited: true, claimed: true } as ExecutionEnvelope;
    const envelope = Object.freeze(forged);
    const run = await service.queries.runAlgebraicQuery(admin, query, undefined, envelope);
    assert.ok(run.ok);
    // The same envelope, budgeted or not, is still the same action.
    await service.queries.exportCsv(admin, { run_id: run.payload.run_id }, envelope);
    await service.queries.exportCsv(
      admin,
      { run_id: run.payload.run_id },
      service.gate.budgeted(envelope),
    );
    assert.deepEqual(
      audits(db).map((a) => a.action),
      ["query"],
    );
  }));

test("every refused request leaves the audit row its action would have", () =>
  withKernel(async ({ service, db }) => {
    const { queries, views, metrics, audit } = service;
    const boards = new KernelBoardService({ db, kernel: service });
    const tile = { board_id: "b", tile_id: "t" };
    const pin = {
      artifact: { run_id: "r" },
      size: { w: 6, h: 8 },
      board: { kind: "existing", id: "b", revision: 1 },
    };
    const requests: [string, string | null, string | null, string, () => Promise<unknown>][] = [
      [
        "artifact_run",
        "v",
        null,
        "VALIDATION_ERROR",
        () => queries.runArtifactCard(admin, { artifact_id: "v", pin_mode: "newest" }),
      ],
      [
        "artifact_run",
        "v",
        null,
        "NOT_FOUND",
        () => queries.runArtifactCard(admin, { artifact_id: "v" }),
      ],
      ["artifact_drift", "v", null, "NOT_FOUND", () => queries.compareArtifactDrift(admin, "v")],
      [
        "card_rerun",
        null,
        "r",
        "VALIDATION_ERROR",
        () => queries.rerunCard(admin, { run_id: "r", rows: [] }),
      ],
      ["card_rerun", null, "r", "NOT_FOUND", () => queries.rerunCard(admin, { run_id: "r" })],
      [
        "artifact_save",
        null,
        "r",
        "VALIDATION_ERROR",
        () => views.saveArtifact(admin, { run_id: "r", visibility: "public" }),
      ],
      ["artifact_save", null, "r", "NOT_FOUND", () => views.saveArtifact(admin, { run_id: "r" })],
      [
        "artifact_update",
        "v",
        null,
        "NOT_FOUND",
        () => views.changeArtifact(admin, "v", { title: "x", visibility: "shared" }),
      ],
      ["certify", null, null, "FORBIDDEN", () => metrics.certifyMetric(analystA, {})],
      ["certify", null, null, "VALIDATION_ERROR", () => metrics.certifyMetric(admin, {})],
      [
        "board_tile_run",
        "b",
        null,
        "VALIDATION_ERROR",
        () => boards.runTile(admin, { ...tile, month: "2026-13" }),
      ],
      ["board_tile_run", "b", null, "NOT_FOUND", () => boards.runTile(admin, tile)],
      ["board_tile_drift", "b", null, "NOT_FOUND", () => boards.compareTileDrift(admin, tile)],
      [
        "board_tile_upgrade",
        "b",
        null,
        "VALIDATION_ERROR",
        () => boards.upgradeTilePin(admin, { ...tile, target: "all" }),
      ],
      [
        "board_clone_freeze",
        "b",
        null,
        "VALIDATION_ERROR",
        () => boards.cloneFreeze(admin, "b", { title: "" }),
      ],
      ["board_pin", "b", "r", "VALIDATION_ERROR", () => boards.pinRun(admin, { ...pin, size: {} })],
      ["board_pin", "b", "r", "NOT_FOUND", () => boards.pinRun(admin, pin)],
      ["audit_export", null, null, "FORBIDDEN", () => audit.exportAuditEntries(analystA)],
    ];
    for (const [, , , , request] of requests) await assert.rejects(request());
    assert.deepEqual(
      audits(db),
      requests.map(([action, target_id, run_id, error_code]) => ({
        action,
        channel: null,
        target_id,
        run_id,
        outcome: "error",
        error_code,
      })),
    );
  }));

test("a cancelled action is recorded as cancelled whatever it failed with", () =>
  withKernel(async ({ service, db }) => {
    const caller = new AbortController();
    const run = service.gate.run.bind(service.gate);
    service.gate.run = async (envelope, work) => {
      await run(envelope, work);
      caller.abort("页面已关闭");
      throw new Error("connection closed");
    };
    await assert.rejects(
      service.queries.runAlgebraicQuery(admin, query, undefined, { signal: caller.signal }),
    );
    assert.deepEqual(
      audits(db).map((a) => [a.action, a.error_code]),
      [["query", "ABORTED"]],
    );
  }));

test("a budgeted action stops querying when its shared time is spent", async () => {
  const gate = new ExecutionGate(new RuntimeLifecycle(), { queryTimeoutMs: 20 });
  const attempts = async (envelope: ExecutionEnvelope) => {
    let started = 0;
    for (let i = 0; i < 12; i++)
      await assert.rejects(
        gate.run(envelope, (signal) => {
          started++;
          return untilAborted(signal);
        }),
        refused(504, "QUERY_TIMEOUT"),
      );
    return started;
  };
  assert.equal(await attempts({}), 12);
  const budgeted = gate.budgeted({});
  assert.equal(gate.budgeted(budgeted), budgeted);
  const started = await attempts(budgeted);
  assert.ok(started >= 1 && started <= 5, String(started));
});

test("a stored result over the caller's row cap is refused before any lease or query", () =>
  withKernel(async ({ service, db }) => {
    const run = await service.queries.runAlgebraicQuery(admin, query);
    assert.ok(run.ok);
    assert.ok(run.payload.rows.length > 1);
    const stored = all(db, "SELECT * FROM kernel_run");
    // Anything that asked for a DuckDB slot would fail as cancelled instead.
    const capped = await service.queries.runAlgebraicQuery(admin, query, undefined, {
      maxRows: 1,
      signal: AbortSignal.abort(),
    });
    assert.ok(!capped.ok);
    assert.deepEqual(
      capped.diagnostics.map((d) => d.code),
      ["RESULT_TOO_LARGE"],
    );
    assert.deepEqual(all(db, "SELECT * FROM kernel_run"), stored);
    const fresh = await service.queries.runAlgebraicQuery(
      admin,
      { ...query, clock: "2026-11" },
      undefined,
      { maxRows: 1 },
    );
    assert.ok(!fresh.ok);
    assert.deepEqual(
      fresh.diagnostics.map(({ message, suggestion }) => [message, suggestion]),
      capped.diagnostics.map(({ message, suggestion }) => [message, suggestion]),
    );
  }));

test("a comparison keeps the run it names for as long as itself", () =>
  withKernel(async ({ service, db }) => {
    const [base, reference] = [
      await service.queries.runAlgebraicQuery(admin, query),
      await service.queries.runAlgebraicQuery(admin, { ...query, clock: "2026-09" }),
    ];
    assert.ok(base.ok && reference.ok);
    const { run_id } = reference.payload;
    const soon = new Date(Date.now() + 60_000).toISOString();
    db.prepare("UPDATE kernel_run SET expires_at=? WHERE id=?").run(soon, run_id);
    const compared = await service.queries.runAlgebraicQuery(admin, {
      ...query,
      compare_to: run_id,
    });
    assert.ok(compared.ok);
    assert.equal(compared.payload.comparison?.reference_run_id, run_id);
    const expiry = (id: string) =>
      String(all(db, "SELECT expires_at FROM kernel_run WHERE id=?", id)[0]!.expires_at);
    assert.ok(expiry(run_id) >= expiry(base.payload.run_id));
  }));

test("rerunning a card unchanged returns the same run under the same space", () =>
  withKernel(async ({ service, db, dir, publish }) => {
    await mkdir(join(dir, "package", "views"));
    await writeFile(
      join(dir, "package", "views", "people_overview.json"),
      JSON.stringify({
        id: "people_overview",
        title: "人数总览",
        space: "official",
        metrics: [{ unit_id: "headcount_by_org" }],
        group_by: ["org_name"],
      }),
    );
    await publish(VINTAGE_2);
    const run = await service.queries.runAlgebraicQuery(admin, { from: "people_overview" });
    assert.ok(run.ok);
    assert.equal(run.payload.view_spec.space, "official");
    const again = await service.queries.rerunCard(admin, { run_id: run.payload.run_id });
    assert.ok(again.ok);
    assert.equal(again.payload.run_id, run.payload.run_id);
    assert.equal(again.payload.view_spec.space, "official");
    const confirmed = await service.queries.runAlgebraicQuery(admin, {
      from: "people_overview",
      group_by: ["org_name"],
    });
    assert.ok(confirmed.ok);
    assert.equal(confirmed.payload.run_id, run.payload.run_id);
    assert.equal(confirmed.payload.view_spec.space, "official");
    assert.equal(count(db, "kernel_run"), 1);
  }));

test("a named view and an ad-hoc query of the same shape are separate runs", () =>
  withKernel(async ({ service, db, dir, publish }) => {
    const second = { ...HEADCOUNT_UNIT, id: "headcount_again", title: "在职人数（复核）" };
    await writeFile(
      join(dir, "package", "units", "headcount_again.json"),
      JSON.stringify({
        ...second,
        steps: [
          second.steps[0],
          {
            ...second.steps[1],
            measures: { again: { op: "count_distinct", column: "employee_id", title: "复核人数" } },
          },
        ],
        assertions: [{ ...second.assertions[0], column: "again" }],
      }),
    );
    const metrics = ["headcount_by_org", "headcount_again"].map((unit_id) => ({ unit_id }));
    await mkdir(join(dir, "package", "views"));
    for (const id of ["people_overview", "people_board"])
      await writeFile(
        join(dir, "package", "views", `${id}.json`),
        JSON.stringify({
          id,
          title: "人数总览",
          space: "official",
          clock: { kind: "point", at: "2026-10" },
          metrics,
          group_by: ["org_name"],
        }),
      );
    await publish(VINTAGE_2);
    const ran = async (input: object) => {
      const result = await service.queries.runAlgebraicQuery(admin, { clock: "2026-10", ...input });
      assert.ok(result.ok, JSON.stringify(result));
      return result.payload;
    };
    const [overview, board] = [
      await ran({ from: "people_overview" }),
      await ran({ from: "people_board" }),
    ];
    assert.notEqual(overview.run_id, board.run_id);
    assert.deepEqual(
      [overview.view_spec.id, board.view_spec.id],
      ["people_overview", "people_board"],
    );
    // An unnamed view's random id names nothing, so equal ad-hoc queries stay one run.
    const adHoc = { metrics: ["headcount_by_org", "headcount_again"], group_by: ["org_name"] };
    assert.equal((await ran(adHoc)).run_id, (await ran(adHoc)).run_id);
    assert.equal(count(db, "kernel_run"), 3);
  }));

test("audit records an observation exclusion even when the excluded count is protected", () =>
  withKernel(async ({ service, db }) => {
    const recipe = {
      title: "满期人数",
      steps: [
        { id: "base", op: "scan", source: "staff", time: "at(clock)" },
        { id: "slice", op: "filter", from: "base", where: "department_id = 'D21'" },
        {
          id: "matched",
          op: "attach_survival",
          from: "slice",
          source: "survival",
          time: "all_history",
          entity_col: "employee_id",
          extra_on: ["snapshot_month = status_month"],
          horizon_guard: {
            anchor_col: "snapshot_month",
            window: "1 month",
            policy: "exclude_immature",
          },
        },
        {
          id: "total",
          op: "aggregate",
          from: "matched",
          by: [],
          measures: {
            all_mature: { op: "count_distinct", column: "employee_id", title: "满期人数" },
          },
        },
      ],
    };
    const result = await service.queries.runAlgebraicQuery(admin, {
      metrics: [{ inline: recipe }],
      clock: "2026-11",
    });
    assert.ok(result.ok);
    const gate = result.payload.run_facts.gates.find((g) => g.kind === "censored");
    assert.deepEqual(gate?.excluded, [{ clock_label: "2026-11", count: null }]);
    const store = new KernelStore(db);
    const latest = () => store.auditEntries({ since: "" }, 1).entries[0]!;
    assert.equal(latest().has_censored_samples, true);

    // An old sum gives evidence of an exclusion, but zero says nothing about a withheld count.
    const set = db.prepare("UPDATE kernel_audit_log SET censored_count=? WHERE run_id=?");
    set.run(111, result.payload.run_id);
    assert.equal(latest().has_censored_samples, true);
    assert.equal("censored_count" in latest(), false);
    set.run(0, result.payload.run_id);
    assert.equal("has_censored_samples" in latest(), false);
  }));
