import { z } from "zod";
import { usageSummaryDto } from "@pa/semantic";
import { adminOnly, historyPage } from "./contracts.ts";
import type { SqliteDatabase } from "../storage/sqlite.ts";
import type { Principal } from "../engine/access_control.ts";
const titles: Record<string, string> = {
  search_catalog: "检索目录",
  list_dimension_values: "查看维度值",
  run_query: "执行查询",
  inspect_records: "查看构成记录",
  export_csv: "导出数据",
  manage_report: "管理报告",
  submit_gap_feedback: "提交反馈",
  show_record_card: "展示记录卡片",
  show_result_card: "展示结果卡片",
};
export function createUsageService(db: SqliteDatabase) {
  function prune() {
    db.prepare("DELETE FROM usage_log WHERE created_at < datetime('now','-90 days')").run();
  }
  return {
    log(p: Principal, capability: string, outcome: "ok" | "error", duration_ms: number) {
      prune();
      db.prepare(
        "INSERT INTO usage_log(user_id,capability,outcome,duration_ms) VALUES(?,?,?,?)",
      ).run(p.userId, capability, outcome, Math.round(duration_ms));
    },
    summary(p: Principal, input: unknown = {}) {
      adminOnly(p);
      prune();
      const { days, limit, offset, search, user_id, capability, outcome } = historyPage
        .extend({
          search: z.string().default(""),
          user_id: z.string().optional(),
          capability: z.string().optional(),
          outcome: z.enum(["ok", "error"]).optional(),
        })
        .parse(input);
      const filter =
        "FROM usage_log WHERE created_at>=datetime('now',?) AND (? IS NULL OR user_id=?) AND (? IS NULL OR capability=?) AND (? IS NULL OR outcome=?) AND (instr(lower(user_id || ' ' || capability || ' ' || outcome),lower(?))>0 OR capability IN (SELECT value FROM json_each(?)))";
      const args = [
        `-${Math.min(days, 90)} days`,
        user_id ?? null,
        user_id ?? null,
        capability ?? null,
        capability ?? null,
        outcome ?? null,
        outcome ?? null,
        search,
        JSON.stringify(Object.keys(titles).filter((k) => titles[k].includes(search))),
      ];
      const count =
        "count(*) AS count,count(*) FILTER(WHERE outcome='error') AS errors,coalesce(avg(duration_ms),0) AS avg_duration_ms";
      const withLabels = (rows: unknown[]) =>
        rows.map((raw) => {
          const r = raw as { capability: string };
          return { ...r, label: titles[r.capability] ?? r.capability };
        });
      return usageSummaryDto.parse({
        overview: db
          .prepare(`SELECT ${count},count(DISTINCT user_id) AS active_users ${filter}`)
          .get(...args),
        by_user: db
          .prepare(`SELECT user_id,${count} ${filter} GROUP BY user_id ORDER BY count DESC,user_id`)
          .all(...args),
        by_capability: withLabels(
          db
            .prepare(
              `SELECT capability,${count} ${filter} GROUP BY capability ORDER BY count DESC,capability`,
            )
            .all(...args),
        ),
        recent_logs: withLabels(
          db
            .prepare(`SELECT * ${filter} ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?`)
            .all(...args, limit, offset),
        ),
      });
    },
  };
}
