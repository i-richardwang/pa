import {
  buildStructureTitle,
  stripVisualPreferences,
  validatePresentationIntent,
  type Presentation,
  type PresentationIntent,
  type PresentationType,
  type QueryResult,
} from "@pa/semantic";
import type { PresentationBlock, QueryNote } from "../components/ViewModels.ts";
import { compileBar } from "./bar.ts";
import {
  auxiliaryShareKeys,
  channelPool,
  isConstantEchoDimension,
  safeVisualPreferences,
} from "./channels.ts";
import { compileKpi } from "./kpi.ts";
import { compileLine } from "./line.ts";
import { collectColumnNotes, collectNotices, type ViewNotice } from "./notices.ts";
import { compilePie } from "./pie.ts";
import { buildLabelColumnMap, compileTableLayout, type TableLayoutStatus } from "./table_layout.ts";

export { channelPool, isAdditiveMeasure } from "./channels.ts";
export {
  drillCell,
  resolveDrilldownTarget,
  toDrillCell,
  type DrillAction,
  type DrillCell,
  type DrilldownTarget,
} from "./drilldown.ts";
export type { ViewNotice, ViewNoticeKind } from "./notices.ts";

export type CompileViewOptions = {
  /** 作者自定义标题；存在时覆盖结构标题。 */
  title?: string;
  /** 截断说明（如服务端行上限截断文案）。 */
  truncated?: string | boolean;
};

export type CompiledView = {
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
  queryNotes: QueryNote[];
};

const FALLBACK_TITLE = "查询结果";

export function compileView(
  result: QueryResult,
  presentation: Presentation,
  options: CompileViewOptions = {},
): CompiledView {
  const columnByKey = new Map(result.columns.map((col) => [col.key, col]));
  const labelMap = buildLabelColumnMap(result);
  const allMeasures = result.columns.filter((col) => col.role === "measure");
  const visibleDimensions = result.columns.filter(
    (col) => col.role === "dimension" && !col.label_for && !col.locked_single_value,
  );

  const structureTitle =
    result.structure_title ??
    buildStructureTitle({
      columns: result.columns,
      dimensions: visibleDimensions.map((dim) => dim.key),
      hasTime: result.metadata.buckets.length > 1,
    });
  const authorTitle = options.title?.trim() || undefined;
  const title = authorTitle ?? (structureTitle || FALLBACK_TITLE);
  const subtitle =
    authorTitle && structureTitle && structureTitle !== authorTitle ? structureTitle : undefined;
  const queryNotes = collectColumnNotes(result);
  const isEmpty = result.rows.length === 0;
  const structureField = structureTitle ? { structure_title: structureTitle } : {};

  const buildView = (params: {
    requestedType: PresentationType;
    block: PresentationBlock;
    isEmpty: boolean;
    tableLayout: TableLayoutStatus;
    fallbackReason?: string;
    error?: string;
  }): CompiledView => ({
    requestedType: params.requestedType,
    block: params.block,
    structureTitle,
    title,
    ...(subtitle ? { subtitle } : {}),
    isEmpty: params.isEmpty,
    ...(params.fallbackReason ? { fallbackReason: params.fallbackReason } : {}),
    ...(params.error ? { error: params.error } : {}),
    tableLayout: params.tableLayout,
    notices: collectNotices(result, params.fallbackReason, options.truncated),
    queryNotes,
  });

  const intent = stripVisualPreferences(presentation);

  if (intent.type === "table") {
    const validatedPrefs = safeVisualPreferences(intent, presentation.preferences);
    const tableCompilation = compileTableLayout(
      result,
      intent.columns,
      validatedPrefs.table_shading,
    );
    const fallbackReason =
      tableCompilation.layout.state === "fallback" ? tableCompilation.layout.message : undefined;
    const error =
      tableCompilation.layout.state === "error" ? tableCompilation.layout.message : undefined;
    return buildView({
      requestedType: "table",
      block: { type: "table", table: tableCompilation.table, ...structureField },
      isEmpty,
      fallbackReason,
      error,
      tableLayout: tableCompilation.layout,
    });
  }

  // 非表格视图始终准备一份默认表格用于数据回退或空状态占位。
  const backingTable = compileTableLayout(result);
  const tableError =
    backingTable.layout.state === "error" ? backingTable.layout.message : undefined;

  if (isEmpty) {
    return buildView({
      requestedType: intent.type,
      block: { type: "table", table: backingTable.table, ...structureField },
      isEmpty: true,
      error: tableError,
      tableLayout: backingTable.layout,
    });
  }

  const explicitMeasures = new Set([...(intent.y ?? []), ...(intent.y2 ?? [])]);
  const auxShares = auxiliaryShareKeys(allMeasures, explicitMeasures);
  const pool = channelPool(result, { excludeMeasures: auxShares });

  // 忽略已被单值锁定或全表恒定的拆分维度，防止单值筛选导致折线/柱状图失效。
  const cleanedIntent: PresentationIntent =
    intent.groupBy && !pool.dimensions.includes(intent.groupBy)
      ? (() => {
          const col = columnByKey.get(intent.groupBy);
          if (col && col.role === "dimension" && isConstantEchoDimension(result, col)) {
            const { groupBy: _, ...rest } = intent;
            return rest;
          }
          return intent;
        })()
      : intent;

  let normalizedIntent = cleanedIntent;
  let intentValidationError: string | undefined;
  try {
    normalizedIntent = validatePresentationIntent(cleanedIntent, pool, {
      includeTotals: result.summary_rows.length > 0,
      hasTime: pool.hasTime,
    });
  } catch (err) {
    intentValidationError =
      err instanceof Error ? err.message : "当前维度、指标或单位与所选图型不匹配";
  }

  const validatedPrefs = safeVisualPreferences(normalizedIntent, presentation.preferences);

  const makeFallback = (reason: string): CompiledView =>
    buildView({
      requestedType: intent.type,
      block: { type: "table", table: backingTable.table, ...structureField },
      isEmpty: false,
      fallbackReason: reason,
      error: tableError,
      tableLayout: backingTable.layout,
    });

  if (intent.type === "kpi") {
    const compiled = compileKpi(result, pool, cleanedIntent, columnByKey);
    if ("fallback" in compiled) return makeFallback(compiled.fallback);
    return buildView({
      requestedType: "kpi",
      block: {
        type: "kpi",
        table: backingTable.table,
        totals: compiled.totals,
        ...structureField,
      },
      isEmpty: false,
      tableLayout: backingTable.layout,
    });
  }

  if (intent.type === "pie") {
    const compiled = compilePie(result, pool, cleanedIntent, columnByKey, labelMap, allMeasures);
    if ("fallback" in compiled) return makeFallback(compiled.fallback);
    return buildView({
      requestedType: "pie",
      block: {
        type: "pie",
        table: backingTable.table,
        chart: compiled.chart,
        ...structureField,
      },
      isEmpty: false,
      tableLayout: backingTable.layout,
    });
  }

  if (intent.type === "line") {
    const compiled = compileLine(
      result,
      pool,
      normalizedIntent,
      validatedPrefs,
      columnByKey,
      labelMap,
    );
    if ("fallback" in compiled) return makeFallback(compiled.fallback);
    return buildView({
      requestedType: "line",
      block: {
        type: "line",
        table: backingTable.table,
        chart: compiled.chart,
        ...structureField,
      },
      isEmpty: false,
      tableLayout: backingTable.layout,
    });
  }

  const compiled = compileBar(
    result,
    pool,
    normalizedIntent,
    validatedPrefs,
    columnByKey,
    labelMap,
    allMeasures,
  );
  if ("fallback" in compiled) {
    return makeFallback(
      compiled.fallback ?? intentValidationError ?? "当前结果不适合柱状图，已切换为表格。",
    );
  }
  return buildView({
    requestedType: "bar",
    block: {
      type: "bar",
      table: backingTable.table,
      chart: compiled.chart,
      ...structureField,
    },
    isEmpty: false,
    tableLayout: backingTable.layout,
  });
}
