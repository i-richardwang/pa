import { useChartInk } from "../chart_config.ts";
import {
  type AttributionColumnRole,
  attributionHeadline,
  attributionTitle,
  attributionInsight,
  type AttributionPayload,
  attributionTable,
  type AttributionTable,
  ATTRIBUTION_SCOPE_CHANGED,
  canExploreAttribution,
  DEFAULT_ATTRIBUTION_SLICES,
  dotted,
  type ExplainedDimension,
  isPercent,
  isSameSign,
  measureTitle,
  periodsInText,
  formatContribution,
  formatMeasureValue,
  type Scalar,
  ORTHOGONAL_DIMENSIONS_NOTE,
} from "@pa/kernel/protocol";
import { ChevronDown, Filter, LockKeyhole, X } from "lucide-react";
import {
  type ReactNode,
  type RefObject,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { AttributionRequest, CardHost } from "../card_host.ts";
import { CardMenu } from "./CardMenu.tsx";
import { chipButton, quietButton, tag } from "./control_kit.tsx";
import { DisclosureButton } from "./Disclosure.tsx";
import { DivergingBar } from "./DivergingBar.tsx";
import { MeasurePicker } from "./MeasurePicker.tsx";
import { LoadingMark, ProgressNote } from "./LoadingMark.tsx";
import { PanelError } from "./PanelError.tsx";
import { readerError } from "./reader_error.ts";
import { SIGN_TONE } from "./sign_tone.ts";

type Explore = {
  group?: () => void;
  filter?: (value: Scalar) => (() => void) | undefined;
};
const BAR = 10;
/** Beyond the figure and its bar; more than these need the wider of the two stacking widths. */
const MANY_COLUMNS = 3;

/**
 * A panel too narrow for its columns sets a row in two lines, the name over its bar and the figure
 * over its share, and keeps the other columns for a third line that is asked for. No column is ever
 * cut off: with the working open there are more of them, and the lines stack sooner. The rows share
 * the columns of the table, so that all bars start from one line.
 */
const NARROW = {
  table: "pa-stacked:grid pa-stacked:grid-cols-[minmax(0,1fr)_auto] pa-stacked:gap-x-4",
  body: "pa-stacked:contents",
  row: "pa-stacked:col-span-2 pa-stacked:grid pa-stacked:grid-cols-subgrid",
  name: "pa-stacked:col-start-1 pa-stacked:row-start-1 pa-stacked:w-auto pa-stacked:pr-0",
  bar: "pa-stacked:col-start-1 pa-stacked:row-start-2 pa-stacked:min-w-0 pa-stacked:self-center",
  figure: "pa-stacked:col-start-2 pa-stacked:row-start-1 pa-stacked:pl-0",
  share: "pa-stacked:col-start-2 pa-stacked:row-start-2 pa-stacked:pl-0",
  others: "pa-stacked:col-span-2 pa-stacked:row-start-3 hidden pa-stacked:block",
} as const;

function columnClass(role: AttributionColumnRole, open: boolean): string {
  if (role === "share") return NARROW.share;
  return role === "working" && !open ? "hidden" : "pa-stacked:hidden";
}

function ContributionRows({
  title,
  table,
  shown,
  open,
  filter,
  editing,
}: {
  editing?: boolean;
  filter?: Explore["filter"];
  title: string;
  table: AttributionTable;
  /** Rows listed; the scale of the bars is that of all of them, so listing more moves none. */
  shown: number;
  /** The columns behind the figure are asked for. */
  open: boolean;
}) {
  const ink = useChartInk();
  const { figure, signed, columns, rows } = table;
  const sizes = rows.map((r) => r.size);
  const extent = Math.max(...sizes.map(Math.abs)) || 1;
  const diverging = sizes.some((v) => v < 0);
  const number = "whitespace-nowrap pl-4 text-right";
  const others = columns.flatMap(({ role }, i) =>
    role === "share" || (role === "working" && !open) ? [] : [i],
  );
  return (
    <table
      data-columns={open && columns.length > MANY_COLUMNS ? "many" : undefined}
      className={`w-full table-auto tabular-nums ${NARROW.table}`}
    >
      <thead className={`text-secondary ${NARROW.body}`}>
        <tr className={NARROW.row}>
          <th className={`whitespace-nowrap pb-1 text-left font-normal ${NARROW.name}`}>
            <span className="block truncate">{title}</span>
          </th>
          <th className="pa-stacked:hidden" />
          <th className={`pb-1 font-normal pa-stacked:pb-0 ${number} ${NARROW.figure}`}>
            {figure}
          </th>
          {columns.map((column) => (
            <th
              key={column.title}
              data-column={column.role}
              className={`pb-1 font-normal ${number} ${columnClass(column.role, open)}`}
            >
              {column.title}
            </th>
          ))}
        </tr>
      </thead>
      <tbody className={NARROW.body}>
        {rows
          .slice(0, shown)
          .map(({ key, value, label, badge, size, figure: text, sign, cells }) => {
            const only = filter?.(value);
            return (
              <tr
                key={key}
                data-slice={label}
                className={`hover:bg-trans-2 pa-stacked:py-1.5 ${NARROW.row}`}
              >
                <td className={`w-1 py-2 pr-4 pa-stacked:py-0 ${NARROW.name}`}>
                  <span className="flex w-max items-center gap-1.5 pa-stacked:w-auto">
                    <span
                      className="max-w-[clamp(10rem,28cqw,20rem)] truncate pa-stacked:max-w-none"
                      title={label}
                    >
                      {label}
                    </span>
                    {badge && <span className={tag}>{badge}</span>}
                    {only && (
                      <button
                        type="button"
                        className="shrink-0 cursor-pointer rounded-sm p-1 text-tertiary aria-disabled:pointer-events-none aria-disabled:opacity-50 hover:bg-trans-5 hover:text-primary pa-focus"
                        title="只看这个群体"
                        aria-label={`只看这个群体，${label}`}
                        aria-disabled={editing || undefined}
                        onClick={editing ? undefined : only}
                      >
                        <Filter className="size-3.5" />
                      </button>
                    )}
                  </span>
                </td>
                <td aria-hidden="true" className={`w-full min-w-20 ${NARROW.bar}`}>
                  <DivergingBar
                    shape={ink.bar.rank}
                    value={sign ? size : 0}
                    extent={extent}
                    diverging={diverging}
                    color={
                      signed || diverging
                        ? `var(--chart-${size < 0 ? "negative" : "positive"})`
                        : ink.series(0)
                    }
                    thickness={BAR}
                  />
                </td>
                <td
                  className={`font-book ${number} ${NARROW.figure} ${signed ? SIGN_TONE[sign] : "text-primary"}`}
                >
                  {text}
                </td>
                {cells.map((cell, i) => (
                  <td
                    key={columns[i]!.title}
                    className={`text-secondary ${number} ${columnClass(columns[i]!.role, open)}`}
                  >
                    {cell}
                  </td>
                ))}
                {others.length > 0 && (
                  <td
                    data-line="others"
                    className={`pt-0.5 text-2xs text-secondary ${NARROW.others}`}
                  >
                    {others.map((i) => (
                      <span key={columns[i]!.title} className="mr-3 inline-block">
                        {columns[i]!.title} {cells[i]}
                      </span>
                    ))}
                  </td>
                )}
              </tr>
            );
          })}
      </tbody>
    </table>
  );
}

function ContributionSummary({
  payload,
  dimension: d,
}: {
  payload: AttributionPayload;
  dimension: ExplainedDimension;
}) {
  const { measure, comparison_kind } = payload;
  const time = comparison_kind === "time";
  const change = time ? "变化" : "差异";
  const part = (n: number) => formatContribution(n, measure).text;
  return (
    <div className="space-y-1 rounded-lg bg-surface-secondary px-3 py-2 leading-5">
      <p className="font-book text-primary">{attributionInsight(payload, d).summary}</p>
      {d.kind === "weighted_change" && (
        <div className="flex flex-wrap gap-x-5 text-secondary tabular-nums">
          <span>
            自身贡献合计{" "}
            <strong className="font-medium text-primary">{part(d.rate_effect_total)}</strong>
          </span>
          <span>
            构成贡献合计{" "}
            <strong className="font-medium text-primary">{part(d.mix_effect_total)}</strong>
          </span>
        </div>
      )}
      {d.kind !== "weighted_deviation" && !isSameSign(d) && (
        <p className="tabular-nums">
          {time ? "增加" : "正向"}合计 {part(d.positive_total)} · {time ? "减少" : "负向"}合计{" "}
          {part(d.negative_total)} · {d.kind === "additive_structure" ? "净额" : `净${change}`}{" "}
          {part(payload.delta ?? payload.current_total)}
        </p>
      )}
    </div>
  );
}

function Breakdown({
  payload,
  dimension: d,
  filter,
  editing,
}: {
  editing?: boolean;
  payload: AttributionPayload;
  dimension: ExplainedDimension;
  filter?: Explore["filter"];
}) {
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  const id = useId();
  const { measure } = payload;
  const table = attributionTable(payload, d);
  const shown = all ? d.slices.length : Math.min(DEFAULT_ATTRIBUTION_SLICES, d.slices.length);
  return (
    <div data-breakdown={d.kind} data-dimension={d.key} className="space-y-2.5">
      <div className="flex flex-wrap items-center gap-x-2 text-secondary leading-5">
        <span>{payload.calculation}</span>
        {"denominator_title" in d && <span>体量按{d.denominator_title}计算。</span>}
        {d.kind === "weighted_change" && (
          <DisclosureButton open={open} panelId={id} onToggle={() => setOpen(!open)}>
            怎么算的
          </DisclosureButton>
        )}
      </div>
      <div id={id} className="space-y-2.5">
        {open && d.kind === "weighted_change" && (
          <p className="text-secondary leading-5">
            自身贡献用本组数值之差乘以两侧平均体量占比。构成贡献
            用体量占比之差乘以本组两侧均值与整体中点的差距。 高于整体中点{" "}
            {formatMeasureValue(d.midpoint, measure)}{" "}
            的组占比扩大，或低于中点的组占比缩小，都会把整体拉高。仅一侧有体量时，贡献全部计入构成贡献。
          </p>
        )}
        <ContributionRows
          title={d.title}
          table={table}
          shown={shown}
          open={open}
          filter={filter}
          editing={editing}
        />
      </div>
      {d.slices.length > DEFAULT_ATTRIBUTION_SLICES && (
        <div className="flex flex-wrap items-center gap-2 text-secondary">
          <span>
            按幅度列出 {shown} 项，合计按全部 {d.slices.length} 项核对。
          </span>
          <button
            type="button"
            className={quietButton}
            aria-expanded={all}
            aria-controls={id}
            onClick={() => setAll(!all)}
          >
            {all ? `收起至前 ${DEFAULT_ATTRIBUTION_SLICES} 项` : `展开全部 ${d.slices.length} 项`}
          </button>
        </div>
      )}
    </div>
  );
}

type Display = { data: AttributionPayload; dimension?: string };
type Transition =
  | { status: "loading"; request: AttributionRequest }
  | { status: "failed"; request: AttributionRequest; message: string };

function pickDimension(
  data: AttributionPayload,
  request: AttributionRequest,
  prev?: Display,
): string | undefined {
  const has = (key?: string): key is string => !!key && data.dimensions.some((d) => d.key === key);
  const requested = request.dimensions?.[0];
  if (has(requested)) return requested;
  const current =
    prev && prev.data.measure.key === data.measure.key
      ? (prev.dimension ?? prev.data.dimensions[0]?.key)
      : undefined;
  if (has(current)) return current;
  return data.dimensions.find((d) => d.status === "explained")?.key ?? data.dimensions[0]?.key;
}

type PanelProps = {
  frameTitle?: string;
  initialDimension?: string;
  onAttributionChange?: CardHost["onAttributionChange"];
  heading?: (data: AttributionPayload, dimension?: string) => ReactNode;
  editing?: boolean;
  explore?: (dimension: string) => Explore;
} & (
  | { attribution: AttributionPayload; explain?: CardHost["explain"] }
  | {
      initialRequest: AttributionRequest;
      baseRunId: string;
      explain: NonNullable<CardHost["explain"]>;
    }
);

export function AttributionPanel(props: PanelProps) {
  const { explain, explore } = props;
  const attribution = "attribution" in props ? props.attribution : undefined;
  const baseRunId = "attribution" in props ? props.attribution.base_run_id : props.baseRunId;
  const [display, setDisplay] = useState<Display | undefined>(() =>
    "attribution" in props
      ? { data: props.attribution, dimension: props.initialDimension }
      : undefined,
  );
  const [transition, setTransition] = useState<Transition | undefined>(() =>
    "attribution" in props ? undefined : { status: "loading", request: props.initialRequest },
  );
  useLayoutEffect(() => {
    if (!attribution) return;
    setTransition(undefined);
    setDisplay((prev) => {
      if (prev?.data === attribution) return prev;
      const keep =
        prev &&
        prev.data.base_run_id === attribution.base_run_id &&
        prev.data.measure.key === attribution.measure.key &&
        prev.dimension &&
        attribution.dimensions.some((d) => d.key === prev.dimension)
          ? prev.dimension
          : undefined;
      return { data: attribution, dimension: keep };
    });
  }, [attribution]);
  const load = useEffectEvent(async (request: AttributionRequest, signal: AbortSignal) => {
    try {
      if (!explain) throw new Error("请重新打开卡片。");
      const data = await explain(request, signal);
      if (signal.aborted) return;
      if (data.base_run_id !== baseRunId)
        throw new Error("归因结果与当前运行不一致，请重新打开卡片。");
      setDisplay((prev) => ({ data, dimension: pickDimension(data, request, prev) }));
      setTransition(undefined);
    } catch (reason) {
      if (!signal.aborted)
        setTransition({
          status: "failed",
          request,
          message: readerError(reason, "无法完成归因拆解。"),
        });
    }
  });
  const request = transition?.status === "loading" ? transition.request : undefined;
  useLayoutEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    // StrictMode 会先挂载再立即清理，只让仍在展示的面板发出请求。
    queueMicrotask(() => {
      if (!controller.signal.aborted) void load(request, controller.signal);
    });
    return () => controller.abort();
  }, [request]);

  // Report only a committed view, including local dimension changes that need no request.
  const { onAttributionChange } = props;
  const run = display?.data.run_id;
  const measureKey = display?.data.measure.key;
  const dimension =
    display?.data.dimensions.find((d) => d.key === display.dimension) ??
    display?.data.dimensions[0];
  const dimensionKey = dimension?.key;
  useLayoutEffect(() => {
    if (run && measureKey)
      onAttributionChange?.({ run_id: run, measure: measureKey, dimension: dimensionKey });
  }, [run, measureKey, dimensionKey, onAttributionChange]);

  if (!display) {
    if (transition?.status === "failed")
      return (
        <PanelError
          message={transition.message}
          onRetry={() => setTransition({ status: "loading", request: transition.request })}
        />
      );
    return <ProgressNote>正在按维度拆解…</ProgressNote>;
  }

  const { data } = display;
  const loading = transition?.status === "loading";
  const scanning = loading && !transition.request.dimensions?.length;
  const { measure, measures, current_label, reference_label, available_dimensions } = data;
  const options = explain ? available_dimensions : data.dimensions;
  const { total, change } = attributionHeadline(data);
  const metricName = measureTitle(measure);
  const actions =
    dimension && canExploreAttribution(data, dimension) ? explore?.(dimension.key) : undefined;
  const weightedScan = data.dimensions.some(
    (d) => d.status === "explained" && d.kind === "weighted_change",
  );
  function choose(metric: string, dim?: string) {
    if (metric === measure.key && dim && data.dimensions.some((d) => d.key === dim)) {
      setTransition(undefined);
      setDisplay({ data, dimension: dim });
    } else if (explain) {
      setTransition({
        status: "loading",
        request: { measure: metric, ...(dim && { dimensions: [dim] }) },
      });
    }
  }
  const select = (dim: string) => choose(measure.key, dim);
  return (
    <div className="@container flex min-w-0 flex-col gap-2.5 text-xs">
      {props.heading?.(data, dimension?.key)}
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
        {explain && measures.length > 1 ? (
          <MeasurePicker
            options={measures}
            active={measure}
            onChange={(m) => {
              const target = measures.find((c) => c.key === m)!;
              const keep = available_dimensions
                .find((d) => d.key === dimension?.key)
                ?.also_for?.includes(m);
              choose(m, keep ? dimension?.key : target.default_dimension);
            }}
          />
        ) : props.frameTitle !== attributionTitle(metricName) ? (
          <span className="font-book">{metricName}</span>
        ) : null}
        {data.comparison_label && <span className={tag}>{data.comparison_label}</span>}
        <strong className="font-medium text-base text-primary tabular-nums">{total}</strong>
        {change && (
          <strong className={`font-medium text-base tabular-nums ${SIGN_TONE[change.sign]}`}>
            {change.text}
          </strong>
        )}
        <span className="text-secondary">
          {reference_label
            ? `${periodsInText(reference_label)} → ${periodsInText(current_label)}`
            : periodsInText(current_label)}
        </span>
        {change && isPercent(measure) && (
          <span className="text-secondary">差值按原值计算，保留两位小数</span>
        )}
      </div>
      {!!data.scope?.length && <p className="wrap-anywhere text-secondary">{dotted(data.scope)}</p>}
      {data.scope_note && <p className="text-secondary">{data.scope_note}</p>}
      {data.scope_changed && <p className="text-secondary">{ATTRIBUTION_SCOPE_CHANGED}</p>}
      <div className="relative flex flex-wrap items-center gap-2 pr-5">
        {options.length > 1 || (!dimension && options.length) ? (
          <CardMenu
            label={`切换拆解维度，当前为${dimension?.title ?? "未选择"}`}
            className={`${chipButton} bg-trans-5`}
            trigger={
              <>
                按{dimension?.title ?? "维度"}拆解
                <ChevronDown />
              </>
            }
            entries={options.map((d) => ({
              key: d.key,
              label: d.title,
              checked: d.key === dimension?.key,
              onSelect: () => select(d.key),
            }))}
          />
        ) : (
          <span>{dimension?.title}</span>
        )}
        {explain && options.length > 1 && !data.scanned && (
          <button
            type="button"
            disabled={scanning}
            className={quietButton}
            onClick={() => choose(measure.key)}
          >
            扫描各维度
          </button>
        )}
        {loading && (
          <span role="status" className="absolute right-0 top-2 flex text-secondary">
            <LoadingMark size="small" decorative />
            <span className="sr-only">{scanning ? "正在扫描各维度…" : "正在切换拆解…"}</span>
          </span>
        )}
        {actions?.group && (
          <button
            type="button"
            className={`ml-auto aria-disabled:pointer-events-none aria-disabled:opacity-50 ${quietButton}`}
            disabled={loading}
            aria-disabled={props.editing || undefined}
            onClick={loading || props.editing ? undefined : actions.group}
          >
            {dimension?.status === "unconserved" ? "在主卡按此维度查看" : "按此维度查看主卡"}
          </button>
        )}
      </div>
      {explain && transition?.status === "failed" && (
        <PanelError
          message={transition.message}
          onRetry={() => setTransition({ status: "loading", request: transition.request })}
        />
      )}
      <div
        aria-busy={loading}
        className={`space-y-2.5 transition-opacity ${loading ? "pa-refreshing" : ""}`}
      >
        {dimension?.status === "explained" ? (
          <ContributionSummary payload={data} dimension={dimension} />
        ) : (
          <p className="flex items-center gap-1.5 text-secondary">
            {dimension?.status === "protected" && <LockKeyhole className="size-3.5" />}
            {dimension?.reason ?? "没有可自动扫描的分类维度，请选择一个维度。"}
          </p>
        )}
        {data.scanned && !!data.dimensions.length && (
          <div className="space-y-1">
            {weightedScan && (
              <p className="text-secondary">
                自身贡献 / 构成贡献{isPercent(measure) ? "（个百分点）" : ""}
              </p>
            )}
            <fieldset aria-label="各维度线索" className="flex flex-wrap gap-1">
              {data.dimensions.map((d) => (
                <button
                  key={d.key}
                  type="button"
                  className={`${chipButton} aria-pressed:bg-trans-5 aria-pressed:text-primary`}
                  aria-pressed={d.key === dimension?.key}
                  onClick={() => select(d.key)}
                >
                  {d.title} · {attributionInsight(data, d).clue}
                </button>
              ))}
            </fieldset>
          </div>
        )}
        {dimension?.status === "explained" && (
          <Breakdown
            key={`${measure.key}/${dimension.key}`}
            payload={data}
            dimension={dimension}
            editing={props.editing}
            filter={loading ? undefined : actions?.filter}
          />
        )}
      </div>
      {!!data.redacted_dimensions && (
        <p className="text-secondary">当前权限下有 {data.redacted_dimensions} 个维度不可用。</p>
      )}
      {options.length > 1 && <p className="text-secondary">{ORTHOGONAL_DIMENSIONS_NOTE}</p>}
    </div>
  );
}

export function AttributionSection({
  id,
  embedded,
  returning,
  onClose,
  children,
}: {
  id: string;
  embedded: boolean;
  returning: RefObject<boolean>;
  onClose: () => void;
  children: ReactNode;
}) {
  const panel = useRef<HTMLElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  // Carry focus back only if it still belongs to the departing panel, including
  // when a successful edit replaces the visit without an explicit Back action.
  useLayoutEffect(() => {
    const node = panel.current;
    back.current?.focus({ preventScroll: true });
    return () => {
      returning.current = !!node?.contains(document.activeElement);
    };
  }, [returning]);
  useLayoutEffect(() => {
    const node = panel.current;
    if (embedded || !node?.scrollIntoView) return;
    const frame = requestAnimationFrame(() => {
      const top = node.getBoundingClientRect().top;
      if (top > window.innerHeight * 0.6 || top < 0) node.scrollIntoView({ block: "start" });
    });
    return () => cancelAnimationFrame(frame);
  }, [embedded]);
  return (
    <section
      ref={panel}
      id={id}
      aria-label="归因拆解"
      data-attribution="panel"
      className="min-w-0 shrink-0 scroll-mt-4 space-y-2 text-xs"
    >
      {embedded ? (
        <button ref={back} type="button" className={quietButton} onClick={onClose}>
          返回主卡
        </button>
      ) : (
        <div className="flex items-center justify-between">
          <h3 className="font-medium text-sm text-primary">归因拆解</h3>
          <button
            type="button"
            aria-label="关闭归因拆解"
            onClick={onClose}
            className="pa-focus grid size-8 cursor-pointer place-items-center rounded-full text-secondary hover:bg-trans-5 pointer-coarse:size-10"
          >
            <X className="size-4" />
          </button>
        </div>
      )}
      {children}
    </section>
  );
}
