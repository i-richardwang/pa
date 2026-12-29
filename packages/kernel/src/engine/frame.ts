import { z } from "zod";
import { diagnostic, KernelError } from "../protocol/types.ts";
import { ViewSpecSchema, type ViewSpec } from "../protocol/view_spec.ts";

export const QueryFrameSchema = ViewSpecSchema.pick({
  metrics: true,
  group_by: true,
  filters: true,
  org_scope: true,
  clock: true,
  compare_to: true,
  sort: true,
  limit: true,
});
type QueryFrame = z.infer<typeof QueryFrameSchema>;
/** Omitted fields inherit from `base`; `null` clears any optional coordinate uniformly. */
export type QueryFramePatch = Partial<
  Omit<QueryFrame, "limit" | "org_scope" | "compare_to" | "filters" | "group_by" | "sort">
> & {
  compare_to?: QueryFrame["compare_to"] | null;
  limit?: number | null;
  org_scope?: QueryFrame["org_scope"] | null;
  filters?: QueryFrame["filters"] | null;
  group_by?: QueryFrame["group_by"] | null;
  sort?: QueryFrame["sort"] | null;
  /** Arguments for one metric, by its place among `metrics`; those it leaves out stay. */
  args?: { metric: number; values: Record<string, unknown> };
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

/** Output references are validated in composition, where the columns of the edited view are known. */
export function transformFrame(base: QueryFrame | undefined, patch: QueryFramePatch): QueryFrame {
  const { args } = patch;
  const metrics = (patch.metrics ?? base?.metrics)?.map((ref, i) =>
    i === args?.metric ? { ...ref, params: { ...ref.params, ...args.values } } : ref,
  );
  if (!metrics?.length) invalid("请指定 from 或 metrics");
  const compare_to = patch.compare_to === undefined ? base?.compare_to : patch.compare_to;
  const sort = patch.sort === null ? [] : (patch.sort ?? base?.sort);
  const filters = patch.filters === null ? [] : (patch.filters ?? base?.filters);
  const group_by = patch.group_by === null ? [] : (patch.group_by ?? base?.group_by);
  const clock = patch.clock ?? base?.clock;
  const org_scope = patch.org_scope === undefined ? base?.org_scope : patch.org_scope;
  const limit = patch.limit === undefined ? base?.limit : patch.limit;
  const result = QueryFrameSchema.safeParse({
    metrics,
    ...(group_by && { group_by }),
    ...(clock && { clock }),
    ...(compare_to && { compare_to }),
    ...(filters?.length && { filters }),
    ...(org_scope && { org_scope }),
    ...(sort?.length && { sort }),
    ...(limit != null && { limit }),
  });
  if (!result.success) invalid(`查询字段「${result.error.issues[0]?.path.join(".")}」不合法`);
  return result.data;
}
