import type {
  ArtifactView,
  OfficialViewSummary,
  WorkspaceSource,
} from "@pa/server/console-protocol";
import { ReaderCaliber } from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import { ChevronDownIcon, PlayIcon } from "lucide-react";
import { type ReactElement, useMemo, useState } from "react";
import { driftTargets } from "#/features/boards/board_model";
import { DriftInspector } from "#/features/boards/DriftInspector";
import { errorText } from "#/lib/errors";
import {
  artifactDriftOptions,
  certifiedUnitsQueryOptions,
  inspectMetricQueryOptions,
  useAssetMutation,
  workspaceQueryOptions,
} from "#/queries";
import {
  Badge,
  Button,
  Field,
  FieldLabel,
  Hint,
  Input,
  InspectorRow,
  Sheet,
  SheetDescription,
  SheetHeader,
  SheetPanel,
  SheetPopup,
  SheetSection,
  SheetTitle,
  SwitchField,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  toastManager,
} from "#/ui/index";
import { LineageGraph } from "./LineageGraph";
import { type LineageTarget, metricLineage } from "./lineage_model";
import { QueryState } from "./QueryState";
import { formatParamDefault, type UnitsNavigation } from "./units_model";

function failure(reason: unknown): void {
  toastManager.add({ type: "error", title: errorText(reason) ?? "操作失败" });
}

/**
 * One metric in full: its caliber, defaults and regression coverage, and the lineage from the
 * sources it reads to the views and boards built on it. Opened from an official view, it steps
 * through that view's metrics.
 */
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
}): ReactElement {
  const [selected, setSelected] = useState(id);
  const [stepsOpen, setStepsOpen] = useState(false);
  const [source, setSource] = useState<WorkspaceSource>();
  const ref = view?.metrics.find((r) => r.unit_id === selected);
  const query = useQuery(inspectMetricQueryOptions(selected, ref?.version));
  const units = useQuery(certifiedUnitsQueryOptions);
  const workspace = useQuery(workspaceQueryOptions);
  const sources = workspace.data?.sources;
  const d = query.data;
  const lineage = useMemo(() => d && metricLineage(d, sources ?? []), [d, sources]);

  function open(target: LineageTarget): void {
    if (target.kind === "source") setSource(sources?.find((s) => s.id === target.id));
    else if (target.kind === "metric") {
      setSelected(target.id);
      setStepsOpen(false);
    } else if (target.kind === "view") navigation.runView(target.id);
    else navigation.openBoard(target.id);
  }
  const dependents = d ? [...d.downstream, ...d.official_views, ...d.boards] : [];

  return (
    <Sheet onOpenChange={(next) => !next && close()} open>
      <SheetPopup className="sm:max-w-5xl" side="right">
        <SheetHeader>
          <SheetTitle>{view?.title ?? d?.metric.title ?? "指标详情"}</SheetTitle>
          {view ? <SheetDescription>{view.description}</SheetDescription> : null}
        </SheetHeader>
        <SheetPanel className="flex flex-col gap-4 text-xs">
          {view ? (
            <div className="flex flex-wrap gap-1.5">
              {view.metrics.map((m) => (
                <Button
                  aria-pressed={m.unit_id === selected}
                  key={m.as ?? m.unit_id}
                  onClick={() => setSelected(m.unit_id)}
                  size="xs"
                  variant={m.unit_id === selected ? "primary" : "secondary"}
                >
                  {units.data?.find((u) => u.id === m.unit_id)?.title ?? m.unit_id}
                </Button>
              ))}
            </div>
          ) : null}
          {!d || !lineage ? (
            <QueryState error={query.error} pending={query.isPending} />
          ) : (
            <>
              <SheetSection title={view ? d.metric.title : "口径"}>
                <div className="space-y-3 text-secondary leading-relaxed">
                  <ReaderCaliber caliber={d.caliber} />
                </div>
              </SheetSection>
              <SheetSection title="默认设置与校验">
                {d.metric.params.map((p) => (
                  <InspectorRow key={p.name} label={p.title ?? p.name}>
                    {formatParamDefault(p, sources ?? [], ref?.params?.[p.name])}
                  </InspectorRow>
                ))}
                <InspectorRow label="回归断言">
                  {d.assertions.length > 0 ? `${d.assertions.length} 条已校验` : "未配置"}
                </InspectorRow>
                {d.assertions.length > 0 ? (
                  <ul className="list-disc space-y-1 pl-6 text-2xs text-secondary leading-5">
                    {d.assertions.map((assertion) => (
                      <li key={assertion}>{assertion}</li>
                    ))}
                  </ul>
                ) : null}
              </SheetSection>
              {d.changes.length > 0 ? (
                <SheetSection title="相对上游指标的派生变更">
                  <ul className="list-disc space-y-1 pl-4 text-secondary leading-5">
                    {d.changes.map((change) => (
                      <li key={change}>{change}</li>
                    ))}
                  </ul>
                </SheetSection>
              ) : null}
              <SheetSection title="口径依赖与关联视图">
                <LineageGraph {...lineage} onOpen={open} />
                <Hint>
                  {dependents.length > 0
                    ? `修改此指标会影响：${dependents.map((item) => item.title).join("、")}`
                    : "暂无指标、官方视图或看板引用此指标。"}
                </Hint>
              </SheetSection>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Button
                  aria-expanded={stepsOpen}
                  onClick={() => setStepsOpen(!stepsOpen)}
                  size="xs"
                  variant="tertiary"
                >
                  技术计算步骤（专家）
                  <ChevronDownIcon
                    aria-hidden="true"
                    className={`size-3 transition-transform ${stepsOpen ? "rotate-180" : ""}`}
                  />
                </Button>
                <Button onClick={() => navigation.runUnit(selected)} variant="primary">
                  <PlayIcon aria-hidden="true" />
                  在探索中运行
                </Button>
              </div>
              {stepsOpen ? (
                <ol className="list-decimal space-y-1 pl-6 text-2xs text-secondary leading-5">
                  {d.metric.node_ids.map((step) => (
                    <li key={step.id}>{step.label ?? step.id}</li>
                  ))}
                </ol>
              ) : null}
            </>
          )}
        </SheetPanel>
      </SheetPopup>
      {source ? <SourceSheet onClose={() => setSource(undefined)} source={source} /> : null}
    </Sheet>
  );
}

const COLUMN_KIND_LABELS: Record<string, string> = {
  number: "数值",
  string: "文本",
  boolean: "布尔",
  date: "日期",
  timestamp: "时间戳",
  stock: "存量",
  flow: "流量",
  rate: "比率",
  ordinal: "有序等级",
  duration: "时长",
  attribute: "属性",
  average: "平均值",
};

/** The field dictionary of one source, with the privacy rules every query against it obeys. */
export function SourceSheet({
  source,
  onClose,
}: {
  source: WorkspaceSource;
  onClose: () => void;
}): ReactElement {
  const titleOf = (name: string) => source.columns.find((c) => c.name === name)?.title;
  const slices = source.safe_slice_dimensions?.flatMap((name) => titleOf(name) ?? []) ?? [];
  return (
    <Sheet onOpenChange={(open) => !open && onClose()} open>
      <SheetPopup className="sm:max-w-3xl" side="right">
        <SheetHeader>
          <SheetTitle>{source.title} · 字段字典</SheetTitle>
        </SheetHeader>
        <SheetPanel className="flex flex-col gap-4 text-xs">
          <SheetSection title="隐私保护">
            <InspectorRow label="小群体保护">
              {source.k_anonymity
                ? `少于 ${source.k_anonymity} 人的分组自动隐藏`
                : "未设置人数阈值"}
            </InspectorRow>
            <InspectorRow label="可用的分组维度">
              {slices.length > 0 ? slices.join("、") : "不限"}
            </InspectorRow>
            <InspectorRow label="已获授权的敏感域">
              {source.sensitivity_titles?.join("、") || "无"}
            </InspectorRow>
          </SheetSection>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>字段</TableHead>
                <TableHead>类型</TableHead>
                <TableHead>量纲</TableHead>
                <TableHead>取值顺序</TableHead>
                <TableHead className="text-right">组织层级</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {source.columns.map((column) => {
                const level = (source.org_hierarchy?.indexOf(column.name) ?? -1) + 1;
                return (
                  <TableRow key={column.name}>
                    <TableCell className="max-w-64 whitespace-normal">
                      <div className="flex flex-col gap-0.5">
                        <span className="text-primary">{column.title}</span>
                        <span className="font-mono text-2xs text-tertiary">{column.name}</span>
                      </div>
                    </TableCell>
                    <TableCell>{COLUMN_KIND_LABELS[column.scalar] ?? column.scalar}</TableCell>
                    <TableCell>
                      {column.quantity
                        ? (COLUMN_KIND_LABELS[column.quantity] ?? column.quantity)
                        : "—"}
                    </TableCell>
                    <TableCell className="max-w-64 whitespace-normal text-secondary">
                      {column.ordered_values?.join(" → ") ?? "—"}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {level > 0 ? `第 ${level} 级` : "—"}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          {source.withheld_columns.length > 0 ? (
            <SheetSection title={`受限字段（${source.withheld_columns.length}）`}>
              {source.withheld_columns.map((name) => (
                <InspectorRow key={name} label={source.withheld_titles?.[name] ?? "受限字段"}>
                  {source.withheld_reasons?.[name] ?? "未获授权"}
                </InspectorRow>
              ))}
            </SheetSection>
          ) : null}
        </SheetPanel>
      </SheetPopup>
    </Sheet>
  );
}

export function ArtifactEditor({
  artifact,
  close,
}: {
  artifact: ArtifactView;
  close: () => void;
}): ReactElement {
  const [title, setTitle] = useState(artifact.title);
  const [shared, setShared] = useState(artifact.visibility === "shared");
  const change = useAssetMutation();
  return (
    <Sheet onOpenChange={(open) => !open && close()} open>
      <SheetPopup side="right">
        <SheetHeader>
          <SheetTitle>编辑视图</SheetTitle>
        </SheetHeader>
        <SheetPanel className="flex flex-col gap-4 text-xs">
          <Field>
            <FieldLabel>视图标题</FieldLabel>
            <Input maxLength={200} onChange={(e) => setTitle(e.target.value)} value={title} />
          </Field>
          <SwitchField checked={shared} label="团队共享" onCheckedChange={setShared} />
          <Button
            className="self-end"
            disabled={!title.trim()}
            loading={change.isPending}
            onClick={() =>
              change.mutate(
                {
                  id: artifact.id,
                  patch: { title: title.trim(), visibility: shared ? "shared" : "private" },
                },
                { onSuccess: close, onError: failure },
              )
            }
            variant="primary"
          >
            保存
          </Button>
        </SheetPanel>
      </SheetPopup>
    </Sheet>
  );
}

/** A saved view against the latest logic and data; its owner may move every lagging pin at once. */
export function ArtifactDriftSheet({
  artifact,
  close,
}: {
  artifact: ArtifactView;
  close: () => void;
}): ReactElement {
  const compare = useQuery(artifactDriftOptions(artifact.id));
  const change = useAssetMutation();
  const targets = driftTargets(artifact.drift);
  return (
    <Sheet onOpenChange={(open) => !open && close()} open>
      <SheetPopup className="sm:max-w-3xl" side="right">
        <SheetHeader>
          <SheetTitle>版本对比</SheetTitle>
          <SheetDescription>{artifact.title}</SheetDescription>
        </SheetHeader>
        <SheetPanel className="flex flex-col gap-5">
          {compare.data ? (
            <DriftInspector {...compare.data} drift={artifact.drift} />
          ) : (
            <QueryState error={compare.error} pending={compare.isPending} />
          )}
          {artifact.owner !== "self" ? (
            <Hint>只有视图所有者可以在这里升级；在自己的看板中升级时会先复制为你的副本。</Hint>
          ) : targets.logic || targets.vintage ? (
            <div className="flex flex-wrap items-center justify-end gap-2">
              <Hint className="mr-auto">
                升级会同步更新引用此视图的经营看板；定稿汇报中的副本需在汇报内单独升级。
              </Hint>
              <Button
                disabled={!compare.data}
                loading={change.isPending}
                onClick={() =>
                  change.mutate(
                    { id: artifact.id, action: "upgrade" },
                    {
                      onError: failure,
                      onSuccess: () => {
                        toastManager.add({
                          type: "success",
                          title: `已升级视图《${artifact.title}》`,
                        });
                        close();
                      },
                    },
                  )
                }
                variant="primary"
              >
                <Badge variant="warning">可升级</Badge>
                升级到最新版本
              </Button>
            </div>
          ) : null}
        </SheetPanel>
      </SheetPopup>
    </Sheet>
  );
}
