import {
  agentHandoff,
  type CrystalAgentHandoff,
  type CrystalBoxPayload,
  type OrgScope,
  type ResolvedPins,
  type ViewFilter,
} from "@pa/kernel/protocol";
import { LoadingMark } from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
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
  officialViewsQueryOptions,
  sessionQueryOptions,
  studioContextQueryOptions,
  useRerunCardMutation,
  useRunArtifactMutation,
  useRunUnitMutation,
  useRunViewMutation,
  workspaceQueryOptions,
} from "#/queries";
import {
  Alert,
  AlertTitle,
  Badge,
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

/**
 * 探索页: seamless combination of self-service exploration (official preset views, atomic metrics,
 * multi-metric composition, OrgTree & dimension filters) and built-in Agent chat.
 */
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
  const officialViews = useQuery(officialViewsQueryOptions);
  const workspace = useQuery(workspaceQueryOptions);
  const isAdmin = session.data?.principal?.role === "admin";
  const agentEnabled = context.data?.agent_enabled ?? false;
  const contextReady = context.data !== undefined;

  const runUnit = useRunUnitMutation();
  const runView = useRunViewMutation();
  const runArtifact = useRunArtifactMutation();
  const rerunCard = useRerunCardMutation();

  const [sidebarTab, setSidebarTab] = useState<"chat" | "catalog">(() =>
    search.view || search.unit || search.metrics || search.artifact ? "catalog" : "chat",
  );
  const [orgOverride, setOrgOverride] = useState<OrgScope | null>(null);
  const orgOverrideRef = useRef<OrgScope | null>(null);
  orgOverrideRef.current = orgOverride;
  const activeUrlKeyRef = useRef<string | null>(null);

  const [stage, setStage] = useState<CrystalBoxPayload | null>(null);
  const [pins, setPins] = useState<ResolvedPins | null>(null);
  const [drillTrail, setDrillTrail] = useState<DrillStep[]>([]);
  const [handoff, setHandoff] = useState<CrystalAgentHandoff | null>(null);
  const [draft, setDraft] = useState("");
  const [saveOpen, setSaveOpen] = useState(false);
  const [pinBoardOpen, setPinBoardOpen] = useState(false);
  const [crystallizeOpen, setCrystallizeOpen] = useState(false);
  const [launching, setLaunching] = useState<string | null>(null);
  const [launchError, setLaunchError] = useState<string | null>(null);

  const showCard = useCallback(
    (payload: CrystalBoxPayload, resolved: ResolvedPins | null = null, preserveDrill = false) => {
      setStage(payload);
      setPins(resolved);
      if (!preserveDrill) setDrillTrail([]);
    },
    [],
  );

  const { mutate: mutateUnit } = runUnit;
  const { mutate: mutateView } = runView;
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
      mutateUnit(
        {
          unit_id: unitId,
          ...(override?.kind === "scoped" && { org_override: override }),
        },
        {
          onSuccess: (payload) => {
            showCard(payload);
            onRun?.(payload);
          },
          onError: (error) => setLaunchError(errorText(error) ?? "运行官方指标失败"),
          onSettled: () => setLaunching(null),
        },
      );
    },
    [mutateUnit, onSearchChange, showCard],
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
      mutateView(
        {
          view_id: viewId,
          ...(override?.kind === "scoped" && { org_override: override }),
        },
        {
          onSuccess: (payload) => showCard(payload),
          onError: (error) => setLaunchError(errorText(error) ?? "运行官方视图失败"),
          onSettled: () => setLaunching(null),
        },
      );
    },
    [mutateView, onSearchChange, showCard],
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
      mutateView(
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
    [launchUnit, mutateView, onSearchChange, showCard],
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
    launchUnit(search.fork, (payload) => {
      if (!agentEnabled) return;
      setSidebarTab("chat");
      setHandoff(agentHandoff(payload));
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

  function handleOrgOverrideChange(next: OrgScope | null): void {
    setOrgOverride(next);
    orgOverrideRef.current = next;
    if (!stage) return;
    setLaunchError(null);
    mutateRerun(
      {
        run_id: stage.run_id,
        org_override: next ?? { kind: "all" },
      },
      {
        onSuccess: (payload) => showCard(payload, pins, true),
        onError: (error) => setLaunchError(errorText(error) ?? "按组织范围重算失败"),
      },
    );
  }

  function handleFiltersChange(filters: ViewFilter[]): void {
    if (!stage) return;
    setLaunchError(null);
    mutateRerun(
      {
        run_id: stage.run_id,
        filters,
        ...(orgOverride?.kind === "scoped" && { org_override: orgOverride }),
      },
      {
        onSuccess: (payload) => showCard(payload, pins, true),
        onError: (error) => setLaunchError(errorText(error) ?? "应用维度筛选失败"),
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
    setLaunchError(null);
    mutateRerun(
      {
        run_id: stage.run_id,
        group_by: nextGroupBy,
        filters: nextFilters,
        ...(orgOverride?.kind === "scoped" && { org_override: orgOverride }),
      },
      {
        onSuccess: (payload) => {
          setDrillTrail((prev) => [
            ...prev,
            {
              fromColumn: info.columnKey,
              fromTitle,
              value: info.value,
              toTitle: info.nextTitle,
              prevGroupBy,
              prevFilters,
            },
          ]);
          showCard(payload, pins, true);
        },
        onError: (error) => setLaunchError(errorText(error) ?? "下钻查看下级部门失败"),
      },
    );
  }

  function handleDrillBack(): void {
    const last = drillTrail.at(-1);
    if (!stage || !last) return;
    setLaunchError(null);
    mutateRerun(
      {
        run_id: stage.run_id,
        group_by: last.prevGroupBy,
        filters: last.prevFilters,
        ...(orgOverride?.kind === "scoped" && { org_override: orgOverride }),
      },
      {
        onSuccess: (payload) => {
          setDrillTrail((prev) => prev.slice(0, -1));
          showCard(payload, pins, true);
        },
        onError: (error) => setLaunchError(errorText(error) ?? "返回上级维度失败"),
      },
    );
  }

  function askAgent(next: CrystalAgentHandoff): void {
    if (!agentEnabled) {
      toastManager.add({ type: "info", title: "未配置内置智能体，无法在探索页内追问" });
      return;
    }
    setHandoff(next);
    setSidebarTab("chat");
  }

  const showChat = agentEnabled && sidebarTab === "chat";
  const stageBusy = launching !== null || rerunCard.isPending;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 lg:flex-row">
      <aside className="flex min-h-80 flex-col overflow-hidden rounded-xl border border-trans-10 bg-surface-primary lg:h-full lg:w-96 lg:shrink-0">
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
                  draft={draft}
                  handoff={handoff}
                  onCard={(payload) => showCard(payload)}
                  onDraftChange={setDraft}
                  onHandoffClear={() => setHandoff(null)}
                  onSessionChange={(id) => onSearchChange(id ? { session: id } : {})}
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

      <main
        aria-label="卡片舞台"
        className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto"
      >
        {stage || orgOverride ? (
          <StudioScopeBar
            busy={stageBusy}
            drillTrail={drillTrail}
            onDrillBack={handleDrillBack}
            onFiltersChange={handleFiltersChange}
            onOrgOverrideChange={handleOrgOverrideChange}
            orgOverride={orgOverride}
            payload={stage}
          />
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
            onPayloadChange={(payload) => {
              setStage(payload);
              setDrillTrail((prev) =>
                prev.filter((step) =>
                  (payload.view_spec?.filters ?? []).some(
                    (f) => f.column === step.fromColumn && f.op === "eq" && f.value === step.value,
                  ),
                ),
              );
            }}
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
                    ? "点击下方官方视图一键看数，或在左侧勾选多个原子指标自由组合、直接向 AI 对话提问。"
                    : "点击下方官方视图一键看数，或在左侧勾选多个原子指标自由拼装认证视图。"}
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
                        setHandoff(agentHandoff(stage));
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
      </main>
    </div>
  );
}
