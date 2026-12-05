import { readConfig } from "../config.ts";
import { localAdmin, resolvePrincipalFromUser } from "../core/auth.ts";
import { createServices } from "../core/services.ts";
import { openRuntime } from "../index.ts";
const runtime = await openRuntime(readConfig());
try {
  const { db, engine, auth, config } = runtime;
  if (engine.catalog.manifest.id !== "pa_demo") throw new Error("Seed requires the demo package");
  let owner = localAdmin;
  if (auth) {
    const email = process.argv[2];
    if (!email) throw new Error("Usage: seed_demo <admin-email>");
    const account = await (await auth.$context).internalAdapter.findUserByEmail(
      email.toLowerCase(),
    );
    owner = resolvePrincipalFromUser(db, account?.user, engine.catalog);
  }
  if (owner.role !== "admin") throw new Error("Demo owner must be an admin");
  const s = createServices(db, engine, config.baseUrl, auth);
  const current = s.reports.list(owner, { scope: "mine" });
  const reports = (["active_headcount", "hire_count"] as const).map((id, i) => {
    const name = engine.catalog.metrics.get(id)!.title;
    return (
      current.find((r) => r.name === name) ??
      s.reports.create(owner, {
        name,
        query: {
          time: { kind: "latest_month" },
          columns: [{ kind: "metric", metric: id, key: id }],
        },
        presentation: { type: "kpi" },
        visibility: i ? "private" : "shared",
      })
    );
  });
  const boardName = "人员概览";
  let board =
    s.boards.list(owner, { scope: "mine" }).find((b) => b.name === boardName) ??
    s.boards.create(owner, { name: boardName, visibility: "shared" });
  if (!board.tiles.some((t) => t.type === "report" && t.report_id === reports[0].id))
    board = s.boards.addReport(owner, board.id, reports[0].id, board.revision);
  if (!board.is_official) s.boards.update(owner, board.id, { is_official: true }, board.revision);
  const existing = s.businessTerms.listAdmin(owner);
  for (const r of reports) {
    if (!existing.some((t) => t.name === r.name)) {
      const col = r.query_ir.columns[0];
      if (col.kind === "metric") {
        const m = engine.catalog.metrics.get(col.metric)!;
        s.businessTerms.create(owner, { name: r.name, definition: m.description, members: [m.id] });
      }
    }
  }
  console.log(board.id);
} finally {
  await runtime.close();
}
