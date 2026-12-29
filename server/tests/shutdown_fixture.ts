import assert from "node:assert/strict";
import { spyOn } from "bun:test";
import { DuckDBConnection, DuckDBInstance } from "@duckdb/node-api";
import type { Runtime } from "../src/runtime.ts";

/** Installed in the host subprocess after the real publication has loaded. */
export function observeQueryShutdown({ db, lifecycle }: Runtime, request: Request) {
  const stop = AbortSignal.any([request.signal, lifecycle.signal]);
  stop.addEventListener("abort", () => process.send!("abort"), { once: true });
  spyOn(DuckDBConnection.prototype, "runAndReadUntil").mockImplementation(async function (
    this: DuckDBConnection,
  ) {
    // Keep the executor's connection and interrupt handler, replacing only the tiny fixture scan.
    const pending = await this.start("SELECT sum(hash(i)) FROM range(10000000000) t(i)");
    try {
      const result = pending.readAll();
      process.send!("pending");
      return await result;
    } catch (error) {
      assert.match(String(error), /interrupt/i);
      process.send!("interrupted");
      throw error;
    } finally {
      pending.closeSync();
    }
  });
  const closeDuck = DuckDBInstance.prototype.closeSync;
  spyOn(DuckDBInstance.prototype, "closeSync").mockImplementation(function (this: DuckDBInstance) {
    assert.deepEqual(
      db.query("SELECT channel, action, outcome, error_code FROM kernel_audit_log").all(),
      [{ channel: "mcp", action: "query", outcome: "error", error_code: "ABORTED" }],
    );
    process.send!("audited");
    closeDuck.call(this);
    process.send!("duckdb");
  });
  const closeApp = db.close.bind(db);
  spyOn(db, "close").mockImplementation(() => {
    closeApp();
    process.send!("sqlite");
  });
}
