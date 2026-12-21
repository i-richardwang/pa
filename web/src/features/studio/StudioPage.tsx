import {
  OrgScopeSchema,
  agentHandoff,
  type CrystalBoxPayload,
  type OrgScope,
  type ResolvedPins,
} from "@pa/kernel/protocol";
import { LoadingMark } from "@pa/result-view";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BookmarkPlusIcon,
  ChevronDownIcon,
  LayoutDashboardIcon,
  LayoutGridIcon,
  LockIcon,
  MessageSquareIcon,
  PlayIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  SparklesIcon,
} from "lucide-react";
import { type ReactElement, useCallback, useEffect, useRef, useState } from "react";
import { errorText } from "#/lib/errors";
import {
  type RerunCardInput,
  cardQueryOptions,
  certifiedUnitsQueryOptions,
  officialViewsQueryOptions,
  sessionQueryOptions,
  studioContextQueryOptions,
  useRerunCardMutation,
  useRunArtifactMutation,
  useRunQueryMutation,
  workspaceQueryOptions,
} from "#/queries";
import {
  Alert,
  AlertTitle,
  Badge,
  ListControlCategory,
  Button,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  toastManager,
} from "#/ui/index";
import { AgentChatPanel } from "./AgentChatPanel";
import { CrystallizeDialog } from "./CrystallizeDialog";
import { activeGroupBy, resolveDimensionTitle, upsertViewFilter } from "./dimension_catalog";
import { LiveCard } from "./LiveCard";
import { PinToBoardDialog } from "./PinToBoardDialog";
import { QuickLauncher } from "./QuickLauncher";
import { SaveArtifactDialog } from "./SaveArtifactDialog";
import { type DrillStep, StudioScopeBar } from "./StudioScopeBar";
import {
  crystallizeAssistPrompt,
  parseMetricsParam,
  resolvedPinsBadge,
  type StudioSearch,
} from "./studio_model";

const PIN_MODE_LABEL: Record<string, string> = {
  pinned: "锁定",
  latest: "最新",
  follow: "跟随",
  fixed: "固定",
  relative: "相对",
  trial: "试算",
};

const FORK_PROMPT = "请基于这张官方指标派生一个新分析：";

function PinsLine({ pins, stage }: { pins: ResolvedPins; stage: CrystalBoxPayload }): ReactElement {
  const badge = resolvedPinsBadge(pins, stage);
  const metricCount = stage.view_spec?.metrics.length ?? 0;
  const logicDetail =
    metricCount > 1 ? `${metricCount} 项指标` : `${stage.title} v${pins.logic.unit_version}`;
  return (
    <Popover>
      <PopoverTrigger
        render={
          <button
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-trans-10 bg-surface-secondary px-2.5 py-0.5 text-2xs text-primary hover:bg-trans-5 pa-focus"
            type="button"
          />
        }
      >
        {badge.tone === "success" ? (
          <LockIcon aria-hidden="true" className="size-3 text-positive" />
        ) : (
          <RefreshCwIcon aria-hidden="true" className="size-3 text-secondary" />
        )}
        <span>{badge.label}</span>
        <ChevronDownIcon aria-hidden="true" className="size-3 text-tertiary" />
      </PopoverTrigger>
      <PopoverPopup align="start" className="w-72 p-3 text-2xs">
        <div className="flex flex-col gap-2">
          <div className="font-book text-primary text-xs">已存视图更新规则</div>
          <div className="flex items-center justify-between gap-2 text-secondary">
            <span>指标口径</span>
            <span className="truncate text-primary">
              {PIN_MODE_LABEL[pins.logic.mode]} · {logicDetail}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2 text-secondary">
            <span>数据版本</span>
            <span className="truncate font-mono text-primary">
              {PIN_MODE_LABEL[pins.vintage.mode]} · {pins.vintage.publication_version}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2 text-secondary">
            <span>观察时点</span>
            <span className="text-primary">{PIN_MODE_LABEL[pins.clock.mode]}</span>
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

export function StudioPage({
  search,
  onSearchChange,
  onOpenBoard,
}: {
  search: StudioSearch;
  onSearchChange: (next: StudioSearch) => void;
  onOpenBoard?: (boardId: string) => void;
}): ReactElement {
  const context = useQuery(studioContextQueryOptions);
  const session = useQuery(sessionQueryOptions);
  const units = useQuery(certifiedUnitsQueryOptions);
  const officialViews = useQuery(officialViewsQueryOptions);
  const workspace = useQuery(workspaceQueryOptions);
  const isAdmin = session.data?.principal?.role === "admin";
  const agentEnabled = context.data?.agent_enabled ?? false;
  const contextReady = context.data !== undefined;

  const runArtifact = useRunArtifactMutation();
  const rerunCard = useRerunCardMutation();

  const [sidebarTab, setSidebarTab] = useState<"chat" | "catalog">(() =>
    search.view || search.unit || search.metrics || search.artifact ? "catalog" : "chat",
  );
  const [orgOverride, setOrgOverride] = useState<OrgScope | null>(null);
  const orgOverrideRef = useRef<OrgScope | null>(null);
  orgOverrideRef.current = orgOverride;
  const activeUrlKeyRef = useRef<string | null>(null);

  type Entry = {
    stage: CrystalBoxPayload;
    pins: ResolvedPins | null;
    org: OrgScope | null;
    drill: DrillStep[];
    compare?: RerunCardInput["compare_to"];
  };
  const [history, setHistory] = useState<{ entries: Entry[]; index: number }>({
    entries: [],
    index: -1,
  });
  const current = history.entries[history.index];
  const stage = current?.stage;
  const pins = current?.pins;
  const drillTrail = current?.drill ?? [];
  const [detached, setDetached] = useState(false);
  const [focusKey, setFocusKey] = useState(0);
  const handoff = stage && !detached ? agentHandoff(stage) : null;
  const [draft, setDraft] = useState("");
  const [saveOpen, setSaveOpen] = useState(false);
  const [pinBoardOpen, setPinBoardOpen] = useState(false);
  const [crystallizeOpen, setCrystallizeOpen] = useState(false);
  const [launching, setLaunching] = useState<string | null>(null);
  const [launchError, setLaunchError] = useState<string | null>(null);

  const showCard = useCallback(
    (
      stage: CrystalBoxPayload,
      pins: ResolvedPins | null = null,
      drill: DrillStep[] = [],
      org = orgOverrideRef.current,
      compare?: RerunCardInput["compare_to"],
    ) => {
      setOrgOverride(org);
      orgOverrideRef.current = org;
      setDetached(false);
      setHistory((h) => {
        const entries = [
          ...h.entries.slice(0, h.index + 1),
          {
            stage,
            pins,
            drill,
            org,
            compare:
              compare ??
              (["mom", "yoy"].includes(stage.comparison?.kind ?? "")
                ? stage.comparison?.kind
                : undefined),
          },
        ].slice(-30);
        return { entries, index: entries.length - 1 };
      });
    },
    [],
  );
  function syncRun(entry: Entry) {
    activeUrlKeyRef.current = `run:${entry.stage.run_id}`;
    onSearchChange({
      run: entry.stage.run_id,
      ...(search.session && { session: search.session }),
      ...(entry.org && { scope: encodeURIComponent(JSON.stringify(entry.org)) }),
    });
  }
  function go(index: number) {
    const entry = history.entries[index];
    if (!entry) return;
    setHistory({ ...history, index });
    setOrgOverride(entry.org);
    setDetached(false);
    setLaunchError(null);
    syncRun(entry);
  }
  const client = useQueryClient();
  useEffect(() => {
    if (!search.run || activeUrlKeyRef.current === `run:${search.run}`) return;
    let live = true;
    let scope: OrgScope | null = null;
    try {
      if (search.scope) scope = OrgScopeSchema.parse(JSON.parse(decodeURIComponent(search.scope)));
    } catch {
      setLaunchError("组织范围无效");
      return;
    }
    setLaunching(search.run);
    void client
      .fetchQuery(cardQueryOptions(search.run))
      .then(
        (card) => {
          if (live) showCard(card, null, [], scope);
        },
        (e) => {
          if (live) setLaunchError(errorText(e) ?? "探索记录已过期");
        },
      )
      .finally(() => {
        if (live) setLaunching(null);
      });
    return () => {
      live = false;
    };
  }, [search.run, search.scope, client, showCard]);
  const { mutate: mutateQuery } = useRunQueryMutation();
  const { mutate: mutateArtifact } = runArtifact;
  const { mutate: mutateRerun } = rerunCard;

  const launchUnit = useCallback(
    (unitId: string, onRun?: (payload: CrystalBoxPayload) => void, syncUrl = false) => {
      if (syncUrl) {
        activeUrlKeyRef.current = `unit:${unitId}`;
        onSearchChange({ unit: unitId });
      }
      setLaunching(unitId);
      setLaunchError(null);
      const override = orgOverrideRef.current;
      mutateQuery(
        {
          metrics: [unitId],
          ...(override?.kind === "scoped" && { org_override: override }),
        },
        {
          onSuccess: (payload) => {
            showCard(payload);
            onRun?.(payload);
          },
          onError: (error) => setLaunchError(errorText(error) ?? "运行指标失败"),
          onSettled: () => setLaunching(null),
        },
      );
    },
    [mutateQuery, onSearchChange, showCard],
  );

  const launchView = useCallback(
    (viewId: string, syncUrl = false) => {
      if (syncUrl) {
        activeUrlKeyRef.current = `view:${viewId}`;
        onSearchChange({ view: viewId });
      }
      setLaunching(viewId);
      setLaunchError(null);
      const override = orgOverrideRef.current;
      mutateQuery(
        {
          from: viewId,
          ...(override?.kind === "scoped" && { org_override: override }),
        },
        {
          onSuccess: (payload) => showCard(payload),
          onError: (error) => setLaunchError(errorText(error) ?? "运行官方视图失败"),
          onSettled: () => setLaunching(null),
        },
      );
    },
    [mutateQuery, onSearchChange, showCard],
  );

  const composeMetrics = useCallback(
    (unitIds: string[], syncUrl = false) => {
      if (unitIds.length === 0) return;
      if (unitIds.length === 1) {
        launchUnit(unitIds[0]!, undefined, syncUrl);
        return;
      }
      if (syncUrl) {
        const joined = unitIds.join(",");
        activeUrlKeyRef.current = `metrics:${joined}`;
        onSearchChange({ metrics: joined });
      }
      setLaunching("compose");
      setLaunchError(null);
      const override = orgOverrideRef.current;
      mutateQuery(
        {
          metrics: unitIds.map((unit_id) => ({ unit_id })),
          ...(override?.kind === "scoped" && { org_override: override }),
        },
        {
          onSuccess: (payload) => showCard(payload),
          onError: (error) => setLaunchError(errorText(error) ?? "组合多指标视图失败"),
          onSettled: () => setLaunching(null),
        },
      );
    },
    [launchUnit, mutateQuery, onSearchChange, showCard],
  );

  const launchArtifact = useCallback(
    (artifactId: string, syncUrl = false) => {
      if (syncUrl) {
        activeUrlKeyRef.current = `artifact:${artifactId}`;
        onSearchChange({ artifact: artifactId });
      }
      setLaunching(artifactId);
      setLaunchError(null);
      const override = orgOverrideRef.current;
      mutateArtifact(
        {
          artifact_id: artifactId,
          ...(override?.kind === "scoped" && { org_override: override }),
        },
        {
          onSuccess: (result) => showCard(result.payload, result.resolved_pins),
          onError: (error) => setLaunchError(errorText(error) ?? "打开已存视图失败"),
          onSettled: () => setLaunching(null),
        },
      );
    },
    [mutateArtifact, onSearchChange, showCard],
  );

  useEffect(() => {
    if (!search.view) return;
    if (activeUrlKeyRef.current === `view:${search.view}`) {
      activeUrlKeyRef.current = null;
      return;
    }
    setSidebarTab("catalog");
    launchView(search.view);
  }, [search.view, launchView]);

  useEffect(() => {
    const ids = parseMetricsParam(search.metrics);
    if (ids.length === 0) return;
    if (activeUrlKeyRef.current === `metrics:${search.metrics}`) {
      activeUrlKeyRef.current = null;
      return;
    }
    setSidebarTab("catalog");
    composeMetrics(ids);
  }, [search.metrics, composeMetrics]);

  useEffect(() => {
    if (!search.unit) return;
    if (activeUrlKeyRef.current === `unit:${search.unit}`) {
      activeUrlKeyRef.current = null;
      return;
    }
    setSidebarTab("catalog");
    launchUnit(search.unit);
  }, [search.unit, launchUnit]);

  useEffect(() => {
    if (!search.fork || !contextReady) return;
    launchUnit(search.fork, () => {
      if (!agentEnabled) return;
      setSidebarTab("chat");
      setDetached(false);
      setDraft(FORK_PROMPT);
    });
  }, [search.fork, contextReady, agentEnabled, launchUnit]);

  useEffect(() => {
    if (!search.artifact) return;
    if (activeUrlKeyRef.current === `artifact:${search.artifact}`) {
      activeUrlKeyRef.current = null;
      return;
    }
    setSidebarTab("catalog");
    launchArtifact(search.artifact);
  }, [search.artifact, launchArtifact]);

  useEffect(() => {
    if (search.session) setSidebarTab("chat");
  }, [search.session]);

  function record(
    payload: CrystalBoxPayload,
    compare?: RerunCardInput["compare_to"],
    drill = drillTrail,
    org = orgOverride,
  ) {
    const entry = { stage: payload, pins: pins ?? null, drill, org, compare };
    showCard(payload, entry.pins, drill, org, compare);
    syncRun(entry);
  }
  function rerun(edit: Omit<RerunCardInput, "run_id">, drill = drillTrail, org = orgOverride) {
    if (!stage) return;
    setLaunchError(null);
    mutateRerun(
      {
        run_id: stage.run_id,
        compare_to: current?.compare,
        ...edit,
        org_override: org ?? (orgOverride ? { kind: "all" } : undefined),
      },
      {
        onSuccess: (payload) =>
          record(payload, "compare_to" in edit ? edit.compare_to : current?.compare, drill, org),
        onError: (e) => setLaunchError(errorText(e) ?? "重算失败"),
      },
    );
  }
  function handleDrillGroup(info: {
    columnKey: string;
    value: string;
    nextKey: string;
    nextTitle: string;
  }): void {
    if (!stage) return;
    const prevGroupBy = activeGroupBy(stage);
    const prevFilters = stage.view_spec?.filters ?? [];
    const nextGroupBy = prevGroupBy.map((k) => (k === info.columnKey ? info.nextKey : k));
    const nextFilters = upsertViewFilter(prevFilters, info.columnKey, [info.value]);
    const fromTitle = resolveDimensionTitle(info.columnKey, workspace.data?.sources ?? []);
    rerun({ group_by: nextGroupBy, filters: nextFilters }, [
      ...drillTrail,
      {
        fromColumn: info.columnKey,
        fromTitle,
        value: info.value,
        toTitle: info.nextTitle,
        prevGroupBy,
        prevFilters,
      },
    ]);
  }
  function handleDrillBack() {
    const last = drillTrail.at(-1);
    if (last)
      rerun({ group_by: last.prevGroupBy, filters: last.prevFilters }, drillTrail.slice(0, -1));
  }
  function askAgent(): void {
    if (!agentEnabled) {
      toastManager.add({ type: "info", title: "未配置内置 AI 助手，无法在探索页内追问" });
      return;
    }
    setDetached(false);
    setFocusKey((k) => k + 1);
    setSidebarTab("chat");
  }

  const showChat = agentEnabled && sidebarTab === "chat";
  const stageBusy = launching !== null || rerunCard.isPending;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 bg-app-background p-3 lg:flex-row lg:p-5">
      <aside className="flex min-h-80 flex-col overflow-hidden rounded-xl border border-trans-10 bg-surface-primary lg:h-full lg:w-80 lg:shrink-0">
        {context.isPending ? (
          <LoadingMark className="py-16" />
        ) : (
          <>
            {agentEnabled ? (
              <div
                aria-label="探索侧栏模式"
                className="grid grid-cols-2 gap-1 border-trans-10 border-b bg-surface-secondary p-1.5 text-xs"
                role="tablist"
              >
                <button
                  aria-selected={showChat}
                  className={`inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-md px-2 py-1.5 transition-colors pa-focus ${
                    showChat
                      ? "bg-surface-primary font-book text-primary"
                      : "text-secondary hover:text-primary"
                  }`}
                  onClick={() => setSidebarTab("chat")}
                  role="tab"
                  type="button"
                >
                  <MessageSquareIcon aria-hidden="true" className="size-3.5" />
                  AI 对话
                </button>
                <button
                  aria-selected={!showChat}
                  className={`inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-md px-2 py-1.5 transition-colors pa-focus ${
                    !showChat
                      ? "bg-surface-primary font-book text-primary"
                      : "text-secondary hover:text-primary"
                  }`}
                  onClick={() => setSidebarTab("catalog")}
                  role="tab"
                  type="button"
                >
                  <LayoutGridIcon aria-hidden="true" className="size-3.5" />
                  指标与视图
                </button>
              </div>
            ) : null}

            {agentEnabled ? (
              <div className={showChat ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
                <AgentChatPanel
                  focusKey={focusKey}
                  titles={[...(officialViews.data ?? []), ...(units.data ?? [])].map(
                    (v) => v.title,
                  )}
                  onRestore={stage ? () => setDetached(false) : undefined}
                  draft={draft}
                  handoff={handoff}
                  orgOverride={orgOverride ?? undefined}
                  onCard={(payload) => showCard(payload)}
                  onDraftChange={setDraft}
                  onHandoffClear={() => setDetached(true)}
                  onSessionChange={(id) => onSearchChange({ ...search, session: id })}
                  sessionId={search.session}
                />
              </div>
            ) : null}

            <div className={!showChat ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
              <QuickLauncher
                onComposeMetrics={(ids) => composeMetrics(ids, true)}
                onRun={(unitId) => launchUnit(unitId, undefined, true)}
                onRunArtifact={(artifactId) => launchArtifact(artifactId, true)}
                onRunView={(viewId) => launchView(viewId, true)}
                runningId={launching}
              />
            </div>
          </>
        )}
      </aside>

      <section
        aria-label="探索结果"
        className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto"
      >
        {stage ? (
          <div className="flex items-center gap-1 text-xs text-secondary">
            <Button
              size="xs"
              variant="tertiary"
              disabled={stageBusy || history.index <= 0}
              onClick={() => go(history.index - 1)}
            >
              后退
            </Button>
            <Button
              size="xs"
              variant="tertiary"
              disabled={stageBusy || history.index + 1 >= history.entries.length}
              onClick={() => go(history.index + 1)}
            >
              前进
            </Button>
            <ListControlCategory
              aria-label="探索历史"
              value={String(history.index)}
              onValueChange={(v) => {
                if (!stageBusy) go(+v);
              }}
              options={history.entries.map((entry, i) => ({
                value: String(i),
                label: [i + 1, entry.stage.title, entry.stage.meta.clock_points.at(-1)].join(" · "),
              }))}
            />
          </div>
        ) : null}
        {launchError ? (
          <Alert variant="error">
            <AlertTitle>{launchError}</AlertTitle>
          </Alert>
        ) : null}
        {launching && !stage ? <LoadingMark className="py-24" /> : null}
        {stage ? (
          <LiveCard
            busyExternal={stageBusy}
            footer={
              <div className="flex flex-wrap items-center justify-between gap-2">
                {pins ? <PinsLine pins={pins} stage={stage} /> : <span />}
                <div className="flex items-center gap-2">
                  <Button onClick={() => setPinBoardOpen(true)} size="xs" variant="secondary">
                    <LayoutDashboardIcon aria-hidden="true" />
                    添加到看板
                  </Button>
                  <Button onClick={() => setSaveOpen(true)} size="xs" variant="secondary">
                    <BookmarkPlusIcon aria-hidden="true" />
                    存为视图
                  </Button>
                  {isAdmin && stage.trust_badge !== "certified" ? (
                    <Button onClick={() => setCrystallizeOpen(true)} size="xs" variant="secondary">
                      <ShieldCheckIcon aria-hidden="true" />
                      沉淀为官方指标
                    </Button>
                  ) : null}
                </div>
              </div>
            }
            key={stage.run_id}
            onAskAgent={agentEnabled ? askAgent : undefined}
            onDrillGroup={handleDrillGroup}
            onPayloadChange={(payload, compare) =>
              record(
                payload,
                compare,
                drillTrail.filter((step) =>
                  payload.view_spec?.filters?.some(
                    (f) => f.column === step.fromColumn && f.op === "eq" && f.value === step.value,
                  ),
                ),
              )
            }
            compareTo={current?.compare}
            ribbon={
              <StudioScopeBar
                busy={stageBusy}
                drillTrail={drillTrail}
                onDrillBack={handleDrillBack}
                onFiltersChange={(filters) => rerun({ filters })}
                onOrgOverrideChange={(next) => rerun({}, drillTrail, next)}
                orgOverride={orgOverride}
                payload={stage}
                onRerun={(edit) => rerun(edit)}
                onMetrics={(metrics) => {
                  const v = stage.view_spec;
                  setLaunching("compose");
                  setLaunchError(null);
                  mutateQuery(
                    {
                      from: stage.run_id,
                      metrics,
                      clock: stage.clock,
                      group_by: activeGroupBy(stage),
                      filters: v?.filters,
                      sort: v?.sort,
                      limit: v?.limit,
                      compare_to: current?.compare,
                      org_override: orgOverride ?? undefined,
                    },
                    {
                      onSuccess: (payload) => {
                        showCard(payload, null, drillTrail, orgOverride, current?.compare);
                        syncRun({
                          stage: payload,
                          pins: null,
                          org: orgOverride,
                          drill: drillTrail,
                        });
                      },
                      onError: (e) => setLaunchError(errorText(e) ?? "指标组合失败"),
                      onSettled: () => setLaunching(null),
                    },
                  );
                }}
              />
            }
            orgOverride={orgOverride ?? undefined}
            payload={stage}
          />
        ) : !launching ? (
          <section className="flex flex-col gap-4 rounded-xl border border-trans-10 bg-surface-primary p-5">
            <div className="flex items-start gap-3">
              <SparklesIcon aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-secondary" />
              <div className="space-y-1">
                <h2 className="font-medium text-base text-primary">从官方预设视图快速开始</h2>
                <p className="text-secondary text-xs leading-5">
                  {agentEnabled
                    ? "选择官方视图，组合多个指标，或向 AI 助手提问。"
                    : "选择官方视图，或在目录中勾选多个指标组合分析。"}
                </p>
              </div>
            </div>
            {officialViews.data && officialViews.data.length > 0 ? (
              <div className="grid gap-3 sm:grid-cols-2">
                {officialViews.data.map((view) => (
                  <button
                    className="group flex cursor-pointer flex-col gap-1.5 rounded-lg border border-trans-10 p-3.5 text-left transition-colors hover:bg-trans-5 pa-focus"
                    key={view.id}
                    onClick={() => launchView(view.id, true)}
                    type="button"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-book text-primary text-sm">{view.title}</span>
                      <PlayIcon
                        aria-hidden="true"
                        className="size-3.5 shrink-0 text-secondary opacity-0 transition-opacity group-hover:opacity-100"
                      />
                    </div>
                    <div className="flex flex-wrap items-center gap-1">
                      {view.domain ? <Badge>{view.domain}</Badge> : null}
                      <Badge>{view.metrics.length} 项官方指标</Badge>
                    </div>
                    {view.description ? (
                      <p className="line-clamp-2 text-2xs text-secondary leading-5">
                        {view.description}
                      </p>
                    ) : null}
                  </button>
                ))}
              </div>
            ) : null}
          </section>
        ) : null}
        {stage ? (
          <>
            <SaveArtifactDialog onOpenChange={setSaveOpen} open={saveOpen} payload={stage} />
            <PinToBoardDialog
              onOpenBoard={onOpenBoard}
              onOpenChange={setPinBoardOpen}
              open={pinBoardOpen}
              payload={stage}
            />
            {isAdmin ? (
              <CrystallizeDialog
                onAskAiAssist={
                  agentEnabled
                    ? () => {
                        setCrystallizeOpen(false);
                        setDetached(false);
                        setFocusKey((k) => k + 1);
                        setDraft(crystallizeAssistPrompt(stage));
                        setSidebarTab("chat");
                        toastManager.add({
                          type: "info",
                          title: "已填入左侧 AI 对话，点击发送即可生成起草建议",
                        });
                      }
                    : undefined
                }
                onOpenChange={setCrystallizeOpen}
                open={crystallizeOpen}
                payload={stage}
              />
            ) : null}
          </>
        ) : null}
      </section>
    </div>
  );
}
