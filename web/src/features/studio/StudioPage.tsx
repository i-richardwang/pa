import { agentHandoff, type CrystalBoxPayload } from "@pa/kernel/protocol";
import type { ResolvedPins } from "@pa/server/console-protocol";
import { LoadingMark } from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import {
  ChevronDownIcon,
  LayoutGridIcon,
  LockIcon,
  MessageSquareIcon,
  PlayIcon,
  RefreshCwIcon,
  SparklesIcon,
} from "lucide-react";
import { type ReactElement, useEffect, useRef, useState } from "react";
import { errorText } from "#/lib/errors";
import { createRequestCoordinator } from "#/lib/request_coordinator";
import {
  certifiedUnitsQueryOptions,
  officialViewsQueryOptions,
  orgDirectoryQueryOptions,
  sessionQueryOptions,
  studioContextQueryOptions,
  useOpenCardMutation,
} from "#/queries";
import { CrystallizeDialog } from "#/shared/CrystallizeDialog";
import { LiveCard } from "#/shared/LiveCard";
import {
  Alert,
  AlertTitle,
  Badge,
  Button,
  ListControlCategory,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  toastManager,
} from "#/ui/index";
import { AgentChatPanel } from "./AgentChatPanel";
import { PinToBoardDialog } from "./PinToBoardDialog";
import { QuickLauncher } from "./QuickLauncher";
import { SaveArtifactDialog } from "./SaveArtifactDialog";
import {
  cardLaunch,
  crystallizeAssistPrompt,
  inheritableOrgScope,
  resolvedPinsBadge,
  type StudioSearch,
  type StudioTarget,
  studioTarget,
  targetKey,
  targetSearch,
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

function PinsLine({ pins, card }: { pins: ResolvedPins; card: CrystalBoxPayload }): ReactElement {
  const badge = resolvedPinsBadge(pins, card);
  const metricCount = card.view_spec.metrics.length;
  const logicDetail =
    metricCount > 1 ? `${metricCount} 项指标` : `${card.title} v${pins.logic.unit_version}`;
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

/** One card Studio has shown. Cards edited from one another share a `lineage`. */
type Entry = {
  card: CrystalBoxPayload;
  pins: ResolvedPins | null;
  lineage: number;
};

const HISTORY_LIMIT = 30;

export function StudioPage({
  search,
  onSearchChange,
  onOpenBoard,
}: {
  search: StudioSearch;
  onSearchChange: (update: (current: StudioSearch) => StudioSearch) => void;
  onOpenBoard?: (boardId: string) => void;
}): ReactElement {
  const context = useQuery(studioContextQueryOptions);
  const session = useQuery(sessionQueryOptions);
  const units = useQuery(certifiedUnitsQueryOptions);
  const officialViews = useQuery(officialViewsQueryOptions);
  const orgDirectory = useQuery(orgDirectoryQueryOptions);
  const isAdmin = session.data?.principal?.role === "admin";
  const agentEnabled = context.data?.agent_enabled ?? false;
  const contextReady = context.data !== undefined;
  const open = useOpenCardMutation();
  const [launches] = useState(createRequestCoordinator);

  // The page is its history: the card on screen is the entry at `index`.
  const [history, setHistory] = useState<{ entries: Entry[]; index: number }>({
    entries: [],
    index: -1,
  });
  const current = history.entries[history.index];
  const card = current?.card;
  const lineages = useRef(0);
  /** Key of the target on screen, so that the page's own address changes launch nothing. */
  const shown = useRef<string | null>(null);

  const target = studioTarget(search);
  const [sidebarTab, setSidebarTab] = useState<"chat" | "catalog">(() =>
    target && target.kind !== "run" && target.kind !== "fork" ? "catalog" : "chat",
  );
  const [detached, setDetached] = useState(false);
  const [focusKey, setFocusKey] = useState(0);
  const [draft, setDraft] = useState("");
  const [dialog, setDialog] = useState<"save" | "board" | "crystallize" | null>(null);
  const handoff = card && !detached ? agentHandoff(card) : null;

  function address(next: StudioTarget): void {
    shown.current = targetKey(next);
    onSearchChange((prev) => targetSearch(next, prev.session));
  }
  function show(entry: Entry): void {
    setDetached(false);
    setHistory((h) => {
      const entries = [...h.entries.slice(0, h.index + 1), entry].slice(-HISTORY_LIMIT);
      return { entries, index: entries.length - 1 };
    });
  }
  /** Whatever else comes on screen abandons the launch in flight, whose answer is then dropped. */
  function abandonLaunch(): void {
    launches.invalidate();
    open.reset();
  }
  /** Shows a card as the newest entry and points the address at its run. */
  function record(entry: Omit<Entry, "lineage">, lineage = ++lineages.current): void {
    abandonLaunch();
    show({ ...entry, lineage });
    address({ kind: "run", id: entry.card.run_id });
  }
  function launch(next: StudioTarget, then?: () => void): void {
    const handle = launches.begin();
    if (!handle) return;
    open.mutate(
      {
        launch: cardLaunch(next, inheritableOrgScope(card?.view_spec.org_scope, orgDirectory.data)),
        signal: handle.signal,
      },
      {
        onSuccess: ({ payload, pins }) => {
          if (!launches.isCurrent(handle)) return;
          show({ card: payload, pins, lineage: ++lineages.current });
          then?.();
        },
      },
    );
  }
  function start(next: StudioTarget): void {
    address(next);
    launch(next);
  }
  function go(index: number): void {
    const entry = history.entries[index];
    if (!entry) return;
    abandonLaunch();
    setDetached(false);
    setHistory({ ...history, index });
    address({ kind: "run", id: entry.card.run_id });
  }
  function focusChat(): void {
    setDetached(false);
    setFocusKey((k) => k + 1);
    setSidebarTab("chat");
  }

  // An address the page did not write itself (a link, the launcher of another page, the browser's
  // history) names a target to open.
  const followAddress = useRef<(key: string | null, ready: boolean) => void>(() => {});
  followAddress.current = (key, ready) => {
    if (!target || key === shown.current) return;
    if (target.kind === "fork" && !ready) return;
    shown.current = key;
    if (target.kind === "fork") {
      launch(target, () => {
        if (!agentEnabled) return;
        setSidebarTab("chat");
        setDraft(FORK_PROMPT);
      });
      return;
    }
    if (target.kind !== "run") setSidebarTab("catalog");
    launch(target);
  };
  const addressKey = target ? targetKey(target) : null;
  useEffect(() => followAddress.current(addressKey, contextReady), [addressKey, contextReady]);
  // Leaving the page abandons its launch and forgets the target, so that a remount opens it again.
  useEffect(
    () => () => {
      launches.invalidate();
      shown.current = null;
    },
    [launches],
  );

  useEffect(() => {
    if (search.session) setSidebarTab("chat");
  }, [search.session]);

  const showChat = agentEnabled && sidebarTab === "chat";
  const launching = open.isPending ? open.variables.launch : undefined;
  const launchingId = !launching
    ? null
    : launching.kind === "run"
      ? launching.run_id
      : launching.kind === "artifact"
        ? launching.input.artifact_id
        : (launching.input.from ??
          (launching.input.metrics?.length === 1 && typeof launching.input.metrics[0] === "string"
            ? launching.input.metrics[0]
            : "compose"));
  const launchError = open.error ? (errorText(open.error) ?? "无法打开视图") : null;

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
                  draft={draft}
                  focusKey={focusKey}
                  handoff={handoff}
                  onCard={(payload) => record({ card: payload, pins: null })}
                  onDraftChange={setDraft}
                  onHandoffClear={() => setDetached(true)}
                  onRestore={card ? () => setDetached(false) : undefined}
                  onSessionChange={(id) => onSearchChange((prev) => ({ ...prev, session: id }))}
                  sessionId={search.session}
                  titles={[...(officialViews.data ?? []), ...(units.data ?? [])].map(
                    (v) => v.title,
                  )}
                />
              </div>
            ) : null}

            <div className={!showChat ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
              <QuickLauncher
                onComposeMetrics={(ids) =>
                  start(ids.length === 1 ? { kind: "unit", id: ids[0]! } : { kind: "metrics", ids })
                }
                onRun={(id) => start({ kind: "unit", id })}
                onRunArtifact={(id) => start({ kind: "artifact", id })}
                onRunView={(id) => start({ kind: "view", id })}
                runningId={launchingId}
              />
            </div>
          </>
        )}
      </aside>

      <section
        aria-label="探索结果"
        className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto"
      >
        {current ? (
          <div className="flex flex-wrap items-center gap-1 text-xs text-secondary">
            <Button
              disabled={history.index <= 0}
              onClick={() => go(history.index - 1)}
              size="xs"
              variant="tertiary"
            >
              后退
            </Button>
            <Button
              disabled={history.index + 1 >= history.entries.length}
              onClick={() => go(history.index + 1)}
              size="xs"
              variant="tertiary"
            >
              前进
            </Button>
            <ListControlCategory
              aria-label="探索历史"
              onValueChange={(v) => go(+v)}
              options={history.entries.map((entry, i) => ({
                value: String(i),
                label: [i + 1, entry.card.title, entry.card.meta.clock_points.at(-1)].join(" · "),
              }))}
              value={String(history.index)}
            />
            {current.pins ? (
              <span className="ml-auto">
                <PinsLine card={current.card} pins={current.pins} />
              </span>
            ) : null}
          </div>
        ) : null}
        {launchError ? (
          <Alert variant="error">
            <AlertTitle>{launchError}</AlertTitle>
          </Alert>
        ) : null}
        {open.isPending && !current ? <LoadingMark className="py-24" /> : null}
        {current ? (
          <LiveCard
            busy={open.isPending}
            key={current.lineage}
            onAskAgent={
              agentEnabled
                ? focusChat
                : () =>
                    toastManager.add({
                      type: "info",
                      title: "未配置内置 AI 助手，无法在探索页内追问",
                    })
            }
            onCrystallize={
              isAdmin && current.card.trust_badge !== "certified"
                ? () => setDialog("crystallize")
                : undefined
            }
            onPayloadChange={(next) => record({ card: next, pins: current.pins }, current.lineage)}
            onPinToBoard={() => setDialog("board")}
            onSaveView={() => setDialog("save")}
            payload={current.card}
          />
        ) : !open.isPending ? (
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
                    onClick={() => start({ kind: "view", id: view.id })}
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
        {card ? (
          <>
            <SaveArtifactDialog
              onOpenChange={(next) => setDialog(next ? "save" : null)}
              open={dialog === "save"}
              payload={card}
            />
            <PinToBoardDialog
              onOpenBoard={onOpenBoard}
              onOpenChange={(next) => setDialog(next ? "board" : null)}
              open={dialog === "board"}
              payload={card}
            />
            {isAdmin ? (
              <CrystallizeDialog
                onAskAiAssist={
                  agentEnabled
                    ? () => {
                        setDialog(null);
                        setDraft(crystallizeAssistPrompt(card));
                        focusChat();
                        toastManager.add({
                          type: "info",
                          title: "已填入左侧 AI 对话，点击发送即可生成起草建议",
                        });
                      }
                    : undefined
                }
                onOpenChange={(next) => setDialog(next ? "crystallize" : null)}
                open={dialog === "crystallize"}
                payload={card}
              />
            ) : null}
          </>
        ) : null}
      </section>
    </div>
  );
}
