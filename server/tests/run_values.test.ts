import { strict as assert } from "node:assert";
import { test } from "node:test";
import { boardMonthClock, KernelBoardService } from "../src/kernel/boards.ts";
import { describeKernelError, KernelRequestError, kernelErrors } from "../src/kernel/errors.ts";
import { ExecutionGate } from "../src/kernel/execution.ts";
import { KernelStore } from "../src/kernel/store.ts";
import { sharedToolSurface } from "../src/kernel/tools.ts";
import { PlatformError } from "../src/platform/errors.ts";
import type { SqliteDatabase } from "../src/storage/sqlite.ts";
import { PRINCIPALS, VINTAGE_1, VINTAGE_2, withKernel } from "./kernel_fixture.ts";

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
        org_scope: { kind: "scoped", organizations: ["Org A"] },
      }),
      await service.queries.runAlgebraicQuery(analystA, query),
    ];
    const ids = others.map((result) => {
      assert.ok(result.ok, JSON.stringify(result));
      return result.payload.run_id;
    });
    assert.equal(new Set([run_id, ...ids]).size, 6);
    assert.deepEqual(others[0]!.ok && others[0].payload.rows, first.payload.rows);
    await assert.rejects(service.views.getCrystalPayload(twin, run_id), refused(404, "NOT_FOUND"));
    await assert.rejects(
      service.views.getCrystalPayload(admin, ids[0]!),
      refused(404, "NOT_FOUND"),
    );

    await publish(VINTAGE_2);
    const republished = await service.queries.runAlgebraicQuery(admin, query);
    assert.ok(republished.ok);
    assert.notEqual(republished.payload.run_id, run_id);
    assert.equal(republished.payload.publication_version, VINTAGE_2);
    assert.equal(count(db, "kernel_run"), 7);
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
    const reference = compared.comparison.reference_run_id;
    assert.equal(new Set([base, card, reference]).size, 3);
    assert.deepEqual(compared.payload, {
      ...plain.payload,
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

    assert.deepEqual(await service.views.getCrystalPayload(admin, card), compared.payload);
    assert.deepEqual(await service.views.getCrystalPayload(admin, base), plain.payload);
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
    await assert.rejects(service.views.getCrystalPayload(admin, card), refused(404, "NOT_FOUND"));
    new KernelStore(db).purgeExpiredRuns();
    assert.deepEqual(
      all(db, "SELECT id FROM kernel_run_comparison").map((row) => row.id),
      [againstCard.payload.run_id],
    );
    assert.deepEqual(await service.views.getCrystalPayload(admin, base), plain.payload);
  }));

test("a card on an earlier publication is stale, a card the caller no longer covers is refused", () =>
  withKernel(async ({ service, publish }) => {
    const ran = asStored(await service.queries.runAlgebraicQuery(analystA, query));
    assert.ok(ran.ok);
    const { run_id } = ran.payload;
    assert.deepEqual(await service.views.resolveCard(analystA, run_id), {
      payload: ran.payload,
      stale: false,
    });
    await publish(VINTAGE_2);
    assert.deepEqual(await service.views.resolveCard(analystA, run_id), {
      payload: ran.payload,
      stale: true,
    });
    await assert.rejects(
      service.views.resolveCard({ ...analystA, orgScope: viewerB.orgScope }, run_id),
      refused(403, "FORBIDDEN"),
    );
  }));

test("the execution gate bounds concurrency, admits waiters in arrival order and refuses overflow", async () => {
  const gate = new ExecutionGate({ maxConcurrentQueries: 2, maxQueuedQueries: 1 });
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
  const gate = new ExecutionGate({ queryTimeoutMs: 20, maxConcurrentQueries: 1 });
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
});

test("a saturated kernel refuses the queries it cannot admit and serves them once it is free", () =>
  withKernel(
    async ({ service, db }) => {
      const tool = sharedToolSurface(service)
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
      const tool = sharedToolSurface(service)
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
    const surface = sharedToolSurface(service);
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
      ["artifact_run", "web", null, tile.payload.run_id],
      ["board_update", "web", board.id, null],
      ["artifact_drift", "web", saved.id, drift.latest.run_id],
      ["board_archive", "web", board.id, null],
    ]);
  }));

test("a tile compares one reference period and shows the card alone when that period cannot run", () =>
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

    const before = runs();
    const compared = await boards.runTile(admin, { ...ref, compare_to: "mom" });
    assert.equal(compared.payload.comparison?.kind, "mom");
    assert.deepEqual(compared.payload.meta.clock_points, ["2026-10"]);
    // The tile shows the run the view was saved from; only the reference period is new.
    assert.equal(runs(), before + 1);
    const reference = await service.views.getCrystalPayload(
      admin,
      compared.payload.comparison.reference_run_id,
    );
    assert.deepEqual(reference.meta.clock_points, ["2026-09"]);
    assert.equal(reference.comparison, undefined);
    assert.equal(
      (await boards.runTile(admin, { ...ref, compare_to: "mom" })).payload.run_id,
      compared.payload.run_id,
    );
    assert.equal(runs(), before + 1);

    // A year has no month-over-month reference: the card is shown uncompared.
    const yearly = await boards.runTile(admin, { ...ref, clock: "2025", compare_to: "mom" });
    assert.deepEqual(yearly.payload.meta.clock_points, ["2025"]);
    assert.equal(yearly.payload.comparison, undefined);
    assert.deepEqual(
      audits(db)
        .slice(-3)
        .map((a) => [a.action, a.outcome, a.run_id]),
      [
        ["artifact_run", "ok", compared.payload.run_id],
        ["artifact_run", "ok", compared.payload.run_id],
        ["artifact_run", "ok", yearly.payload.run_id],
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
      await service.views.getCrystalPayload(admin, asked.payload.run_id),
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
