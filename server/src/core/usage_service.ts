import {
  usageSummaryDto,
  usageSummaryQuery,
  type AppErrorCode,
  type SemanticCatalog,
  type SemanticQuery,
} from "@pa/semantic";
import { getUserProfiles } from "./auth.ts";
import { adminOnly } from "./contracts.ts";
import type { SqliteDatabase } from "../storage/sqlite.ts";
import { authorizeCatalog } from "../engine/access_control.ts";
import type { Principal } from "../platform/principal.ts";

export const capabilityTitles = {
  search_catalog: "检索目录",
  list_dimension_values: "查看维度值",
  run_query: "执行查询",
  inspect_records: "查看构成记录",
  export_csv: "导出数据",
  find_reports: "查找报告",
  manage_report: "管理报告",
  submit_gap_feedback: "提交反馈",
  show_record_card: "展示记录卡片",
  show_result_card: "展示结果卡片",
} as const;

const ERROR_CODE_SUMMARIES: Record<AppErrorCode, string> = {
  VALIDATION_ERROR: "请求字段或查询条件无效",
  UNAUTHORIZED: "需要登录",
  FORBIDDEN: "当前权限不允许此操作",
  NOT_FOUND: "请求的资源不可用",
  CONFLICT: "资源版本已变更",
  private_reports_on_shared_board: "共享看板涉及私有报告",
  LIMIT_EXCEEDED: "结果超出大小限制",
  QUERY_TIMEOUT: "查询超时",
  TOO_MANY_REQUESTS: "请求次数超限",
  INTERNAL_ERROR: "服务暂时不可用",
};

type UsageMetadata = {
  subject?: {
    metrics?: readonly string[];
    dimensions?: readonly string[];
    domains?: readonly string[];
  };
  unmatched_count?: number;
  error_code?: AppErrorCode;
  row_count?: number;
  truncated?: boolean;
};

export function queryUsageSubject(query: SemanticQuery) {
  return {
    dimensions: query.dimensions,
    metrics: query.columns.flatMap((col) => (col.kind === "calc" ? [] : [col.metric])),
  };
}

export function createUsageService(
  db: SqliteDatabase,
  catalog: SemanticCatalog,
  authDb?: SqliteDatabase,
) {
  const publicCatalog = authorizeCatalog(catalog, {
    userId: "",
    email: "",
    name: "",
    role: "viewer",
    orgScope: { kind: "all" },
    sensitiveScopes: [],
  });
  const publicMetrics = new Map(
    [...publicCatalog.metrics].filter(([, metric]) => !metric.internal),
  );
  const publicDomains = new Set([...publicMetrics.values()].map((metric) => metric.domain));
  function subjectLabel(subject: UsageMetadata["subject"]) {
    if (!subject) return null;
    const titles = [
      ...(subject.domains ?? []).map((id) =>
        publicDomains.has(id) ? publicCatalog.domains.get(id)?.title : undefined,
      ),
      ...(subject.metrics ?? []).map((id) => publicMetrics.get(id)?.title),
      ...(subject.dimensions ?? []).map((id) => publicCatalog.dimensions.get(id)?.title),
    ];
    return [...new Set(titles.filter(Boolean))].slice(0, 3).join("、") || null;
  }
  function prune() {
    db.prepare("DELETE FROM usage_log WHERE created_at < datetime('now','-90 days')").run();
  }
  return {
    log(
      p: Principal,
      capability: keyof typeof capabilityTitles,
      outcome: "ok" | "error",
      duration_ms: number,
      meta: UsageMetadata = {},
    ) {
      prune();
      db.prepare(
        `INSERT INTO usage_log(user_id,capability,outcome,duration_ms,subject_label,unmatched_count,
          error_code,error_summary,row_count,truncated) VALUES(?,?,?,?,?,?,?,?,?,?)`,
      ).run(
        p.userId,
        capability,
        outcome,
        Math.round(duration_ms),
        subjectLabel(meta.subject),
        meta.unmatched_count ?? 0,
        meta.error_code ?? null,
        meta.error_code ? ERROR_CODE_SUMMARIES[meta.error_code] : null,
        meta.row_count ?? null,
        Number(meta.truncated ?? false),
      );
    },
    summary(p: Principal, input: unknown = {}) {
      adminOnly(p);
      prune();
      const { days, limit, offset, search, user_id, capability, outcome } =
        usageSummaryQuery.parse(input);
      const filter = `WITH filtered AS (
        SELECT * FROM usage_log WHERE created_at>=datetime('now',?)
          AND (? IS NULL OR user_id=?) AND (? IS NULL OR capability=?) AND (? IS NULL OR outcome=?)
          AND (instr(lower(concat_ws(' ',user_id,capability,outcome,subject_label,error_code,error_summary)),lower(?))>0
            OR capability IN (SELECT value FROM json_each(?)))
      )`;
      const args = [
        `-${Math.min(days, 90)} days`,
        user_id ?? null,
        user_id ?? null,
        capability ?? null,
        capability ?? null,
        outcome ?? null,
        outcome ?? null,
        search,
        JSON.stringify(
          Object.entries(capabilityTitles)
            .filter(([, title]) => title.includes(search))
            .map(([key]) => key),
        ),
      ];
      const count =
        "count(*) AS count,count(*) FILTER(WHERE outcome='error') AS errors,coalesce(avg(duration_ms),0) AS avg_duration_ms";
      function withLabels(rows: unknown[]) {
        return rows.map((raw) => {
          const r = raw as { capability: keyof typeof capabilityTitles };
          return {
            ...r,
            label: Object.hasOwn(capabilityTitles, r.capability)
              ? capabilityTitles[r.capability]
              : r.capability,
          };
        });
      }
      const overview = db
        .prepare(`${filter} SELECT ${count},count(DISTINCT user_id) AS active_users FROM filtered`)
        .get(...args) as { count: number };
      const recent = db
        .prepare(
          `${filter} SELECT * FROM filtered ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?`,
        )
        .all(...args, limit, offset) as {
        truncated: number;
        user_id: string;
      }[];
      const byUser = db
        .prepare(
          `${filter} SELECT user_id,${count} FROM filtered GROUP BY user_id ORDER BY count DESC,user_id`,
        )
        .all(...args) as { user_id: string }[];
      const users = getUserProfiles(
        authDb,
        [...byUser, ...recent].map((row) => row.user_id),
      );
      return usageSummaryDto.parse({
        overview,
        by_user: byUser,
        users: [...users.values()],
        by_capability: withLabels(
          db
            .prepare(
              `${filter} SELECT capability,${count} FROM filtered GROUP BY capability ORDER BY count DESC,capability`,
            )
            .all(...args),
        ),
        recent_logs: withLabels(
          recent.map(({ truncated, ...r }) => ({ ...r, truncated: !!truncated })),
        ),
        recent_logs_total: overview.count,
        catalog_diagnostics: db
          .prepare(`${filter}
            SELECT count(*) AS total_searches,
              count(*) FILTER(WHERE unmatched_count>0 AND row_count=0) AS zero_hit_searches,
              count(*) FILTER(WHERE unmatched_count>0 AND row_count>0) AS partial_unmatched_searches,
              coalesce(sum(unmatched_count),0) AS unmatched_term_total
            FROM filtered WHERE capability='search_catalog' AND outcome='ok'`)
          .get(...args),
        error_groups: withLabels(
          db
            .prepare(`${filter}
          SELECT capability,error_code,error_summary,count(*) AS count,max(created_at) AS last_seen
          FROM filtered WHERE outcome='error' AND error_code IS NOT NULL AND error_summary IS NOT NULL
          GROUP BY capability,error_code,error_summary ORDER BY count DESC,last_seen DESC,capability,error_code,error_summary`)
            .all(...args),
        ),
      });
    },
  };
}
