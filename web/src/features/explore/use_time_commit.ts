import type { CatalogDto, SemanticQuery, TimeSpec } from "@pa/semantic";
import { useCallback } from "react";
import { toastManager } from "#/ui/index";
import { timeOptionReason } from "./draft";

export type TimeCommit = {
  reasonFor: (candidate: TimeSpec) => string | undefined;
  commit: (candidate: TimeSpec) => boolean;
};

// 时间控件统一经此校验：不可用的期间给出原因，而不是提交后报错。
export function useTimeCommit({
  catalog,
  query,
  onChange,
  single = false,
  columnMetricId,
}: {
  catalog: CatalogDto;
  query: SemanticQuery;
  onChange: (time: TimeSpec) => void;
  single?: boolean;
  columnMetricId?: string;
}): TimeCommit {
  const reasonFor = useCallback(
    (candidate: TimeSpec) =>
      timeOptionReason(catalog, query, candidate, { singleColumn: single, columnMetricId }),
    [catalog, columnMetricId, query, single],
  );
  const commit = useCallback(
    (candidate: TimeSpec) => {
      const issue = reasonFor(candidate);
      if (issue) {
        toastManager.add({ type: "info", title: `未应用时间变更：${issue}` });
        return false;
      }
      onChange(candidate);
      return true;
    },
    [onChange, reasonFor],
  );
  return { reasonFor, commit };
}
