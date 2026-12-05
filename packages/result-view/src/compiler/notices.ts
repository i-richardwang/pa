import type { QueryResult } from "@pa/semantic";
import type { QueryNote } from "../components/ViewModels.ts";
import { formatBucketLabels } from "./table_layout.ts";

export type ViewNoticeKind = "fallback" | "suppressed" | "truncated" | "observation" | "user_note";

export type ViewNotice = {
  kind: ViewNoticeKind;
  message: string;
  column?: string;
};

export function collectNotices(
  result: QueryResult,
  fallbackReason: string | undefined,
  truncated: string | boolean | undefined,
): ViewNotice[] {
  const notices: ViewNotice[] = [];
  const seen = new Set<string>();
  const push = (notice: ViewNotice) => {
    const key = `${notice.kind}|${notice.column ?? ""}|${notice.message}`;
    if (seen.has(key)) return;
    seen.add(key);
    notices.push(notice);
  };

  if (fallbackReason) {
    push({ kind: "fallback", message: fallbackReason });
  }

  if (result.metadata.suppressed_count > 0) {
    push({
      kind: "suppressed",
      message: `已按最小样本保护规则隐藏 ${result.metadata.suppressed_count} 个单元格。`,
    });
  }

  if (truncated) {
    push({
      kind: "truncated",
      message:
        typeof truncated === "string"
          ? truncated
          : `结果超出上限，已展示前 ${result.rows.length} 行。`,
    });
  } else if (
    result.metadata.selection_scope.limit !== undefined &&
    result.rows.length >= result.metadata.selection_scope.limit
  ) {
    push({
      kind: "truncated",
      message: `已按排序上限展示前 ${result.metadata.selection_scope.limit} 项。`,
    });
  }

  const bucketLabels = formatBucketLabels(result.metadata.buckets);
  result.metadata.buckets.forEach((bucket, index) => {
    const status = bucket.observation?.status;
    if (status === "no_release") {
      const carry = bucket.observation?.occurrence?.title;
      push({
        kind: "observation",
        message: carry
          ? `${bucketLabels[index]}：当期未新投放，沿用「${carry}」。`
          : `${bucketLabels[index]}：当期尚未投放。`,
      });
    } else if (status === "not_observed") {
      push({
        kind: "observation",
        message: `${bucketLabels[index]}：当期未观测。`,
      });
    }
  });

  for (const col of result.columns) {
    const status = col.observation?.status;
    if (status === "no_release") {
      const carry = col.observation?.occurrence?.title;
      push({
        kind: "observation",
        column: col.key,
        message: carry
          ? `${col.title}：当期未新投放，沿用「${carry}」。`
          : `${col.title}：当期尚未投放。`,
      });
    } else if (status === "not_observed") {
      push({
        kind: "observation",
        column: col.key,
        message: `${col.title}：当期未观测。`,
      });
    }
    if (typeof col.user_note === "string" && col.user_note.trim() !== "") {
      push({
        kind: "user_note",
        column: col.key,
        message: `${col.title}：${col.user_note.trim()}`,
      });
    }
  }

  return notices;
}

export function collectColumnNotes(result: QueryResult): QueryNote[] {
  const notes: QueryNote[] = [];
  for (const col of result.columns) {
    if (col.formula_summary) {
      notes.push({ member: col.key, title: col.title, text: col.formula_summary });
    }
    if (typeof col.minimum_support === "number" && col.minimum_support > 0) {
      notes.push({
        member: `${col.key}:minimum_support`,
        title: `${col.title}（最小样本保护）`,
        text: `少于 ${col.minimum_support} 人时不展示`,
      });
    }
    if (typeof col.user_note === "string" && col.user_note.trim() !== "") {
      notes.push({
        member: `${col.key}:user_note`,
        title: col.title,
        text: col.user_note.trim(),
      });
    }
  }
  return notes;
}
