#!/usr/bin/env bash
set -euo pipefail

data_dir="${PA_DEMO_DATA_DIR:-${PA_SEMANTIC_DATA_DIR:-}}"
: "${data_dir:?Set PA_DEMO_DATA_DIR to disposable Demo data}"
name="pa-smoke-$(bun -p 'crypto.randomUUID()')"
image="$name:local"
cleanup() {
  docker rm -f "$name" >/dev/null 2>&1 || true
  docker image rm "$image" >/dev/null 2>&1 || true
}
trap cleanup EXIT
docker build -t "$image" -f server/Dockerfile .
export PA_AUTH_SECRET="$(bun -p 'crypto.getRandomValues(new Uint8Array(32)).toHex()')"
docker run -d --name "$name" --env PA_AUTH_SECRET \
  --env PA_SERVER_DATA_DIR=/state \
  --env PA_SEMANTIC_DATA_DIR=/semantic --tmpfs /state \
  --mount "type=bind,src=$PWD/demo,dst=/app/demo,readonly" \
  --mount "type=bind,src=$data_dir,dst=/semantic,readonly" "$image"
docker exec "$name" bun run validate-package demo --data-dir /semantic
docker exec "$name" bun run seed:demo --packs-only
export PA_USER_PASSWORD="$(bun -p 'crypto.getRandomValues(new Uint8Array(24)).toHex()')"
docker exec --env PA_USER_PASSWORD "$name" bun run user:create smoke@example.test Smoke admin --all-packs
docker exec "$name" bun run seed:demo smoke@example.test

# Exercise native bindings in a separate process so a crash during teardown fails the smoke test.
docker exec -i -w /app/server "$name" bun - <<'EOF'
import assert from "node:assert/strict";
import { DuckDBInstance } from "@duckdb/node-api";

const db = await DuckDBInstance.create(":memory:", { threads: "2" });
const connections = await Promise.all(Array.from({ length: 8 }, () => db.connect()));
const scan = async (conn) => {
  const result = await conn.runAndReadAll(
    "SELECT count(DISTINCT employee_id) FROM read_parquet('/semantic/current/employee_month_snapshot_fact.parquet')"
  );
  return result.getRows()[0][0];
};
const counts = await Promise.all(connections.map(scan));
assert.ok(counts[0] > 0 && counts.every(n => n === counts[0]));
const conn = connections[0];
const pending = await conn.start("SELECT sum(hash(i)) FROM range(1000000000) t(i)");
const timer = setTimeout(() => conn.interrupt(), 50);
await assert.rejects(pending.readAll(), /interrupt/i);
clearTimeout(timer);
pending.closeSync();
assert.equal(await scan(conn), counts[0]);
for (const connection of connections) connection.closeSync();
db.closeSync();
console.log("DuckDB: concurrent Parquet scans, interruption and connection reuse passed");
EOF

docker exec "$name" bun -e '
  const deadline=Date.now()+30000;
  for (;;) {
    const r=await fetch("http://127.0.0.1:8788/readyz").catch(()=>null);
    if (r?.ok && (await r.json()).ok) break;
    if (Date.now()>deadline) throw new Error("Readiness deadline exceeded");
    await Bun.sleep(150);
  }
  const login = await fetch("http://127.0.0.1:8788/login");
  const html = await login.text();
  const styles = [...html.matchAll(/<link\b[^>]*>/gi)]
    .map(([tag]) => tag)
    .filter(tag => /\brel="stylesheet"/i.test(tag))
    .map(tag => tag.match(/\bhref="([^"]+)"/i)?.[1]);
  if (!login.ok || !styles.length) throw new Error("Login page is missing its stylesheets");
  for (const href of styles) {
    if (!href) throw new Error("Stylesheet link has no href");
    const style = await fetch(new URL(href, login.url), { redirect: "manual" });
    if (style.status !== 200 || !style.headers.get("content-type")?.startsWith("text/css")) {
      throw new Error(`Stylesheet ${href} returned ${style.status} ${style.headers.get("content-type")}`);
    }
  }'
docker stop --timeout 20 "$name"
test "$(docker inspect --format '{{.State.ExitCode}}' "$name")" = 0
