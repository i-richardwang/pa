import { requireReference } from "@pa/semantic";
import { localAdmin, resolvePrincipalFromUser } from "../core/auth.ts";
import { openRuntime } from "../runtime.ts";
const runtime = await openRuntime();
try {
  const { db, engine, auth, services } = runtime;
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
  const current = services.reports.list(owner, { scope: "mine" });
  const reports = (["active_headcount", "hire_count"] as const).map((id, i) => {
    const name = requireReference(engine.catalog.metrics, id).title;
    return (
      current.find((r) => r.name === name) ??
      services.reports.create(owner, {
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
    services.boards.list(owner, { scope: "mine" }).find((b) => b.name === boardName) ??
    services.boards.create(owner, { name: boardName, visibility: "shared" });
  if (!board.tiles.some((t) => t.type === "report" && t.report_id === reports[0].id))
    board = services.boards.addReport(owner, board.id, reports[0].id, board.revision);
  if (!board.is_official)
    services.boards.update(owner, board.id, { is_official: true }, board.revision);
  const existing = services.businessTerms.listAdmin(owner);
  for (const r of reports) {
    if (!existing.some((t) => t.name === r.name)) {
      const col = r.query_ir.columns[0];
      if (col.kind === "metric") {
        const m = requireReference(engine.catalog.metrics, col.metric);
        services.businessTerms.create(owner, {
          name: r.name,
          definition: m.description,
          members: [m.id],
        });
      }
    }
  }
  console.log(board.id);
} finally {
  await runtime.close();
}
