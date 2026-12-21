import type { ArtifactView, OfficialViewSummary, WorkspaceSource } from "@pa/kernel/protocol";
import { ReaderCaliber, formatMeasureDelta, LoadingMark } from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { CrystallizeDialog } from "#/features/studio/CrystallizeDialog";
import { errorText } from "#/lib/errors";
import {
  artifactDriftOptions,
  certifiedUnitsQueryOptions,
  inspectMetricQueryOptions,
  personalMetricsQueryOptions,
  sessionQueryOptions,
  useAssetMutation,
  useRunQueryMutation,
  visibleTermsQueryOptions,
  workspaceQueryOptions,
} from "#/queries";
import {
  Button,
  Checkbox,
  Sheet,
  SheetHeader,
  SheetPopup,
  SheetTitle,
  SheetPanel,
  Input,
  EmptyPanel,
  toastManager,
} from "#/ui/index";
import { formatParamDefault, type UnitsNavigation } from "./units_model";

const panel = "rounded-xl border border-trans-10 bg-surface-primary p-4 text-xs";
function failure(e: unknown) {
  toastManager.add({ type: "error", title: errorText(e) ?? "操作失败" });
}

export function TermList({ keyword, term }: { keyword: string; term?: string }) {
  const query = useQuery(visibleTermsQueryOptions);
  if (query.error) return <p role="alert">{errorText(query.error)}</p>;
  if (!query.data) return <LoadingMark />;
  const terms = query.data.filter((t) =>
    keyword
      ? [t.name, t.definition, t.context, ...t.aliases, ...t.members]
          .join(" ")
          .toLowerCase()
          .includes(keyword.toLowerCase())
      : !term || term === t.id,
  );
  return terms.length ? (
    <div className="grid gap-3 md:grid-cols-2">
      {terms.map((t) => (
        <article key={t.id} className={panel}>
          <h3 className="font-medium text-sm">
            {t.name}
            {t.aliases.length ? ` · ${t.aliases.join("、")}` : null}
          </h3>
          <p className="my-2 leading-6">{t.definition}</p>
          <p className="text-secondary">{t.context}</p>
          <p className="mt-2 break-all text-tertiary">{t.members.join(" · ")}</p>
        </article>
      ))}
    </div>
  ) : (
    <EmptyPanel text="没有匹配的业务术语" />
  );
}

export function PersonalTab({
  keyword,
  navigation,
}: {
  keyword: string;
  navigation: UnitsNavigation;
}) {
  const query = useQuery(personalMetricsQueryOptions);
  const [detail, setDetail] = useState<string>();
  const [certifying, setCertifying] = useState<{ id: string; version: string }>();
  const admin = useQuery(sessionQueryOptions).data?.principal?.role === "admin";
  const run = useRunQueryMutation();
  const change = useAssetMutation();
  if (query.error) return <p role="alert">{errorText(query.error)}</p>;
  if (!query.data) return <LoadingMark />;
  const needle = keyword.trim().toLowerCase();
  const rows = query.data.filter(
    (m) => !needle || `${m.title} ${m.id} ${m.description ?? ""}`.toLowerCase().includes(needle),
  );
  return (
    <div className="grid gap-3">
      {!rows.length && <EmptyPanel text="暂无匹配的个人指标" />}
      {rows.map((m) => (
        <div key={m.id} className={`${panel} flex flex-wrap items-center gap-2`}>
          <button
            type="button"
            className="flex-1 text-left hover:underline"
            onClick={() => setDetail(m.id)}
          >
            {m.title} · {m.status === "derived" ? "派生" : "草稿"}
            <small className="block text-secondary">
              {m.id}@{m.version}
            </small>
          </button>
          <Button size="xs" onClick={() => navigation.runUnit(m.id)}>
            运行
          </Button>
          {admin && (
            <Button
              size="xs"
              disabled={run.isPending}
              onClick={() =>
                run.mutate(
                  { metrics: [{ unit_id: m.id, version: m.version }] },
                  { onSuccess: () => setCertifying(m), onError: failure },
                )
              }
            >
              转正认证
            </Button>
          )}
          <Button
            size="xs"
            variant="tertiary"
            onClick={() =>
              change.mutate(
                { id: m.id, action: "archivePersonal" },
                {
                  onError: failure,
                  onSuccess: () =>
                    toastManager.add({ type: "success", title: "已归档，现有视图仍可回放" }),
                },
              )
            }
          >
            归档
          </Button>
        </div>
      ))}
      {detail && (
        <MetricDetails id={detail} close={() => setDetail(undefined)} navigation={navigation} />
      )}
      {certifying && run.data && (
        <CrystallizeDialog
          personal={certifying}
          open
          payload={run.data}
          onOpenChange={() => setCertifying(undefined)}
        />
      )}
    </div>
  );
}

type Node = { key: string; title: string; column: number; open: () => void };
function Lineage({
  nodes,
  edges,
  root,
}: {
  nodes: Node[];
  edges: [string, string][];
  root: string;
}) {
  const [active, setActive] = useState("");
  const columns = ["数据源", "基础指标", "复合与派生指标", "官方视图", "引用看板"];
  const counts = columns.map(() => 0);
  const positions = new Map(
    nodes.map((n) => {
      const i = counts[n.column] ?? 0;
      counts[n.column] = i + 1;
      return [n.key, { x: 4 + n.column * 148, y: 32 + i * 46 }];
    }),
  );
  const highlighted = new Set([active]);
  for (const dir of [0, 1] as const) {
    const visit = (key: string) => {
      for (const edge of edges) {
        const next = edge[1 - dir]!;
        if (edge[dir] === key && !highlighted.has(next)) {
          highlighted.add(next);
          visit(next);
        }
      }
    };
    visit(active);
  }
  return (
    <div className="overflow-x-auto rounded-xl bg-surface-secondary p-2">
      <svg width={746} height={40 + 46 * Math.max(...counts)} aria-label="指标血缘图">
        <title>指标血缘图</title>
        {columns.map((label, i) => (
          <text key={label} x={i * 148 + 8} y={18} fill="currentColor" fontSize={11}>
            {label}
          </text>
        ))}
        {edges.map(([from, to]) => {
          const a = positions.get(from),
            b = positions.get(to);
          if (!a || !b) return null;
          const x = a.x + 116,
            y = a.y + 16,
            end = b.y + 16;
          return (
            <path
              key={`${from}:${to}`}
              d={
                b.x === a.x
                  ? `M${x} ${y} q24 0 24 12 V${end - 12} q0 12 -24 12`
                  : b.x - a.x > 148
                    ? `M${x} ${y} H${x + 12} V25 H${b.x - 12} V${end} H${b.x}`
                    : `M${x} ${y} C${x + 18} ${y},${b.x - 18} ${end},${b.x} ${end}`
              }
              fill="none"
              stroke="currentColor"
              strokeWidth={1.5}
              opacity={active && highlighted.has(from) && highlighted.has(to) ? 1 : 0.2}
            />
          );
        })}
        {nodes.map((n) => {
          const pos = positions.get(n.key)!;
          return (
            <foreignObject key={n.key} x={pos.x} y={pos.y} width={116} height={32}>
              <button
                className={
                  "h-full w-full truncate rounded-lg border border-trans-10 bg-surface-primary px-1 text-2xs hover:border-interactive-base aria-current:border-interactive-base aria-current:font-medium " +
                  (active && !highlighted.has(n.key) ? "opacity-40" : "")
                }
                type="button"
                onFocus={() => setActive(n.key)}
                onBlur={() => setActive("")}
                onMouseEnter={() => setActive(n.key)}
                onMouseLeave={() => setActive("")}
                aria-current={n.key === root ? "true" : undefined}
                title={n.title}
                onClick={n.open}
              >
                {n.title}
              </button>
            </foreignObject>
          );
        })}
      </svg>
    </div>
  );
}

export function MetricDetails({
  id,
  view,
  navigation,
  close,
}: {
  id: string;
  view?: OfficialViewSummary;
  navigation: UnitsNavigation;
  close: () => void;
}) {
  const [selected, setSelected] = useState(id);
  const [tech, setTech] = useState(false);
  const [source, setSource] = useState<WorkspaceSource>();
  const ref = view?.metrics.find((r) => r.unit_id === selected);
  const query = useQuery(inspectMetricQueryOptions(selected, ref?.version));
  const units = useQuery(certifiedUnitsQueryOptions);
  const workspace = useQuery(workspaceQueryOptions);
  const d = query.data;
  function graph() {
    if (!d) return null;
    const nodes = new Map<string, Node>();
    const edges: [string, string][] = [];
    const add = (key: string, title: string, column: number, open: () => void) =>
      nodes.set(key, { key, title, column, open });
    const root = d.metric.id;
    const openMetric = (key: string) => () => {
      setSelected(key);
      setTech(false);
    };
    add(root, d.metric.title, d.upstream.length ? 2 : 1, openMetric(root));
    function source(s: string, target: string) {
      const src = workspace.data?.sources.find((x) => x.id === s);
      if (src) add(`s:${s}`, src.title, 0, () => setSource(src));
      if (src) edges.push([`s:${s}`, target]);
    }
    for (const s of d.sources) source(s, root);
    for (const m of d.upstream) {
      for (const id of m.sources) source(id, m.unit_id);
      add(m.unit_id, m.title, 1, openMetric(m.unit_id));
      edges.push([m.unit_id, root]);
    }
    for (const m of d.downstream) {
      add(m.id, m.title, 2, openMetric(m.id));
      edges.push([root, m.id]);
    }
    for (const v of d.official_views) {
      add(`v:${v.id}`, v.title, 3, () => navigation.runView(v.id));
      edges.push([root, `v:${v.id}`]);
    }
    for (const b of d.boards) {
      add(`b:${b.id}`, b.title, 4, () => {
        close();
        if (navigation.openBoard) navigation.openBoard(b.id);
        else window.location.assign(`/boards/${encodeURIComponent(b.id)}`);
      });
      edges.push([root, `b:${b.id}`]);
    }
    const unique = [...new Map(edges.map((edge) => [JSON.stringify(edge), edge])).values()];
    return <Lineage root={root} nodes={[...nodes.values()]} edges={unique} />;
  }
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <SheetPopup className="sm:max-w-4xl" side="right">
        <SheetHeader>
          <SheetTitle>{view?.title ?? d?.metric.title ?? "指标详情"}</SheetTitle>
        </SheetHeader>
        <SheetPanel className="flex flex-col gap-4 text-xs">
          {view && (
            <div className="flex flex-wrap gap-2">
              {view.metrics.map((m) => (
                <Button key={m.as ?? m.unit_id} size="xs" onClick={() => setSelected(m.unit_id)}>
                  {units.data?.find((u) => u.id === m.unit_id)?.title ?? m.unit_id}
                </Button>
              ))}
            </div>
          )}
          {query.error ? (
            <p role="alert">{errorText(query.error)}</p>
          ) : !d ? (
            <LoadingMark />
          ) : (
            <>
              {view && <h3 className="font-medium text-base">{d.metric.title}</h3>}
              <ReaderCaliber caliber={d.caliber} />
              <p>
                默认参数 ·{" "}
                {d.metric.params
                  .map(
                    (p) =>
                      `${p.title ?? p.name} ${formatParamDefault(p, workspace.data?.sources ?? [], ref?.params?.[p.name])}`,
                  )
                  .join("，") || "无"}
              </p>
              <p>
                回归断言 · {d.assertions.length} 条 {d.assertions.join("、")}
              </p>
              {d.changes.length > 0 && <p>派生变更 · {d.changes.join("；")}</p>}
              <h3 className="text-sm font-medium">口径依赖与关联视图</h3>
              {graph()}
              {source && <SourceDetails source={source} onDismiss={() => setSource(undefined)} />}
              <p>
                反向影响清单 ·{" "}
                {[...d.downstream, ...d.official_views, ...d.boards]
                  .map((i) => i.title)
                  .join("、") || "暂无直接引用"}
              </p>
              <button
                type="button"
                className="text-left"
                aria-expanded={tech}
                onClick={() => setTech(!tech)}
              >
                技术计算步骤（专家）
              </button>
              {tech &&
                d.metric.node_ids.map((n) => (
                  <p key={n.id}>
                    {n.id} · {n.label ?? n.op}
                  </p>
                ))}
              <Button onClick={() => navigation.runUnit(selected)}>在探索中运行</Button>
            </>
          )}
        </SheetPanel>
      </SheetPopup>
    </Sheet>
  );
}

const types: Record<string, string> = {
  number: "数值",
  string: "文本",
  boolean: "布尔",
  date: "日期",
  stock: "存量",
  flow: "流量",
  rate: "比率",
  ordinal: "有序等级",
  duration: "时长",
  timestamp: "时间戳",
  attribute: "属性",
  average: "平均值",
};
export function SourceDetails({
  source,
  onDismiss,
}: {
  source: WorkspaceSource;
  onDismiss?: () => void;
}) {
  const [open, setOpen] = useState(!!onDismiss);
  return (
    <>
      {!onDismiss && (
        <button
          type="button"
          className="text-left font-medium hover:underline"
          onClick={() => setOpen(true)}
        >
          {source.title}
        </button>
      )}
      <Sheet
        open={open}
        onOpenChange={(value) => {
          setOpen(value);
          if (!value) onDismiss?.();
        }}
      >
        <SheetPopup className="sm:max-w-3xl" side="right">
          <SheetHeader>
            <SheetTitle>{source.title} · 字段字典</SheetTitle>
          </SheetHeader>
          <SheetPanel className="grid gap-4 text-xs">
            <p>
              匿名阈值 {source.k_anonymity ?? "未设置"} · 安全切片{" "}
              {source.safe_slice_dimensions
                ?.map((k) => source.columns.find((c) => c.name === k)?.title ?? k)
                .join("、") || "未声明"}{" "}
              · 敏感域 {source.sensitivity_titles?.join("、") || "无"}
            </p>
            <table className="w-full text-left">
              <thead>
                <tr>
                  {["字段", "技术键", "类型", "量纲", "有序枚举", "组织层级"].map((l) => (
                    <th key={l}>{l}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {source.columns.map((c) => (
                  <tr key={c.name} className="border-b border-trans-10">
                    <td className="py-2">{c.title}</td>
                    <td>{c.name}</td>
                    <td>{types[c.scalar] ?? c.scalar}</td>
                    <td>{c.quantity ? (types[c.quantity] ?? c.quantity) : "—"}</td>
                    <td>{c.ordered_values?.join(" → ")}</td>
                    <td>{(source.org_hierarchy?.indexOf(c.name) ?? -1) + 1 || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {source.withheld_columns.map((k) => (
              <p key={k}>
                {k} · {source.withheld_reasons?.[k]}
              </p>
            ))}
          </SheetPanel>
        </SheetPopup>
      </Sheet>
    </>
  );
}

export function ArtifactEditor({
  artifact,
  drift,
  close,
}: {
  artifact: ArtifactView;
  drift: boolean;
  close: () => void;
}) {
  const [title, setTitle] = useState(artifact.title);
  const [shared, setShared] = useState(artifact.visibility === "shared");
  const change = useAssetMutation();
  const { id } = artifact;
  const compare = useQuery({ ...artifactDriftOptions(id), enabled: drift });
  const rows = [...(compare.data?.overall_delta ?? []), ...(compare.data?.deltas ?? [])];
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <SheetPopup side="right">
        <SheetHeader>
          <SheetTitle>{drift ? "版本对比" : "编辑视图"}</SheetTitle>
        </SheetHeader>
        <SheetPanel className="grid gap-3 text-xs">
          {drift ? (
            <>
              <p>{artifact.title} · 最新版本相对已存版本</p>
              {compare.error ? (
                <p role="alert">{errorText(compare.error)}</p>
              ) : compare.isPending ? (
                <LoadingMark />
              ) : rows.length ? (
                rows.map((d) => (
                  <p key={JSON.stringify([d.measure_key, d.key_values, d.clock_label])}>
                    {d.clock_label} {Object.values(d.key_values).join(" · ")} {d.measure_title} ·{" "}
                    {formatMeasureDelta(d).diff}
                  </p>
                ))
              ) : (
                <p>没有可对比的数值变化</p>
              )}
              <p>升级会更新引用此视图的经营看板。若已有定稿汇报引用，请在汇报中单独升级。</p>
            </>
          ) : (
            <>
              <Input
                aria-label="视图标题"
                value={title}
                maxLength={200}
                onChange={(e) => setTitle(e.target.value)}
              />
              <label
                className="flex cursor-pointer items-center gap-2 text-xs text-primary"
                htmlFor={`artifact-shared-${id}`}
              >
                <Checkbox
                  id={`artifact-shared-${id}`}
                  checked={shared}
                  onCheckedChange={(checked) => setShared(checked === true)}
                />
                团队共享
              </label>
            </>
          )}
          {artifact.owner === "self" && (
            <Button
              disabled={!title.trim() || (drift && !compare.data)}
              loading={change.isPending}
              onClick={() =>
                change.mutate(
                  drift
                    ? { id, action: "upgrade" }
                    : { id, patch: { title, visibility: shared ? "shared" : "private" } },
                  { onSuccess: close, onError: failure },
                )
              }
            >
              {drift ? "升级到最新版本" : "保存"}
            </Button>
          )}
        </SheetPanel>
      </SheetPopup>
    </Sheet>
  );
}
