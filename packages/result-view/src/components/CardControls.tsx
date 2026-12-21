import {
  agentHandoff,
  type CrystalBoxPayload,
  type KernelOrgDepartment,
  type ParamDef,
  type QueryComparisonKind,
  type ViewMetricRef,
} from "@pa/kernel/protocol";
import {
  ArrowDown,
  ArrowDownUp,
  ArrowLeft,
  ArrowUp,
  Building2,
  Calendar,
  Check,
  ChevronRight,
  GitCompareArrows,
  Info,
  Layers,
  ListPlus,
  Plus,
  Sparkles,
  X,
} from "lucide-react";
import { type FormEvent, type KeyboardEvent, useId, useMemo, useState } from "react";
import type { CardHost } from "../card_host.ts";
import {
  anchorMonth,
  clockValue,
  lastClockPoint,
  type ParsedInput,
  paramPlaceholder,
  parseClockText,
  parseParamText,
  TREND_MONTHS,
  trailingMonths,
  yearToDate,
} from "../compiler/crystal_live.ts";
import {
  activeGroupBy,
  columnTitle,
  LIMIT_MAX,
  orgDrillBack,
  orgScopeLabel,
  parseLimit,
  regroupable,
  sortable,
} from "../view_edit.ts";
import { ActionButton } from "./ActionButton.tsx";
import {
  CheckRow,
  ControlPopup,
  field,
  menuItem,
  PopupFooter,
  pill,
  pillButton,
  primaryButton,
  quietButton,
  Segmented,
} from "./control_kit.tsx";
import { FilterControl, FilterEditor } from "./FilterControl.tsx";

type ControlProps = { payload: CrystalBoxPayload; host: CardHost };
type Edit = NonNullable<CardHost["edit"]>;

export const DRILL_HINT = "实名明细需在 PA Web 控制台查看";

function ClockControl({ payload, host, edit }: ControlProps & { edit: Edit }) {
  const [open, setOpen] = useState(false);
  const anchor = anchorMonth(payload);
  const last = lastClockPoint(payload);
  const ranged = payload.clock.kind === "range" || payload.clock.kind === "series";
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [hint, setHint] = useState<string | null>(null);
  const hintId = useId();
  const pick = (clock: Parameters<Edit>[0]["clock"]) => {
    setOpen(false);
    edit({ clock });
  };
  function toggle(next: boolean) {
    if (next) {
      const clock = payload.clock;
      setFrom(clock.kind === "range" ? clock.from : (last ?? ""));
      setTo(clock.kind === "range" ? clock.to : "");
      setHint(null);
    }
    setOpen(next);
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    const parsed = parseClockText(to.trim() ? `${from.trim()}..${to.trim()}` : from);
    if (parsed.ok) pick(parsed.value);
    else setHint(parsed.hint);
  }
  return (
    <ControlPopup
      icon={<Calendar />}
      label="观察时点"
      value={clockValue(payload)}
      popupLabel="选择观察时点"
      open={open}
      onOpenChange={toggle}
      disabled={host.busy}
    >
      <div className="flex flex-col gap-0.5">
        <button type="button" className={menuItem} onClick={() => pick({ kind: "latest" })}>
          最新一期
          {payload.clock.kind === "latest" && <Check className="size-3.5 text-positive" />}
        </button>
        {anchor && (
          <>
            <div className="flex gap-1 px-2 py-1">
              {TREND_MONTHS.map((months) => (
                <button
                  key={months}
                  type="button"
                  className={pillButton}
                  onClick={() => pick(trailingMonths(anchor, months))}
                >
                  近 {months} 月
                </button>
              ))}
            </div>
            <button type="button" className={menuItem} onClick={() => pick(yearToDate(anchor))}>
              今年以来
              <span className="text-2xs text-tertiary tabular-nums">
                {anchor.slice(0, 4)}-01 至 {anchor}
              </span>
            </button>
          </>
        )}
        {ranged && last && (
          <button
            type="button"
            className={menuItem}
            onClick={() => pick({ kind: "point", at: last })}
          >
            切回单点
            <span className="text-2xs text-tertiary tabular-nums">{last}</span>
          </button>
        )}
        <form
          className="mt-1 grid gap-1.5 border-trans-10 border-t px-2 pt-2 text-2xs text-secondary"
          onSubmit={submit}
        >
          <label className="grid gap-1">
            指定月份或起始月
            <input
              className={field}
              inputMode="numeric"
              placeholder="2026-06"
              aria-invalid={hint !== null}
              aria-describedby={hint ? hintId : undefined}
              value={from}
              onChange={(e) => {
                setFrom(e.target.value);
                setHint(null);
              }}
            />
          </label>
          <label className="grid gap-1">
            结束月（留空看单月）
            <input
              className={field}
              inputMode="numeric"
              placeholder="2026-11"
              aria-invalid={hint !== null}
              value={to}
              onChange={(e) => {
                setTo(e.target.value);
                setHint(null);
              }}
            />
          </label>
          {hint && (
            <span id={hintId} role="alert" className="text-negative">
              {hint}
            </span>
          )}
          <button type="submit" className={`${primaryButton} justify-self-end`}>
            应用时点
          </button>
        </form>
      </div>
    </ControlPopup>
  );
}

const COMPARISON_LABEL: Record<QueryComparisonKind, string> = {
  yoy: "同比",
  mom: "环比",
  peer: "切片对照",
  baseline: "官方基线",
  latest: "版本对比",
  run: "历史运行",
};

function CompareControl({ payload, host, edit }: ControlProps & { edit: Edit }) {
  const [open, setOpen] = useState(false);
  const [slicing, setSlicing] = useState(false);
  const kind = payload.comparison?.kind;
  const pick = (compare_to: "yoy" | "mom" | null) => {
    setOpen(false);
    edit({ compare_to });
  };
  const option = (label: string, active: boolean, onClick: () => void) => (
    <button type="button" aria-pressed={active} className={menuItem} onClick={onClick}>
      {label}
      {active && <Check className="size-3.5 text-positive" />}
    </button>
  );
  return (
    <ControlPopup
      icon={<GitCompareArrows />}
      label="对比"
      value={kind ? COMPARISON_LABEL[kind] : "无"}
      popupLabel="选择对比方式"
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setSlicing(false);
      }}
      disabled={host.busy}
    >
      {slicing ? (
        <FilterEditor
          payload={payload}
          host={host}
          applyLabel="应用对照"
          onCancel={() => setSlicing(false)}
          onApply={(filter) => {
            setOpen(false);
            edit({ compare_to: { filters: [filter] } });
          }}
        />
      ) : (
        <div className="flex flex-col gap-0.5">
          {option("无对比", !kind, () => pick(null))}
          {option("同比", kind === "yoy", () => pick("yoy"))}
          {option("环比", kind === "mom", () => pick("mom"))}
          {(host.dimensions?.length ?? 0) > 0 && (
            <button
              type="button"
              aria-pressed={kind === "peer"}
              className={menuItem}
              onClick={() => setSlicing(true)}
            >
              切片对照…
              {kind === "peer" ? (
                <Check className="size-3.5 text-positive" />
              ) : (
                <ChevronRight className="size-3.5 text-tertiary" />
              )}
            </button>
          )}
          {kind && kind !== "yoy" && kind !== "mom" && (
            <p className="px-2 pt-1 text-2xs text-secondary">
              当前对照：{payload.comparison?.reference_label}
            </p>
          )}
        </div>
      )}
    </ControlPopup>
  );
}

const MAX_GROUP_DIMENSIONS = 3;

function GroupControl({ payload, host, edit }: ControlProps & { edit: Edit }) {
  const [open, setOpen] = useState(false);
  const current = useMemo(() => activeGroupBy(payload), [payload]);
  const [draft, setDraft] = useState<string[] | null>(null);
  const options = (host.dimensions ?? []).filter((d) => d.groupable);
  const title = (key: string) => columnTitle(key, host.dimensions, payload.columns);
  const commit = (group_by: string[]) => {
    setOpen(false);
    edit({ group_by });
  };
  const stacking = draft !== null;
  return (
    <ControlPopup
      icon={<Layers />}
      label="分组"
      value={current.length ? current.map(title).join(" × ") : "整体"}
      popupLabel="选择分组维度"
      open={open}
      onOpenChange={(next) => {
        setDraft(null);
        setOpen(next);
      }}
      disabled={host.busy}
    >
      <p className="px-2 pb-1.5 text-2xs text-tertiary">点名称立即切换，点右侧 + 可叠加交叉</p>
      <button type="button" className={menuItem} onClick={() => commit([])}>
        整体（不分组）
        {current.length === 0 && !stacking && <Check className="size-3.5 text-positive" />}
      </button>
      <div className="mt-1 max-h-56 space-y-0.5 overflow-y-auto border-trans-10 border-t pt-1">
        {options.map((option) => {
          const position = (draft ?? []).indexOf(option.key);
          const sole = !stacking && current.length === 1 && current[0] === option.key;
          return (
            <div key={option.key} className="flex items-center gap-1 pr-1">
              <button type="button" className={menuItem} onClick={() => commit([option.key])}>
                <span className="truncate">{option.title}</span>
                {sole && <Check className="size-3.5 shrink-0 text-positive" />}
              </button>
              <button
                type="button"
                aria-pressed={position >= 0}
                aria-label={`叠加维度 ${option.title}`}
                onClick={() =>
                  setDraft((prev) => {
                    const base = prev ?? current;
                    if (base.includes(option.key)) return base.filter((k) => k !== option.key);
                    return base.length >= MAX_GROUP_DIMENSIONS ? base : [...base, option.key];
                  })
                }
                className="grid size-5 shrink-0 cursor-pointer place-items-center rounded-sm border border-trans-15 text-2xs text-secondary hover:text-primary aria-pressed:border-interactive-base aria-pressed:bg-interactive-base aria-pressed:text-surface-primary pa-focus"
              >
                {position >= 0 ? position + 1 : <Plus className="size-3" />}
              </button>
            </div>
          );
        })}
      </div>
      {draft && (
        <PopupFooter note={draft.length ? `已选 ${draft.length} 个维度` : "整体"}>
          <button type="button" className={quietButton} onClick={() => setDraft(null)}>
            取消
          </button>
          <button type="button" className={primaryButton} onClick={() => commit(draft)}>
            应用
          </button>
        </PopupFooter>
      )}
    </ControlPopup>
  );
}

function SortControl({ payload, host, edit }: ControlProps & { edit: Edit }) {
  const view = payload.view_spec;
  const sort = view.sort?.[0];
  const [open, setOpen] = useState(false);
  const [column, setColumn] = useState("");
  const [direction, setDirection] = useState<"asc" | "desc">("desc");
  const [limit, setLimit] = useState("");
  const parsed = parseLimit(limit);
  const columns = payload.columns.filter((c) => c.role !== "clock");
  const apply = (next: { sort: NonNullable<typeof view.sort>; limit: number | null }) => {
    setOpen(false);
    edit(next);
  };
  const summary = [
    sort &&
      `${columnTitle(sort.column, host.dimensions, payload.columns)}${sort.direction === "asc" ? "升序" : "降序"}`,
    view.limit !== undefined && `前 ${view.limit} 项`,
  ].filter(Boolean);
  return (
    <ControlPopup
      icon={<ArrowDownUp />}
      label="排序"
      value={summary.join(" · ") || undefined}
      popupLabel="排序与前 N 项"
      open={open}
      onOpenChange={(next) => {
        if (next) {
          setColumn(sort?.column ?? "");
          setDirection(sort?.direction ?? "desc");
          setLimit(view.limit?.toString() ?? "");
        }
        setOpen(next);
      }}
      disabled={host.busy}
    >
      <form
        className="grid gap-2 text-xs"
        onSubmit={(event) => {
          event.preventDefault();
          if (parsed !== undefined)
            apply({ sort: column ? [{ column, direction }] : [], limit: parsed });
        }}
      >
        <fieldset
          aria-label="排序列"
          className="m-0 max-h-48 space-y-0.5 overflow-y-auto border-0 p-0"
        >
          {[{ key: "", title: "默认顺序" }, ...columns].map((c) => (
            <button
              key={c.key}
              type="button"
              aria-pressed={column === c.key}
              className={menuItem}
              onClick={() => setColumn(c.key)}
            >
              <span className="truncate">{c.title}</span>
              {column === c.key && <Check className="size-3.5 shrink-0 text-positive" />}
            </button>
          ))}
        </fieldset>
        {column && (
          <Segmented
            label="排序方向"
            value={direction}
            options={[
              { value: "desc", label: "降序" },
              { value: "asc", label: "升序" },
            ]}
            onChange={setDirection}
          />
        )}
        <label className="grid gap-1 text-2xs text-secondary">
          前 N 项（留空看全部）
          <input
            className={field}
            inputMode="numeric"
            placeholder={`1–${LIMIT_MAX}`}
            aria-invalid={parsed === undefined}
            value={limit}
            onChange={(e) => setLimit(e.target.value)}
          />
        </label>
        <PopupFooter>
          {(sort || view.limit !== undefined) && (
            <button
              type="button"
              className={quietButton}
              onClick={() => apply({ sort: [], limit: null })}
            >
              清除排序与限制
            </button>
          )}
          <button type="submit" className={primaryButton} disabled={parsed === undefined}>
            应用排序
          </button>
        </PopupFooter>
      </form>
    </ControlPopup>
  );
}

function MetricsControl({ payload, host, edit }: ControlProps & { edit: Edit }) {
  const [open, setOpen] = useState(false);
  const [refs, setRefs] = useState<ViewMetricRef[]>([]);
  const [needle, setNeedle] = useState("");
  const available = host.availableMetrics ?? [];
  const title = (id: string) => available.find((m) => m.id === id)?.title ?? id;
  const query = needle.trim().toLowerCase();
  const addable = available.filter(
    (m) =>
      !refs.some((r) => r.unit_id === m.id) &&
      (!query || `${m.title} ${m.id}`.toLowerCase().includes(query)),
  );
  const move = (index: number, delta: number) =>
    setRefs((prev) => {
      const next = [...prev];
      const [item] = next.splice(index, 1);
      next.splice(index + delta, 0, item!);
      return next;
    });
  const step =
    "grid size-5 cursor-pointer place-items-center rounded-sm text-secondary hover:bg-trans-5 hover:text-primary disabled:cursor-default disabled:opacity-30 pa-focus";
  return (
    <ControlPopup
      icon={<ListPlus />}
      label="指标"
      value={String(payload.view_spec.metrics.length)}
      popupLabel="增减指标"
      open={open}
      onOpenChange={(next) => {
        if (next) {
          setRefs(payload.view_spec.metrics);
          setNeedle("");
        }
        setOpen(next);
      }}
      disabled={host.busy}
      wide
    >
      <ul className="m-0 list-none space-y-0.5 p-0">
        {refs.map((ref, i) => (
          <li key={ref.as ?? ref.unit_id} className="flex items-center gap-1 px-2 py-1 text-xs">
            <span className="min-w-0 flex-1 truncate text-primary">{title(ref.unit_id)}</span>
            <button
              type="button"
              aria-label={`上移 ${title(ref.unit_id)}`}
              disabled={i === 0}
              className={step}
              onClick={() => move(i, -1)}
            >
              <ArrowUp className="size-3" />
            </button>
            <button
              type="button"
              aria-label={`下移 ${title(ref.unit_id)}`}
              disabled={i === refs.length - 1}
              className={step}
              onClick={() => move(i, 1)}
            >
              <ArrowDown className="size-3" />
            </button>
            <button
              type="button"
              aria-label={`移除 ${title(ref.unit_id)}`}
              disabled={refs.length === 1}
              className={step}
              onClick={() => setRefs(refs.filter((_, j) => j !== i))}
            >
              <X className="size-3" />
            </button>
          </li>
        ))}
      </ul>
      <input
        type="search"
        aria-label="搜索可添加指标"
        placeholder="搜索可添加指标…"
        value={needle}
        onChange={(e) => setNeedle(e.target.value)}
        className={`${field} mt-2`}
      />
      <div className="mt-1 max-h-48 space-y-0.5 overflow-y-auto">
        {addable.map((metric) => (
          <button
            key={metric.id}
            type="button"
            className={`${menuItem} justify-start`}
            onClick={() => setRefs([...refs, { unit_id: metric.id }])}
          >
            <Plus className="size-3 shrink-0 text-secondary" />
            <span className="truncate">{metric.title}</span>
          </button>
        ))}
        {addable.length === 0 && (
          <p className="py-3 text-center text-2xs text-secondary">没有可添加的指标</p>
        )}
      </div>
      <PopupFooter note={`共 ${refs.length} 项指标`}>
        <button type="button" className={quietButton} onClick={() => setOpen(false)}>
          取消
        </button>
        <button
          type="button"
          className={primaryButton}
          onClick={() => {
            setOpen(false);
            edit({ metrics: refs });
          }}
        >
          更新指标
        </button>
      </PopupFooter>
    </ControlPopup>
  );
}

const ORG_PAGE = 200;

function OrgControl({ host, edit }: { host: CardHost; edit: Edit }) {
  const directory = host.orgDirectory ?? { organizations: [], departments: [] };
  const [open, setOpen] = useState(false);
  const [orgs, setOrgs] = useState<string[]>([]);
  const [depts, setDepts] = useState<string[]>([]);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [needle, setNeedle] = useState("");
  const children = useMemo(
    () => Map.groupBy(directory.departments, (d) => d.parent_id),
    [directory.departments],
  );
  const query = needle.trim().toLowerCase();
  const rows: { dept: KernelOrgDepartment; depth: number }[] = [];
  if (query) {
    for (const dept of directory.departments)
      if (`${dept.department_name} ${dept.department_id}`.toLowerCase().includes(query))
        rows.push({ dept, depth: 0 });
  } else {
    const walk = (parent: string | null, depth: number) => {
      for (const dept of children.get(parent) ?? []) {
        rows.push({ dept, depth });
        if (expanded.has(dept.department_id)) walk(dept.department_id, depth + 1);
      }
    };
    walk(null, 0);
  }
  const toggle = (list: string[], id: string) =>
    list.includes(id) ? list.filter((v) => v !== id) : [...list, id];
  const apply = (organizations: string[], department_ids: string[]) => {
    setOpen(false);
    edit({
      org_override:
        organizations.length + department_ids.length > 0
          ? { kind: "scoped", organizations, department_ids }
          : { kind: "all" },
    });
  };
  return (
    <ControlPopup
      icon={<Building2 />}
      label={orgScopeLabel(host.orgScope)}
      popupLabel="选择组织范围"
      open={open}
      onOpenChange={(next) => {
        if (next) {
          setOrgs(host.orgScope?.organizations ?? []);
          setDepts(host.orgScope?.department_ids ?? []);
          setNeedle("");
        }
        setOpen(next);
      }}
      disabled={host.busy}
      wide
    >
      <input
        type="search"
        aria-label="搜索组织或部门"
        placeholder="搜索组织或部门…"
        value={needle}
        onChange={(e) => setNeedle(e.target.value)}
        className={field}
      />
      <div className="mt-1 max-h-72 space-y-0.5 overflow-y-auto">
        {directory.organizations
          .filter((org) => !query || org.toLowerCase().includes(query))
          .map((org) => (
            <CheckRow
              key={`org:${org}`}
              checked={orgs.includes(org)}
              onToggle={() => setOrgs(toggle(orgs, org))}
            >
              {org}
            </CheckRow>
          ))}
        {rows.slice(0, ORG_PAGE).map(({ dept, depth }) => {
          const branch = !query && children.has(dept.department_id);
          const openBranch = expanded.has(dept.department_id);
          return (
            <div
              key={dept.department_id}
              className="flex items-center"
              style={{ paddingInlineStart: depth * 14 }}
            >
              <button
                type="button"
                aria-label={`${openBranch ? "收起" : "展开"} ${dept.department_name}`}
                aria-expanded={branch ? openBranch : undefined}
                disabled={!branch}
                onClick={() =>
                  setExpanded((prev) => {
                    const next = new Set(prev);
                    if (!next.delete(dept.department_id)) next.add(dept.department_id);
                    return next;
                  })
                }
                className="grid size-5 shrink-0 cursor-pointer place-items-center rounded-sm text-tertiary hover:text-primary disabled:invisible pa-focus"
              >
                <ChevronRight
                  className={`size-3 transition-transform ${openBranch ? "rotate-90" : ""}`}
                />
              </button>
              <CheckRow
                checked={depts.includes(dept.department_id)}
                onToggle={() => setDepts(toggle(depts, dept.department_id))}
              >
                {dept.department_name}
              </CheckRow>
            </div>
          );
        })}
        {rows.length > ORG_PAGE && (
          <p className="px-2 py-1 text-2xs text-secondary">
            仅显示前 {ORG_PAGE} 个部门，请搜索以缩小范围
          </p>
        )}
      </div>
      <PopupFooter
        note={orgs.length + depts.length ? `已选 ${orgs.length + depts.length} 项` : "全部可见组织"}
      >
        {host.orgScope && (
          <button type="button" className={quietButton} onClick={() => apply([], [])}>
            清除组织范围
          </button>
        )}
        <button type="button" className={primaryButton} onClick={() => apply(orgs, depts)}>
          应用范围
        </button>
      </PopupFooter>
    </ControlPopup>
  );
}

function displayParam(value: unknown): string {
  if (Array.isArray(value)) return value.length ? value.join("、") : "整体";
  if (value === undefined || value === null) return "未设置";
  return String(value);
}

/** A scalar parameter edited in place: the pill turns into its own one-line form. */
function ParamCapsule({
  def,
  value,
  disabled,
  onSubmit,
}: {
  def: ParamDef;
  value: unknown;
  disabled?: boolean;
  onSubmit?: (value: unknown) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [hint, setHint] = useState<string | null>(null);
  const hintId = useId();
  const shown = displayParam(value);
  if (!editing || !onSubmit || disabled)
    return (
      <button
        type="button"
        disabled={!onSubmit || disabled}
        onClick={() => {
          setDraft(Array.isArray(value) ? value.join(", ") : value == null ? "" : String(value));
          setHint(null);
          setEditing(true);
        }}
        className={pillButton}
      >
        <span>{def.title}</span> <span className="text-primary tabular-nums">{shown}</span>
      </button>
    );
  return (
    <form
      className={`${pill} h-auto min-h-6 flex-wrap`}
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        const parsed: ParsedInput<unknown> = parseParamText(def, draft);
        if (!parsed.ok) {
          setHint(parsed.hint);
          return;
        }
        setEditing(false);
        onSubmit(parsed.value);
      }}
    >
      <span>{def.title}</span>
      <input
        aria-label={def.title}
        aria-invalid={hint !== null}
        aria-describedby={hint ? hintId : undefined}
        value={draft}
        placeholder={paramPlaceholder(def)}
        onChange={(event) => {
          setDraft(event.target.value);
          setHint(null);
        }}
        onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
          if (event.key !== "Escape") return;
          event.stopPropagation();
          setEditing(false);
        }}
        className="w-28 bg-transparent text-primary outline-none placeholder:text-tertiary"
      />
      <button type="submit" className="cursor-pointer font-book text-interactive-base pa-focus">
        应用
      </button>
      <button
        type="button"
        onClick={() => setEditing(false)}
        className="cursor-pointer text-secondary pa-focus"
      >
        取消
      </button>
      {hint && (
        <span id={hintId} role="alert" className="basis-full text-negative">
          {hint}
        </span>
      )}
    </form>
  );
}

export function showsControls(payload: CrystalBoxPayload, host: CardHost): boolean {
  return Boolean(
    host.edit ||
      host.handoff ||
      payload.param_defs.length > 0 ||
      payload.view_spec.filters?.length ||
      (payload.can_drilldown && !host.drilldown),
  );
}

/** The card's query controls: every one edits the view through `host.edit`. */
export function CardControls({ payload, host }: ControlProps) {
  const { edit } = host;
  const back = orgDrillBack(payload, host);
  const params = payload.param_defs.filter((def) => def.type !== "dimensions");
  const directory = host.orgDirectory;
  return (
    <section
      aria-label="查询控件"
      data-capsules="live"
      className="flex flex-wrap items-center gap-1.5"
    >
      {edit && directory && directory.organizations.length + directory.departments.length > 0 && (
        <OrgControl host={host} edit={edit} />
      )}
      {edit ? (
        <ClockControl payload={payload} host={host} edit={edit} />
      ) : (
        <span className={pill}>
          <Calendar />
          <span className="tabular-nums">{clockValue(payload)}</span>
        </span>
      )}
      {edit && <CompareControl payload={payload} host={host} edit={edit} />}
      {edit && regroupable(payload) && host.dimensions?.some((d) => d.groupable) && (
        <GroupControl payload={payload} host={host} edit={edit} />
      )}
      <FilterControl payload={payload} host={host} />
      {edit && sortable(payload) && <SortControl payload={payload} host={host} edit={edit} />}
      {edit && (host.availableMetrics?.length ?? 0) > 0 && (
        <MetricsControl payload={payload} host={host} edit={edit} />
      )}
      {params.map((def) => (
        <ParamCapsule
          key={def.name}
          def={def}
          value={payload.params[def.name] ?? def.default}
          disabled={host.busy}
          onSubmit={edit ? (value) => edit({ params: { [def.name]: value } }) : undefined}
        />
      ))}
      {back && edit && (
        <span className="inline-flex items-center gap-1">
          <span className={`${pill} bg-surface-secondary text-primary`}>
            {back.value} · 按{back.level}
          </span>
          <button
            type="button"
            disabled={host.busy}
            className={pillButton}
            onClick={() => edit(back.patch)}
          >
            <ArrowLeft />
            返回{back.parent}
          </button>
        </span>
      )}
      {payload.can_drilldown && !host.drilldown && (
        // biome-ignore lint/a11y/noNoninteractiveTabindex: 键盘用户也须读到明细的去处，这不是可操作控件
        <span role="note" tabIndex={0} data-drill-hint="true" className={`${pill} pa-focus`}>
          <Info />
          {DRILL_HINT}
        </span>
      )}
      {host.handoff && (
        <span className="ml-auto">
          <ActionButton onClick={() => host.handoff?.(agentHandoff(payload))} disabled={host.busy}>
            <Sparkles />让 AI 助手调整
          </ActionButton>
        </span>
      )}
    </section>
  );
}
