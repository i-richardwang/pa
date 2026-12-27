import type { CrystalAgentHandoff } from "@pa/kernel/protocol";
import type { CardVisit } from "@pa/result-view";
import type { AgentTurnView } from "@pa/server/console-protocol";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  createContext,
  type ReactElement,
  type ReactNode,
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  cancelAgentTurn,
  followAgentTurn,
  type MentionKind,
  startAgentTurn,
} from "#/lib/agent_stream";
import { errorText, normalizeAppError } from "#/lib/errors";
import { randomUuid } from "#/lib/uuid";
import { agentSessionQueryOptions, queryKeys } from "#/queries";
import { isGone } from "#/shared/PageFailure";
import { applyTurnEvent, beginLiveTurn, type LiveTurn, threadTurns } from "./live_turn";

export interface Mention {
  kind: MentionKind;
  id: string;
  title: string;
  /** Of a metric, the version meant; the current one without it. */
  version?: string;
}

/** Two versions of a metric are two things to ask about. */
export const mentionKey = ({ kind, id, version }: Mention): string =>
  [kind, id, version].filter((part) => part !== undefined).join(":");

/** What a message was composed with beside its text. */
interface Attached {
  handoff?: CrystalAgentHandoff;
  mentions?: readonly Mention[];
}

/** What the page on screen shows, by handle; the server reads it again under the caller's grant. */
export interface PageContext {
  label: string;
  board_id?: string;
  unit_id?: string;
  /** The version on screen, where the page is about one of its own. */
  unit_version?: string;
  run_id?: string;
}

/** A specific version and the latest version are distinct references. */
export function mentionsPage(mention: Mention, page: PageContext | undefined): boolean {
  return (
    mention.kind === "metric" &&
    mention.id === page?.unit_id &&
    mention.version === page.unit_version
  );
}

/** What the server accepts in one message. */
export const MAX_MENTIONS = 10;

const UNREACHABLE = "AI 助手暂时不可用，请稍后重试";

export interface AgentCopilot {
  /** Whether this deployment has a built-in agent at all. */
  enabled: boolean;
  open: boolean;
  openCopilot: () => void;
  closeCopilot: () => void;
  toggleCopilot: () => void;

  sessionId: string | undefined;
  selectSession: (id: string | undefined) => void;
  /** Leaves a conversation that is being deleted, along with the turn it runs. */
  forgetSession: (id: string) => void;
  /** The conversation on screen, the turn being followed included. */
  turns: AgentTurnView[];
  loading: boolean;
  /** A question on its way to the server. */
  asking: string | undefined;
  /** Text of the followed turn's step in progress. */
  tentative: string;
  /** Whether a turn runs, in whichever conversation; another one can start only after it. */
  isRunning: boolean;
  /** The conversation it runs in, once the server has answered. */
  runningSessionId: string | undefined;
  /** Whether it runs in the conversation on screen. */
  isRunningHere: boolean;
  failure: string | undefined;
  /** Why the conversation the address names could not be opened. */
  unopened: { error: unknown; retry: () => void } | undefined;
  /** Why the conversation may be neither read nor continued any more. */
  locked: string | undefined;
  /** Follows a turn again whose connection was lost for good. */
  reconnect: (() => void) | undefined;

  startTurn: (prompt: string) => void;
  /** Asks a question of the conversation again, about the card and objects it was asked about. */
  retryTurn: (question: string) => void;
  /** Sends the message being written, or `text` in its place, with all that is attached to it. */
  sendDraft: (text?: string) => void;
  cancelTurn: () => void;

  draft: string;
  setDraft: (draft: string) => void;
  mentions: readonly Mention[];
  addMention: (mention: Mention) => void;
  removeMention: (mention: Mention) => void;
  handoff: CrystalAgentHandoff | undefined;
  /** Puts a card at the center of the next message. */
  attachHandoff: (handoff: CrystalAgentHandoff | undefined) => void;
  page: PageContext | undefined;
  /** Whether the next message leaves the page out. */
  pageExcluded: boolean;
  excludePage: (excluded: boolean) => void;

  /** Changes whenever the composer should take the focus, also before one is on screen. */
  focusKey: number;
  focusComposer: () => void;
  /** Whether the focus is still to be taken; asking takes it. */
  claimFocus: () => boolean;
  /** One-shot `CardVisit` being handed off from the copilot drawer into Studio. */
  inspectVisit: CardVisit | undefined;
  /** Sets (or clears) the `CardVisit` to open when navigating into Studio. */
  stageInspectVisit: (visit: CardVisit | undefined) => void;
  /** Clears any staged `CardVisit` once Studio has mounted. */
  clearInspectVisit: () => void;
}

const CopilotContext = createContext<AgentCopilot | null>(null);
const PageRegistry = createContext<(page: PageContext | undefined) => void>(() => {});

export function useCardQuestion() {
  const copilot = use(CopilotContext);
  if (!copilot?.enabled) return undefined;
  return (card: CrystalAgentHandoff) => {
    copilot.attachHandoff(card);
    copilot.openCopilot();
  };
}

export function useAgentCopilot(): AgentCopilot {
  const copilot = use(CopilotContext);
  if (!copilot) throw new Error("useAgentCopilot must be used within AgentCopilotProvider");
  return copilot;
}

/** Names what the page shows to the agent for as long as it is on screen. */
export function useRegisterPageContext(page: PageContext | undefined): void {
  const register = use(PageRegistry);
  const { label, board_id, unit_id, unit_version, run_id } = page ?? {};
  useLayoutEffect(() => {
    if (label === undefined) return;
    register({ label, board_id, unit_id, unit_version, run_id });
    return () => register(undefined);
  }, [register, label, board_id, unit_id, unit_version, run_id]);
}

const samePage = (a?: PageContext, b?: PageContext) =>
  a?.board_id === b?.board_id &&
  a?.unit_id === b?.unit_id &&
  a?.unit_version === b?.unit_version &&
  a?.run_id === b?.run_id;

/**
 * Owns the conversation with the built-in agent above every page: the turn being followed, the
 * message being written and the handles of the page on screen. Pages come and go; the turn stays.
 */
export function AgentCopilotProvider({
  enabled,
  children,
}: {
  enabled: boolean;
  children: ReactNode;
}): ReactElement {
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [sessionId, setSessionId] = useState<string>();
  const [live, setLive] = useState<LiveTurn>();
  const [asking, setAsking] = useState<{ question: string; sessionId: string | undefined }>();
  const [failure, setFailure] = useState<string>();
  /** A turn whose connection was given up on; it is not followed again unasked. */
  const [lostTurn, setLostTurn] = useState<{ sessionId: string; turnId: number }>();

  const [draft, setDraft] = useState("");
  const [mentions, setMentions] = useState<readonly Mention[]>([]);
  const [handoff, setHandoff] = useState<CrystalAgentHandoff>();
  const [inspectVisit, setInspectVisit] = useState<CardVisit>();
  const [page, setPage] = useState<PageContext>();
  const [excludedPage, setExcludedPage] = useState<PageContext>();
  const [focusKey, setFocusKey] = useState(0);

  const subscription = useRef<AbortController>(undefined);
  /** In-memory handles for retrying the last submitted question. */
  const asked = useRef<{ sessionId: string; question: string; attached: Attached }>(undefined);
  const selected = useRef(sessionId);
  selected.current = sessionId;
  useEffect(() => () => subscription.current?.abort(), []);

  const session = useQuery({
    ...agentSessionQueryOptions(sessionId ?? ""),
    enabled: enabled && sessionId !== undefined,
  });

  const refresh = useCallback(
    (id: string) => {
      void client.invalidateQueries({ queryKey: queryKeys.agentSessions.list });
      void client.invalidateQueries({ queryKey: queryKeys.agentSessions.detail(id) });
    },
    [client],
  );

  const follow = useCallback(
    (begun: LiveTurn) => {
      subscription.current?.abort();
      const controller = new AbortController();
      subscription.current = controller;
      const { signal } = controller;
      const { id } = begun.turn;
      setLive(begun);
      void followAgentTurn(id, {
        signal,
        onEvent: (event) =>
          setLive((current) =>
            current?.turn.id === id ? applyTurnEvent(current, event) : current,
          ),
      })
        .catch((error: unknown) => {
          if (signal.aborted) return;
          setLive(undefined);
          setLostTurn({ sessionId: begun.sessionId, turnId: id });
          if (selected.current === begun.sessionId) setFailure(errorText(error) ?? UNREACHABLE);
        })
        .finally(() => {
          if (!signal.aborted) refresh(begun.sessionId);
        });
    },
    [refresh],
  );

  // A conversation opened while its turn still runs picks the turn up from the start.
  const activeSession = session.error || session.data?.locked ? undefined : session.data;
  const last = activeSession?.turns.at(-1);
  const resumable =
    last?.status === "running" && last.id !== live?.turn.id && last.id !== lostTurn?.turnId
      ? last.id
      : undefined;
  useEffect(() => {
    if (resumable !== undefined && sessionId)
      follow(beginLiveTurn({ session_id: sessionId, turn_id: resumable }, ""));
  }, [resumable, sessionId, follow]);

  const locked = session.error
    ? undefined
    : session.data?.locked
      ? (session.data.locked_reason ?? "对话已锁定")
      : undefined;
  const isRunning = asking !== undefined || live?.turn.status === "running";
  const excluded = page !== undefined && samePage(page, excludedPage);

  async function start(prompt: string, attached: Attached = {}): Promise<boolean> {
    const message = prompt.trim();
    if (!message || isRunning || locked || !enabled) return false;
    const { handoff: card, mentions: named = [] } = attached;
    const includePage = !excluded && !named.some((mention) => mentionsPage(mention, page));
    const { label: _, ...handles } = (includePage && page) || { label: "" };
    const context = {
      ...handles,
      ...(named.length > 0 && { mentions: named.map(({ title: _, ...ref }) => ref) }),
    };
    setFailure(undefined);
    setLostTurn(undefined);
    setAsking({ question: message, sessionId });
    try {
      const receipt = await startAgentTurn({
        ...(sessionId && !isGone(session.error) && { session_id: sessionId }),
        message,
        idempotency_key: randomUuid(),
        ...(card && { handoff: { run_id: card.run_id } }),
        ...(Object.values(context).some((v) => v !== undefined) && { context }),
      });
      asked.current = { sessionId: receipt.session_id, question: message, attached };
      if (selected.current === sessionId) setSessionId(receipt.session_id);
      follow(beginLiveTurn(receipt, message));
      refresh(receipt.session_id);
      return true;
    } catch (error) {
      setFailure(errorText(error) ?? UNREACHABLE);
      // The conversation may be busy with a turn started elsewhere, which can then be followed.
      if (sessionId) refresh(sessionId);
      return false;
    } finally {
      setAsking(undefined);
    }
  }

  async function sendDraft(suggestion?: string): Promise<void> {
    const written = suggestion ?? draft;
    if (!written.trim() || isRunning || locked) return;
    if (suggestion === undefined) setDraft("");
    if (await start(written, { handoff, mentions })) {
      // While the receipt travels, new references can already belong to the next message.
      setHandoff((current) => (current === handoff ? undefined : current));
      setMentions((current) => current.filter((item) => !mentions.includes(item)));
    } else setDraft((current) => current || written);
  }

  const selectSession = useCallback((id: string | undefined) => {
    setSessionId(id);
    setFailure(undefined);
    setLostTurn(undefined);
  }, []);
  const focusWanted = useRef(false);
  const focusComposer = useCallback(() => {
    focusWanted.current = true;
    setFocusKey((key) => key + 1);
  }, []);
  const openCopilot = useCallback(() => {
    setOpen(true);
    focusComposer();
  }, [focusComposer]);

  const here = live !== undefined && live.sessionId === sessionId;
  const authRefused =
    session.error !== null &&
    (normalizeAppError(session.error).status === 401 ||
      normalizeAppError(session.error).status === 403);
  const blocked = Boolean(locked || authRefused);
  const superseded =
    here &&
    live.turn.status !== "running" &&
    !session.error &&
    session.data?.id === sessionId &&
    session.data.turns.some((t) => t.id === live.turn.id && t.status !== "running");
  useEffect(() => {
    if (!here || (!blocked && !superseded)) return;
    if (blocked) {
      subscription.current?.abort();
      subscription.current = undefined;
    }
    setLive(undefined);
  }, [blocked, superseded, here]);
  const stored = activeSession?.turns;
  const turns = useMemo(
    () => (blocked ? [] : threadTurns(stored ?? [], here && !superseded ? live : undefined)),
    [blocked, stored, here, superseded, live],
  );

  const copilot: AgentCopilot = {
    enabled,
    open,
    openCopilot,
    closeCopilot: useCallback(() => setOpen(false), []),
    toggleCopilot: () => (open ? setOpen(false) : openCopilot()),
    sessionId,
    selectSession,
    forgetSession: (id) => {
      if (live?.sessionId === id) {
        subscription.current?.abort();
        setLive(undefined);
      }
      if (sessionId === id) selectSession(undefined);
    },
    turns,
    loading: session.isLoading && turns.length === 0,
    asking: asking?.sessionId === sessionId ? asking?.question : undefined,
    // The completion event precedes the snapshot. Keep the visible text through that gap
    // without promoting it to a stored answer, or showing it after access has been withdrawn.
    tentative:
      here &&
      !blocked &&
      !superseded &&
      turns.at(-1)?.id === live.turn.id &&
      (live.turn.status === "running" || (live.turn.status === "completed" && !live.turn.content))
        ? live.tentative
        : "",
    isRunning,
    runningSessionId: live?.turn.status === "running" ? live.sessionId : undefined,
    isRunningHere: asking ? asking.sessionId === sessionId : here && isRunning,
    failure,
    locked,
    unopened:
      session.error && turns.length === 0
        ? { error: session.error, retry: () => void session.refetch() }
        : undefined,
    reconnect:
      lostTurn?.sessionId !== sessionId || sessionId === undefined
        ? undefined
        : () => {
            setFailure(undefined);
            setLostTurn(undefined);
            refresh(sessionId);
          },
    startTurn: (prompt) => void start(prompt),
    retryTurn: (question) => {
      const last = asked.current;
      const same = last?.sessionId === sessionId && last?.question === question;
      void start(question, same ? last?.attached : undefined);
    },
    sendDraft: (text) => void sendDraft(text),
    cancelTurn: () => {
      if (live?.turn.status !== "running") return;
      cancelAgentTurn(live.turn.id).catch((error: unknown) =>
        setFailure(errorText(error) ?? UNREACHABLE),
      );
    },
    draft,
    setDraft,
    mentions,
    addMention: (mention) =>
      setMentions((current) =>
        current.length >= MAX_MENTIONS || current.some((m) => mentionKey(m) === mentionKey(mention))
          ? current
          : [...current, mention],
      ),
    removeMention: (mention) =>
      setMentions((current) => current.filter((m) => mentionKey(m) !== mentionKey(mention))),
    handoff,
    attachHandoff: setHandoff,
    page,
    pageExcluded: excluded,
    excludePage: (exclude) => setExcludedPage(exclude ? page : undefined),
    focusKey,
    focusComposer,
    claimFocus: useCallback(() => {
      const wanted = focusWanted.current;
      focusWanted.current = false;
      return wanted;
    }, []),
    inspectVisit,
    stageInspectVisit: setInspectVisit,
    clearInspectVisit: useCallback(() => setInspectVisit(undefined), []),
  };

  return (
    <PageRegistry value={setPage}>
      <CopilotContext value={copilot}>{children}</CopilotContext>
    </PageRegistry>
  );
}
