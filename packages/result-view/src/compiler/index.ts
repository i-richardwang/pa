import {
  buildStructureTitle,
  resolvePresentationPlan,
  type Presentation,
  type PresentationType,
  type QueryResult,
  type TableLayoutStatus,
} from "@pa/semantic";
import type { NoticeViewModel, PresentationBlock, QueryNote } from "../components/ViewModels.ts";
import { compileCartesian } from "./cartesian.ts";
import { compileKpi } from "./kpi.ts";
import {
  buildNoticeModel,
  collectColumnNotes,
  collectNotices,
  normalizeColumnNotes,
  type ViewNotice,
} from "./notices.ts";
import { compilePie } from "./pie.ts";
import { renderTablePlan } from "./table_layout.ts";

export {
  resolveDrilldownTarget,
  toDrillCell,
  type DrillCell,
  type DrilldownTarget,
} from "./drilldown.ts";

type CompileViewOptions = {
  title?: string;
  truncated?: string | boolean;
};

export type CompiledView = {
  result: QueryResult;
  requestedType: PresentationType;
  block: PresentationBlock;
  structureTitle: string;
  title: string;
  subtitle?: string;
  isEmpty: boolean;
  fallbackReason?: string;
  error?: string;
  tableLayout: TableLayoutStatus;
  notices: ViewNotice[];
  noticeModel: NoticeViewModel;
  queryNotes: QueryNote[];
  userNotes: QueryNote[];
};

export function compileView(
  result: QueryResult,
  presentation: Presentation,
  options: CompileViewOptions = {},
): CompiledView {
  const plan = resolvePresentationPlan(result, presentation);
  const { table, layout } = renderTablePlan(result, plan.table, plan.tableShading);
  const structureTitle =
    result.structure_title ??
    buildStructureTitle({
      columns: result.columns,
      dimensions: result.columns
        .filter((col) => col.role === "dimension" && !col.label_for && !col.locked_single_value)
        .map((col) => col.key),
      hasTime: plan.table.hasTime,
    });
  const authorTitle = options.title?.trim() || undefined;
  const title = authorTitle ?? (structureTitle || "查询结果");
  const subtitle =
    authorTitle && structureTitle && structureTitle !== authorTitle ? structureTitle : undefined;
  const base = { table, ...(structureTitle && { structure_title: structureTitle }) };
  let block: PresentationBlock;
  switch (plan.type) {
    case "table":
      block = { ...base, type: "table" };
      break;
    case "kpi":
      block = { ...base, type: "kpi", totals: compileKpi(result, plan) };
      break;
    case "pie":
      block = { ...base, type: "pie", chart: compilePie(result, plan) };
      break;
    case "bar":
      block = { ...base, type: "bar", chart: compileCartesian(result, plan) };
      break;
    case "line":
      block = { ...base, type: "line", chart: compileCartesian(result, plan) };
      break;
  }
  const userNotes = normalizeColumnNotes(result);
  const noticeModel = buildNoticeModel(result, options.truncated);
  return {
    result,
    requestedType: plan.requestedType,
    block,
    structureTitle,
    title,
    subtitle,
    isEmpty: plan.isEmpty,
    fallbackReason: plan.fallbackReason,
    error: plan.validationError ?? (layout.state === "error" ? layout.message : undefined),
    tableLayout: layout,
    notices: collectNotices(result, userNotes, plan.fallbackReason, noticeModel.truncated),
    noticeModel,
    queryNotes: collectColumnNotes(result, userNotes),
    userNotes,
  };
}
