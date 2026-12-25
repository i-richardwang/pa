import { cardCalls, type CrystalBoxPayload } from "./card.ts";
import { argumentLabels, argumentText } from "./reading.ts";
import { clockSummary } from "./period.ts";
import { own, type OutputColumn } from "./types.ts";
import { describeFilter } from "./view_filter.ts";

export function queryOrderSummary(
  { sort, limit }: Pick<CrystalBoxPayload["view_spec"], "sort" | "limit">,
  title: (column: string) => string,
) {
  const order = sort
    ?.map(({ column, direction }) => `${title(column)}${direction === "asc" ? "升序" : "降序"}`)
    .join("、");
  return [order, limit !== undefined && `前 ${limit} 项`].filter(Boolean).join(" · ") || undefined;
}

export function scopeLabel(card: CrystalBoxPayload) {
  return card.view_spec.org_scope
    ?.map(
      (clause) =>
        [
          ...(clause.organizations ?? []),
          ...(clause.department_ids ?? []).map(
            (id) => own(card.department_labels ?? {}, id) ?? "部门名称不可用",
          ),
        ].join("、") || "空范围",
    )
    .join(" ∩ ");
}

export function resultFilters(payload: CrystalBoxPayload, fallbackTitle?: (key: string) => string) {
  const { run_facts, view_spec, columns } = payload;
  const entries = run_facts.view_filters.length
    ? run_facts.view_filters
    : (view_spec.filters ?? []).map((filter) => ({
        filter,
        title:
          fallbackTitle?.(filter.column) ??
          columns.find((c) => c.key === filter.column)?.title ??
          filter.column,
      }));
  return entries.map(({ filter, title }) => ({
    filter,
    title,
    label: describeFilter(filter, title),
  }));
}

/** One entry per argument of a call, even if the call yields several measures. */
export function cardArguments(payload: CrystalBoxPayload, measure?: string) {
  const selected = measure === undefined ? undefined : own(payload.reading.uses, measure);
  const calls = measure === undefined ? cardCalls(payload) : selected ? [selected] : [];
  return calls.flatMap(({ site, title, bound_args, unit_id }) =>
    Object.entries(bound_args).flatMap(([name, { type, title: label, value, has_default }]) => {
      if (type === "dimensions" || value === undefined) return [];
      const def = { name, type, title: calls.length > 1 ? `${title} · ${label}` : label };
      return [{ measure: site.step, unit_id, value, has_default, def }];
    }),
  );
}

/** The authorized result's calculation scope. A ranking limits the returned rows, not the population. */
export function resultContext(payload: CrystalBoxPayload, { measure }: { measure?: string } = {}) {
  const scope = scopeLabel(payload);
  const org = scope ? `组织范围：${scope}` : undefined;
  const filters = resultFilters(payload).map(({ label }) => label);
  const args = cardArguments(payload, measure).map(
    ({ def, value }) => `${def.title}：${argumentText(value)}`,
  );
  return {
    clock: clockSummary(payload.clock, payload.meta.clock_points),
    org,
    filters,
    arguments: args,
    scope: [...(org ? [org] : []), ...filters, ...args],
    order: queryOrderSummary(
      payload.view_spec,
      (key) => payload.columns.find((c) => c.key === key)?.title ?? key,
    ),
  };
}

type Column = Pick<OutputColumn, "key" | "title" | "role">;

function localLabels(payload: CrystalBoxPayload, column: Column) {
  const use = own(payload.reading.uses, column.key);
  if (!use) return [];
  // Namesakes can already carry the distinguishing arguments in their column titles.
  const base = use.measure_title ?? use.title;
  const note = column.title.startsWith(`${base}（`) ? column.title.slice(base.length + 1, -1) : "";
  return argumentLabels(use.bound_args).filter((label) => !note.includes(label));
}

/** Standalone headers name the current measure only. A clock column or the file name can carry its period. */
export function contextualTitle(
  payload: CrystalBoxPayload,
  column: Column,
  { includeClock }: { includeClock?: boolean } = {},
) {
  if (column.role !== "measure") return column.title;
  const { clock, org, filters, order } = resultContext(payload, { measure: column.key });
  const labels = [
    org,
    ...filters,
    ...localLabels(payload, column),
    payload.view_spec.limit !== undefined && order,
  ].filter(Boolean);
  if ((includeClock || labels.length) && !payload.columns.some((c) => c.role === "clock"))
    labels.unshift(clock);
  return labels.length ? `${column.title}（${labels.join(" · ")}）` : column.title;
}

/** Only visible nulls count. A suppressed cell or an absent row tells us nothing about its value. */
export function emptyMeasureNotes(payload: CrystalBoxPayload) {
  if (!payload.rows.length) return [];
  return payload.columns.flatMap((column) => {
    if (column.role !== "measure") return [];
    const empty = payload.rows.every((row) => {
      const cell = own(row, column.key);
      return cell && !cell.suppressed && cell.value === null;
    });
    if (!empty) return [];
    const args = localLabels(payload, column);
    const note = args.length ? `（${args.join("、")}）` : "";
    return [`本次结果中，「${column.title}${note}」一列为空。`];
  });
}
