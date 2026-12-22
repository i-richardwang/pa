import { agentHandoff, type CrystalBoxPayload } from "@pa/kernel/protocol";
import type { ResolvedPins } from "@pa/server/console-protocol";
import { LoadingMark } from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import { MessageSquareTextIcon, SparklesIcon } from "lucide-react";
import { type ReactElement, useEffect, useMemo, useRef, useState } from "react";
import { cn } from "#/lib/cn";
import { errorText } from "#/lib/errors";
import { createRequestCoordinator } from "#/lib/request_coordinator";
import {
  orgDirectoryQueryOptions,
  sessionQueryOptions,
  studioContextQueryOptions,
  useOpenCardMutation,
  useRerunCardMutation,
} from "#/queries";
import type { BriefHost } from "#/shared/agent/brief_host";
import { useAgentCopilot, useRegisterPageContext } from "#/shared/agent/copilot_context";
import { evidenceLedger } from "#/shared/agent/live_turn";
import { CrystallizeDialog } from "#/shared/CrystallizeDialog";
import { LiveCard } from "#/shared/LiveCard";
import {
  Alert,
  AlertTitle,
  Button,
  ListControlCategory,
  toastManager,
  toastMutationFailure,
} from "#/ui/index";
import { BriefFocus } from "./BriefFocus";
import { OfficialViewGrid } from "./OfficialViewGrid";
import { PinsLine } from "./PinsLine";
import { PinToBoardDialog } from "./PinToBoardDialog";
import { QuickLauncher } from "./QuickLauncher";
import { SaveArtifactDialog } from "./SaveArtifactDialog";
import { type RailTab, StudioRail } from "./StudioRail";
import {
  cardLaunch,
  certifiable,
  crystallizeAssistPrompt,
  followupEdit,
  inheritableOrgScope,
  studioLedger,
  type StudioSearch,
  type StudioTarget,
  studioTarget,
  targetKey,
  targetSearch,
} from "./studio_model";

const FORK_PROMPT = "请基于这张官方指标派生一个新分析：";

/** One card Studio has shown. Cards edited from one another share a `lineage`. */
type Entry = {
  card: CrystalBoxPayload;
  pins: ResolvedPins | null;
  lineage: number;
  at: number;
};

const HISTORY_LIMIT = 30;

/**
 * One workspace for two operators: the conversation with the agent and the cards tuned by hand,
 * over one ledger of runs. The address decides which has the canvas: a card it names is inspected,
 * and without one the brief is read.
 */
export function StudioPage({
  search,
  onSearchChange,
  onNavigate,
}: {
  search: StudioSearch;
  onSearchChange: (update: (current: StudioSearch) => StudioSearch) => void;
  onNavigate: (href: string) => void;
}): ReactElement {
  const copilot = useAgentCopilot();
  const { enabled: agentEnabled, sessionId, selectSession, turns, focusKey } = copilot;
  const context = useQuery(studioContextQueryOptions);
  const session = useQuery(sessionQueryOptions);
  const orgDirectory = useQuery(orgDirectoryQueryOptions);
  const isAdmin = session.data?.principal?.role === "admin";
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
  const inspecting = target !== null || !agentEnabled;
  const [tab, setTab] = useState<RailTab>(() =>
    target && target.kind !== "run" && target.kind !== "fork" ? "catalog" : "work",
  );
  const [dialog, setDialog] = useState<"save" | "board" | "crystallize" | null>(null);
  // While the brief has the canvas, the card stays in the history but is no longer the page.
  useRegisterPageContext(
    inspecting && card ? { label: `卡片「${card.title}」`, run_id: card.run_id } : undefined,
  );

  function address(next: StudioTarget): void {
    shown.current = targetKey(next);
    onSearchChange((prev) => targetSearch(next, prev.session));
  }
  function show(entry: Omit<Entry, "at">): void {
    setHistory((h) => {
      const entries = [...h.entries.slice(0, h.index + 1), { ...entry, at: Date.now() }].slice(
        -HISTORY_LIMIT,
      );
      return { entries, index: entries.length - 1 };
    });
  }
  /** Whatever else comes on screen abandons the launch in flight, whose answer is then dropped. */
  function abandonLaunch(): void {
    launches.invalidate();
    open.reset();
  }
  /** Shows a card as the newest entry and points the address at its run. */
  function record(entry: Pick<Entry, "card" | "pins">, lineage = ++lineages.current): void {
    abandonLaunch();
    show({ ...entry, lineage });
    address({ kind: "run", id: entry.card.run_id });
  }
  function launch(next: StudioTarget, then?: (payload: CrystalBoxPayload) => void): void {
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
          then?.(payload);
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
    setHistory({ ...history, index });
    address({ kind: "run", id: entry.card.run_id });
  }
  /** Opens a run of the ledger, from the page's own history when it is still there. */
  function openRun(runId: string, payload?: CrystalBoxPayload): void {
    const index = history.entries.findLastIndex((entry) => entry.card.run_id === runId);
    if (index >= 0) go(index);
    else if (payload) record({ card: payload, pins: null });
    else start({ kind: "run", id: runId });
  }

  /** Gives the canvas to a conversation, or to a new one. */
  function readBrief(id: string | undefined): void {
    abandonLaunch();
    onSearchChange(() => (id ? { session: id } : {}));
  }
  /** Puts a card at the center of the next message. */
  function askAbout(payload: CrystalBoxPayload, draft?: string): void {
    copilot.attachHandoff(agentHandoff(payload));
    if (draft !== undefined) copilot.setDraft(draft);
    copilot.focusComposer();
  }

  // An address the page did not write itself (a link, the launcher of another page, the browser's
  // history) names a target to open.
  const followAddress = useRef<(key: string | null, ready: boolean) => void>(() => {});
  followAddress.current = (key, ready) => {
    if (!target) shown.current = null;
    if (!target || key === shown.current) return;
    if (target.kind === "fork" && !ready) return;
    shown.current = key;
    if (target.kind === "fork") {
      launch(target, (payload) => {
        if (agentEnabled) askAbout(payload, FORK_PROMPT);
      });
      return;
    }
    if (target.kind !== "run") setTab("catalog");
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

  // The conversation is shared with every page. An address changed from outside decides which one is
  // open, unless it only names a card; otherwise the address follows the conversation.
  const lastAddressed = useRef<string>(undefined);
  /** The conversation the page itself last put in its address, or found there. */
  const addressed = useRef<string>(undefined);
  const syncSession = useRef(() => {});
  syncSession.current = () => {
    const moved = lastAddressed.current !== search.session;
    lastAddressed.current = search.session;
    if (moved && search.session !== addressed.current && (search.session || !target)) {
      addressed.current = search.session;
      if (search.session) setTab("work");
      if (search.session !== sessionId) selectSession(search.session);
    } else if (agentEnabled && search.session !== sessionId) {
      addressed.current = sessionId;
      onSearchChange((prev) => ({ ...prev, session: sessionId }));
    }
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: 地址与会话的变化就是对齐的时机
  useEffect(() => syncSession.current(), [search.session, sessionId, agentEnabled]);

  // Asking for the composer, from the shortcut or from a card, brings the brief back.
  const followFocus = useRef(() => {});
  followFocus.current = () => {
    if (inspecting) readBrief(sessionId);
  };
  const focused = useRef(focusKey);
  useEffect(() => {
    if (focused.current === focusKey) return;
    focused.current = focusKey;
    followFocus.current();
  }, [focusKey]);

  const actions = useRef({ openRun, onNavigate });
  actions.current = { openRun, onNavigate };
  const { mutateAsync: tune } = useRerunCardMutation();
  const host = useMemo<BriefHost>(
    () => ({
      inspect: (runId, payload) => actions.current.openRun(runId, payload),
      navigate: (href) => actions.current.onNavigate(href),
      rerun: (followup) =>
        tune({ input: followupEdit(followup) }).then(
          (next) => actions.current.openRun(next.run_id, next),
          (reason: unknown) => toastMutationFailure("重算失败", reason),
        ),
    }),
    [tune],
  );
  const ledger = useMemo(
    () => studioLedger(history.entries, evidenceLedger(turns)),
    [history.entries, turns],
  );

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
  const startView = (id: string) => start({ kind: "view", id });

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 bg-app-background p-3 lg:flex-row lg:p-5">
      <aside
        className={cn(
          "flex shrink-0 flex-col overflow-hidden rounded-xl border border-trans-10 bg-surface-primary lg:h-full lg:w-80",
          // Above the canvas on a narrow screen, where a brief needs the height more than its index.
          agentEnabled && tab === "work" ? "max-lg:h-56" : "max-lg:h-96",
        )}
      >
        {context.isPending ? (
          <LoadingMark className="py-16" />
        ) : (
          <StudioRail
            catalog={
              <QuickLauncher
                onComposeMetrics={(ids) =>
                  start(ids.length === 1 ? { kind: "unit", id: ids[0]! } : { kind: "metrics", ids })
                }
                onRun={(id) => start({ kind: "unit", id })}
                onRunArtifact={(id) => start({ kind: "artifact", id })}
                onRunView={startView}
                runningId={launchingId}
              />
            }
            current={inspecting ? card?.run_id : undefined}
            ledger={ledger}
            onOpenRun={(runId) => openRun(runId)}
            onOpenSession={readBrief}
            onTab={setTab}
            tab={tab}
          />
        )}
      </aside>

      {context.isPending ? (
        <LoadingMark className="py-24" />
      ) : !inspecting ? (
        <BriefFocus
          cardTitle={card?.title}
          host={host}
          onInspect={() => go(history.index)}
          onRunView={startView}
        />
      ) : (
        <section
          aria-label="探索结果"
          className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto"
        >
          {current || agentEnabled ? (
            <div className="flex flex-wrap items-center gap-1 text-xs text-secondary">
              {agentEnabled ? (
                <Button onClick={() => readBrief(sessionId)} size="xs" variant="secondary">
                  <MessageSquareTextIcon aria-hidden="true" />
                  {sessionId ? "返回简报" : "AI 对话"}
                </Button>
              ) : null}
              {current ? (
                <>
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
                      label: [i + 1, entry.card.title, entry.card.meta.clock_points.at(-1)].join(
                        " · ",
                      ),
                    }))}
                    value={String(history.index)}
                  />
                  {current.pins ? (
                    <span className="ml-auto">
                      <PinsLine card={current.card} pins={current.pins} />
                    </span>
                  ) : null}
                </>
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
              onAskAgent={() =>
                agentEnabled
                  ? askAbout(current.card)
                  : toastManager.add({
                      type: "info",
                      title: "未配置内置 AI 助手，无法在探索页内追问",
                    })
              }
              onCrystallize={
                isAdmin && certifiable(current.card) ? () => setDialog("crystallize") : undefined
              }
              onPayloadChange={(next) =>
                record({ card: next, pins: current.pins }, current.lineage)
              }
              onPinToBoard={() => setDialog("board")}
              onSaveView={() => setDialog("save")}
              payload={current.card}
            />
          ) : !open.isPending ? (
            <section className="flex flex-col gap-4 rounded-xl border border-trans-10 bg-surface-primary p-5">
              <p className="flex items-start gap-3 text-secondary text-xs leading-5">
                <SparklesIcon aria-hidden="true" className="size-5 shrink-0" />
                选择官方视图，或在目录中勾选多个指标组合分析。
              </p>
              <OfficialViewGrid onRun={startView} />
            </section>
          ) : null}
        </section>
      )}
      {card ? (
        <>
          <SaveArtifactDialog
            onOpenChange={(next) => setDialog(next ? "save" : null)}
            open={dialog === "save"}
            payload={card}
          />
          <PinToBoardDialog
            onOpenBoard={(id) => onNavigate(`/boards/${encodeURIComponent(id)}`)}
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
                      askAbout(card, crystallizeAssistPrompt(card));
                      toastManager.add({
                        type: "info",
                        title: "已填入 AI 对话，点击发送即可生成起草建议",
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
    </div>
  );
}
