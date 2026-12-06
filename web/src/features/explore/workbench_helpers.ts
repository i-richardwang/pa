import type { CatalogDto, QueryRunResponseDto, ReportDto } from "@pa/semantic";
import { SHELL_PATHS } from "#/ui/index";
import { createEmptyDraft, draftFromQueryRun, draftFromReport, type WorkbenchDraft } from "./draft";

export type WorkbenchViewProps =
  | { mode: "explore"; metric?: string; fromRun?: string; fromBoard?: string; dim?: string }
  | { mode: "report"; reportId: string };

type WorkbenchDetailCrumb = {
  parentHref: string;
  parentLabel: string;
  current: string;
};

export function buildWorkbenchDetailCrumb(params: {
  hasReport: boolean;
  reportName?: string;
  draftName: string;
}): WorkbenchDetailCrumb {
  const current = params.draftName.trim() || params.reportName || "新建探索";
  if (!params.hasReport) {
    return {
      parentHref: SHELL_PATHS.explore,
      parentLabel: "探索",
      current,
    };
  }
  return {
    parentHref: SHELL_PATHS.reports,
    parentLabel: "报告",
    current,
  };
}

export function buildInitialWorkbenchState(params: {
  props: WorkbenchViewProps;
  catalog: CatalogDto;
  initialReport?: ReportDto;
  initialRun?: QueryRunResponseDto;
}): {
  initialDraft: WorkbenchDraft;
  sessionKey: string;
  autoRunOnMount: boolean;
} {
  const { props, catalog, initialReport, initialRun } = params;
  const fromRun = props.mode === "explore" ? props.fromRun : undefined;
  const initialDraft = initialReport
    ? draftFromReport(initialReport)
    : initialRun
      ? draftFromQueryRun(initialRun, catalog)
      : createEmptyDraft({
          metric: props.mode === "explore" ? props.metric : undefined,
          dim: props.mode === "explore" ? props.dim : undefined,
          catalog,
        });
  const sessionKey =
    props.mode === "report"
      ? `report:${props.reportId}`
      : `explore:${props.fromRun ?? ""}:${props.metric ?? ""}:${props.dim ?? ""}`;
  const autoRunOnMount =
    (props.mode === "report" && Boolean(initialReport && !initialReport.archived_at)) ||
    (props.mode === "explore" && !fromRun && Boolean(props.metric));
  return { initialDraft, sessionKey, autoRunOnMount };
}

export function triggerBrowserDownload(url: string): void {
  if (typeof document === "undefined") return;
  const link = document.createElement("a");
  link.href = url;
  link.download = "";
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}
