import { describeFilter } from "../protocol/view_filter.ts";
import { z } from "zod";
import { unwrapJsonInput } from "./json_input.ts";
import type { AnalysisUnit } from "./ir.ts";
import { diagnostic, KernelError, own } from "../protocol/types.ts";
import { ViewSpecSchema, type ViewMetricRef, type ViewSpec } from "../protocol/view_spec.ts";

export const QueryFrameSchema = ViewSpecSchema.pick({
  metrics: true,
  group_by: true,
  filters: true,
  org_scope: true,
  clock: true,
  sort: true,
  limit: true,
});
type QueryFrame = z.infer<typeof QueryFrameSchema>;
/** `limit` and `org_scope` replace the base's as a whole; `null` clears them. */
type QueryFramePatch = Partial<Omit<QueryFrame, "limit" | "org_scope">> & {
  limit?: number | null;
  org_scope?: QueryFrame["org_scope"] | null;
  param_edits?: Record<string, unknown>;
};
type ViewMeta = Pick<ViewSpec, "id" | "title" | "domain" | "description" | "presentation"> &
  Partial<Pick<ViewSpec, "space">> & { [K in keyof QueryFrame]?: never };

const coordinates = z.object(QueryFrameSchema.shape);
export function frameOfView(view: ViewSpec): QueryFrame {
  return coordinates.parse(view);
}

export function frameToViewSpec(frame: QueryFrame, meta: ViewMeta): ViewSpec {
  const { id, title, space = "personal", domain, description, presentation } = meta;
  return {
    ...QueryFrameSchema.parse(frame),
    id,
    title,
    space,
    ...(domain !== undefined && { domain }),
    ...(description !== undefined && { description }),
    ...(presentation !== undefined && { presentation }),
  };
}

function invalid(message: string): never {
  throw new KernelError([diagnostic("PARAM_INVALID", "", message, "请核对指标、参数与分组维度")]);
}

/**
 * Applies `patch` to `base`. A base without `group_by` groups by its metric's own default
 * dimensions, which a frame cannot name: `implicit` supplies them. Regrouping drops every sort
 * column it removes, and without `implicit` every sort column not proven to survive.
 */
export function transformFrame(
  base: QueryFrame | undefined,
  patch: QueryFramePatch,
  implicit?: readonly string[],
): QueryFrame {
  const metrics = (patch.metrics ?? base?.metrics)?.map((ref) => ({ ...ref }));
  if (!metrics?.length) invalid("请指定 from、metrics 或 recipe");
  const { group_by, ...edits } = patch.param_edits ?? {};
  const group =
    patch.group_by ?? (group_by === undefined ? undefined : unwrapJsonInput(group_by, "group_by"));
  const parsed = QueryFrameSchema.shape.group_by.safeParse(group);
  if (!parsed.success) invalid("分组维度不合法");
  const nextGroup = parsed.data ?? base?.group_by;
  for (const [key, value] of Object.entries(edits)) {
    const qualified = /^m_([0-9]+)_(.+)$/.exec(key);
    const ref = qualified
      ? metrics[Number(qualified[1])]
      : metrics.length === 1
        ? metrics[0]
        : undefined;
    if (!ref) invalid(`无法确定参数所属指标：${key}`);
    ref.params = { ...ref.params, [qualified?.[2] ?? key]: value };
  }
  const baseGroup = base?.group_by ?? implicit;
  const sort =
    patch.sort ??
    base?.sort?.filter(({ column }) => {
      if (patch.metrics) return nextGroup?.includes(column);
      if (parsed.data === undefined || nextGroup?.includes(column)) return true;
      return baseGroup !== undefined && !baseGroup.includes(column);
    });
  const filters = patch.filters ?? base?.filters;
  const result = QueryFrameSchema.safeParse({
    metrics,
    group_by: nextGroup,
    clock: patch.clock ?? base?.clock,
    filters: filters?.length ? filters : undefined,
    org_scope: patch.org_scope === undefined ? base?.org_scope : (patch.org_scope ?? undefined),
    sort: sort?.length ? sort : undefined,
    limit: patch.limit === undefined ? base?.limit : (patch.limit ?? undefined),
  });
  if (!result.success) invalid(`查询字段「${result.error.issues[0]?.path.join(".")}」不合法`);
  return result.data;
}

type ObservedFrame = QueryFrame & { org_label: string; clock_points: readonly string[] };
type Axis = "org_scope" | "filters" | "clock" | "group_by" | "metrics";
interface FrameResolvers {
  columnTitle: (key: string) => string;
  metric: (ref: ViewMetricRef) => Pick<AnalysisUnit, "title" | "params"> | undefined;
}

export function clockRangeLabel(points: readonly string[]): string {
  if (!points.length) return "";
  return points.length === 1 ? points[0]! : `${points[0]}..${points.at(-1)}`;
}

function scalarParams(ref: ViewMetricRef, metric: FrameResolvers["metric"]) {
  return new Map(
    metric(ref)
      ?.params.filter((p) => p.type !== "dimensions")
      .map((p) => [p.name, { title: p.title, value: own(ref.params ?? {}, p.name) ?? p.default }]),
  );
}

export function diffFrames(left: ObservedFrame, right: ObservedFrame, resolvers: FrameResolvers) {
  const changes = new Map<Axis, [string, string]>();
  const { columnTitle, metric } = resolvers;
  const differs = (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b);
  function compare(
    axis: Axis,
    values: (f: ObservedFrame) => unknown,
    label: (f: ObservedFrame) => string,
  ) {
    const a = values(left),
      b = values(right);
    if (!differs(a, b)) return;
    const x = label(left),
      y = label(right);
    changes.set(axis, x !== y ? [x, y] : [JSON.stringify(a), JSON.stringify(b)]);
  }
  compare(
    "org_scope",
    (f) => f.org_scope ?? [],
    (f) => f.org_label,
  );
  compare(
    "filters",
    (f) => f.filters ?? [],
    (f) =>
      f.filters
        ?.map((filter) => {
          return describeFilter(filter, columnTitle(filter.column));
        })
        .join("、") || "无筛选",
  );
  compare(
    "clock",
    (f) => f.clock_points,
    (f) => clockRangeLabel(f.clock_points) || "无时点",
  );
  compare(
    "group_by",
    (f) => f.group_by,
    (f) => f.group_by?.map(columnTitle).join("、") || (f.group_by ? "整体" : "默认分组"),
  );

  const ids = (f: ObservedFrame) => f.metrics.map((m) => m.unit_id);
  const title = (ref: ViewMetricRef) => metric(ref)?.title ?? ref.unit_id;
  if (differs(ids(left), ids(right))) {
    compare("metrics", ids, (f) => f.metrics.map(title).join("、"));
  } else {
    const current: string[] = [],
      reference: string[] = [];
    for (const [i, a] of left.metrics.entries()) {
      const b = right.metrics[i]!;
      if (a.version !== b.version) {
        current.push(`${title(a)} v${a.version ?? "最新"}`);
        reference.push(`${title(b)} v${b.version ?? "最新"}`);
      }
      const x = scalarParams(a, metric),
        y = scalarParams(b, metric);
      for (const name of new Set([...x.keys(), ...y.keys()])) {
        const u = x.get(name),
          v = y.get(name);
        if (!differs(u?.value, v?.value)) continue;
        const key = u?.title ?? v?.title;
        const prefix = left.metrics.length > 1 ? `${title(a)} · ` : "";
        current.push(`${prefix}${key}=${u?.value ?? "未设置"}`);
        reference.push(`${prefix}${key}=${v?.value ?? "未设置"}`);
      }
    }
    if (current.length) changes.set("metrics", [current.join("、"), reference.join("、")]);
  }
  if (!changes.size) return;
  const labels = [...changes.values()];
  return {
    current_label: labels.map(([a]) => a).join(" · "),
    reference_label: labels.map(([, b]) => b).join(" · "),
    changed_axes: [...changes.keys()],
  };
}
