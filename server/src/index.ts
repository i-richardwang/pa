import { join } from "node:path";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { migrateDatabase } from "./storage/migrator.ts";
import { openSqlite } from "./storage/sqlite.ts";

const database = await openSqlite(join(process.env.PA_SERVER_DATA_DIR ?? "data/v2_app", "app.db"));
try {
  await migrateDatabase(database);
} finally {
  database.close();
}
const app = new Hono().get("/health", (context) => context.json({ status: "ok" }));
serve({ fetch: app.fetch, port: Number(process.env.PORT ?? 8788) });
