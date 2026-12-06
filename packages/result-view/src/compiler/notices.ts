import type { QueryResult } from "@pa/semantic";
import type { NoticeViewModel, ObservationPeriod, QueryNote } from "../components/ViewModels.ts";
import { formatBucketLabels } from "./result_coordinates.ts";

type ViewNoticeKind = "fallback" | "suppressed" | "truncated" | "observation" | "user_note";

export type ViewNotice = {
  kind: ViewNoticeKind;
  message: string;
  column?: string;
};

export function collectNotices(
  result: QueryResult,
  userNotes: QueryNote[],
  fallbackReason: string | undefined,
  truncated: string | undefined,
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
      message: truncated,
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
  }
  for (const note of userNotes) {
    push({ kind: "user_note", column: note.member, message: `${note.title}：${note.text}` });
  }
  return notices;
}

export function normalizeColumnNotes(result: QueryResult): QueryNote[] {
  return result.columns.flatMap((column) => {
    const text = column.user_note?.trim();
    return text ? [{ member: column.key, title: column.title, text }] : [];
  });
}

export function collectColumnNotes(result: QueryResult, userNotes: QueryNote[]): QueryNote[] {
  const notes: QueryNote[] = [];
  const byMember = new Map(userNotes.map((note) => [note.member, note]));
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
    const note = byMember.get(col.key);
    if (note) notes.push({ ...note, member: `${col.key}:user_note` });
  }
  return notes;
}

export function buildNoticeModel(
  result: QueryResult,
  truncated: string | boolean | undefined,
): NoticeViewModel {
  const observations: ObservationPeriod[] = result.metadata.buckets.flatMap((bucket) =>
    bucket.observation
      ? [
          {
            requested: { from: bucket.from, to: bucket.to },
            status: bucket.observation.status,
            ...(bucket.observation.occurrence ? { occurrence: bucket.observation.occurrence } : {}),
          },
        ]
      : [],
  );
  return {
    rows: result.rows,
    ...(truncated
      ? {
          truncated:
            typeof truncated === "string"
              ? truncated
              : `结果超出上限，已展示前 ${result.rows.length} 行。`,
        }
      : {}),
    ...(observations.length ? { observations } : {}),
  };
}
