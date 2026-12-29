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
  type AgentTurnRequest,
  startAgentTurn,
} from "#/lib/agent_stream";
import { errorText, normalizeAppError } from "#/lib/errors";
import { randomUuid } from "#/lib/uuid";
import { agentSessionQueryOptions, boardQueryOptions, queryKeys, refreshBoard } from "#/queries";
import { applyTurnEvent, beginLiveTurn, type LiveTurn, threadTurns } from "./live_turn";

export interface Mention {
  kind: MentionKind | "card";
  id: string;
  title: string;
  detail?: string;
  /** Of a metric, the version meant; the current one without it. */
  version?: string;
}

/** Two versions of a metric are two things to ask about. */
export const mentionKey = ({ kind, id, version }: Mention): string =>
  [kind, id, version].filter((part) => part !== undefined).join(":");

/** What the page on screen shows, by handle; the server reads it again under the caller's grant. */
export interface PageContext {
  /** Only set while the current board has local changes or a write in flight. */
  saveDraft?: () => Promise<boolean>;
  source?: symbol;
  detail?: string;
  label: string;
  board_id?: string;
  editRevision?: number;
  unit_id?: string;
  /** The version on screen, where the page is about one of its own. */
  unit_version?: string;
  run_id?: string;
}

export function pageReference(page?: PageContext): Mention | undefined {
  if (!page) return;
  const title = page.label;
  if (page.run_id)
    return { kind: "card", id: page.run_id, title, ...(page.detail && { detail: page.detail }) };
  if (page.unit_id) return { kind: "metric", id: page.unit_id, version: page.unit_version, title };
  if (page.board_id) return { kind: "board", id: page.board_id, title };
}

interface Draft {
  autoSource?: symbol;
  text: string;
  mentions: readonly Mention[];
  removed: readonly string[];
  failure?: string;
  submitted?: Readonly<Pick<AgentTurnRequest, "message" | "context"> & { turnId: number }>;
}
const EMPTY: Draft = { text: "", mentions: [], removed: [] };
function attach(draft: Draft, mention: Mention): Draft {
  const key = mentionKey(mention);
  if (draft.mentions.length >= MAX_MENTIONS || draft.mentions.some((m) => mentionKey(m) === key))
    return draft;
  return {
    ...draft,
    autoSource: undefined,
    mentions: [...draft.mentions, mention],
    removed: draft.removed.filter((k) => k !== key),
  };
}
function snapshot(refs: readonly Mention[]): AgentTurnRequest["context"] {
  if (!refs.length) return;
  const cards = refs.flatMap((m) => (m.kind === "card" ? [m.id] : []));
  const mentions = refs.flatMap(({ kind, id, version }) =>
    kind === "card" ? [] : [{ kind, id, ...(version && { version }) }],
  );
  return { ...(cards.length && { cards }), ...(mentions.length && { mentions }) };
}

const NEW_KEY = "new";
interface Slot {
  key: string;
  sessionId?: string;
  /** Distinguishes an explicit fresh new chat from an earlier in-flight first turn. */
  seq: number;
}
const slotFor = (sessionId: string | undefined, seq: number): Slot => ({
  key: sessionId ?? NEW_KEY,
  sessionId,
  seq: sessionId ? 0 : seq,
});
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
  /** Stable identifier of the active conversation or new-chat draft slot. */
  slotKey: string;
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
  retryTurn: (() => void) | undefined;
  /** Sends the message being written, or `text` in its place, with all that is attached to it. */
  sendDraft: (text?: string, edit?: Mention) => void;
  cancelTurn: () => void;

  draft: string;
  setDraft: (draft: string) => void;
  mentions: readonly Mention[];
  addMention: (mention: Mention) => void;
  removeMention: (mention: Mention) => void;
  page: PageContext | undefined;
  showSidebar: (open: boolean) => void;
  /** Changes whenever the composer should take the focus, also before one is on screen. */
  focusKey: number;
  focusComposer: () => void;
  /** Whether the focus is still to be taken; asking takes it. */
  claimFocus: () => boolean;
}

const CopilotContext = createContext<AgentCopilot | null>(null);
const PageRegistry = createContext<(page: PageContext | undefined) => void>(() => {});

export function useOpenCopilot() {
  const copilot = use(CopilotContext);
  return copilot?.enabled ? copilot.openCopilot : undefined;
}

export function useCardQuestion() {
  const copilot = use(CopilotContext);
  if (!copilot?.enabled) return undefined;
  return ({ run_id: id, title }: { run_id: string; title: string }) => {
    copilot.addMention({ kind: "card", id, title });
    copilot.showSidebar(true);
    copilot.focusComposer();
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
  const {
    label,
    board_id,
    unit_id,
    unit_version,
    run_id,
    source,
    detail,
    editRevision,
    saveDraft,
  } = page ?? {};
  useLayoutEffect(() => {
    if (label === undefined) return;
    register({
      label,
      board_id,
      unit_id,
      unit_version,
      run_id,
      source,
      detail,
      editRevision,
      saveDraft,
    });
    return () => register(undefined);
  }, [
    register,
    label,
    board_id,
    unit_id,
    unit_version,
    run_id,
    source,
    detail,
    editRevision,
    saveDraft,
  ]);
}

export function AgentCopilotProvider({
  enabled,
  chatId,
  expandSlot,
  onChatChange,
  children,
}: {
  enabled: boolean;
  /** Undefined outside chat, null at the new conversation address. */
  chatId?: string | null;
  /** Committed expand intent from history state, used if a new chat resolved mid-navigation. */
  expandSlot?: { token: number; slotKey?: string };
  onChatChange?: (id: string | undefined, replace: boolean, fromId?: string) => void;
  children: ReactNode;
}): ReactElement {
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const newSeq = useRef(1);
  const promoted = useRef<{ slotKey: string; sessionId: string }>(undefined);
  const handledExpand = useRef(new Set<number>());
  const pendingRedirect = useRef<string>(undefined);
  const [address, setAddress] = useState(chatId);
  const [slot, setSlot] = useState<Slot>(() => slotFor(chatId ?? undefined, newSeq.current));
  if (address !== chatId) {
    setAddress(chatId);
    const expanded =
      chatId === null &&
      expandSlot !== undefined &&
      !handledExpand.current.has(expandSlot.token) &&
      expandSlot.slotKey !== undefined &&
      promoted.current?.slotKey === expandSlot.slotKey &&
      slot.sessionId === promoted.current.sessionId;
    if (expanded) {
      handledExpand.current.add(expandSlot.token);
      pendingRedirect.current = slot.sessionId;
    } else if (chatId !== undefined && slot.sessionId !== (chatId ?? undefined)) {
      setSlot(slotFor(chatId ?? undefined, newSeq.current));
    }
  }
  const { key, sessionId } = slot;
  const slotKey = sessionId ?? `${NEW_KEY}:${slot.seq}`;
  const [live, setLive] = useState<LiveTurn>();
  const [asking, setAsking] = useState<{
    token: number;
    question: string;
    key: string;
    seq: number;
  }>();
  const [lostTurn, setLostTurn] = useState<{ sessionId: string; turnId: number }>();
  const [drafts, setDrafts] = useState(() => new Map<string, Draft>());
  const draft = drafts.get(key) ?? EMPTY;
  const [page, setPage] = useState<PageContext>();
  const update = useCallback((id: string, change: (d: Draft) => Draft) => {
    setDrafts((all) => {
      const prev = all.get(id) ?? EMPTY;
      const next = change(prev);
      return prev === next ? all : new Map(all).set(id, next);
    });
  }, []);
  // Only an untouched, automatically attached reference follows an in-place edit.
  useLayoutEffect(() => {
    const ref = pageReference(page);
    if (!page?.source || !ref || !open || asking) return;
    update(key, (d) =>
      d.autoSource === page.source &&
      !d.text &&
      d.mentions.length === 1 &&
      d.mentions[0]?.id !== ref.id &&
      !d.removed.includes(mentionKey(ref))
        ? { ...d, mentions: [ref] }
        : d,
    );
  }, [page, open, asking, key, update]);
  const setFailure = useCallback(
    (id: string, failure?: string) => update(id, (d) => ({ ...d, failure })),
    [update],
  );
  const [focusKey, setFocusKey] = useState(0);

  const alive = useRef(true);
  const forgotten = useRef(new Set<string>());
  const sendToken = useRef(0);
  const subscription = useRef<AbortController>(undefined);
  const selected = useRef({ slot, chatId, onChatChange, asking });
  useLayoutEffect(() => {
    selected.current = { slot, chatId, onChatChange, asking };
    const id = pendingRedirect.current;
    if (id) {
      pendingRedirect.current = undefined;
      onChatChange?.(id, true);
    }
  }, [slot, chatId, onChatChange, asking]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      subscription.current?.abort();
    };
  }, []);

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
      const refreshed = new Set<string>();
      void followAgentTurn(id, {
        signal,
        onEvent: (event) => {
          const proposals =
            event.type === "proposal"
              ? [event.proposal]
              : event.type === "snapshot"
                ? event.turn.proposals
                : undefined;
          for (const p of proposals ?? []) {
            if (p.status !== "executed" || !p.result?.board_id || refreshed.has(p.id)) continue;
            refreshed.add(p.id);
            void refreshBoard(client, p.result.board_id);
          }
          setLive((current) =>
            current?.turn.id === id ? applyTurnEvent(current, event) : current,
          );
        },
      })
        .catch((error: unknown) => {
          if (signal.aborted) return;
          setLive(undefined);
          setLostTurn({ sessionId: begun.sessionId, turnId: id });
          setFailure(begun.sessionId, errorText(error) ?? UNREACHABLE);
        })
        .finally(() => {
          if (!signal.aborted) refresh(begun.sessionId);
        });
    },
    [client, refresh, setFailure],
  );

  // A conversation opened while its turn still runs picks the turn up from the start.
  const activeSession = session.error || session.data?.locked ? undefined : session.data;
  const last = activeSession?.turns.at(-1);
  const resumable =
    !asking &&
    live?.turn.status !== "running" &&
    last?.status === "running" &&
    last.id !== live?.turn.id &&
    last.id !== lostTurn?.turnId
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
  const errorStatus = session.error !== null ? normalizeAppError(session.error).status : undefined;
  const terminalError = errorStatus === 401 || errorStatus === 403 || errorStatus === 404;
  const blocked = Boolean(locked || terminalError);
  const isRunning = asking !== undefined || live?.turn.status === "running";
  async function start(
    prompt: string,
    context?: AgentTurnRequest["context"],
    sent?: Draft,
    edit?: Mention,
  ): Promise<void> {
    const message = prompt.trim();
    if (!message || isRunning || blocked || !enabled) return;
    const startSlot = slot;
    const startKey = startSlot.key;
    const token = ++sendToken.current;
    setFailure(startKey);
    setLostTurn(undefined);
    setAsking({ token, question: message, key: startKey, seq: startSlot.seq });
    const request = { message, ...(context && { context }) };
    try {
      if (
        page?.saveDraft &&
        context?.mentions?.some((m) => m.kind === "board" && m.id === page.board_id) &&
        !(await page.saveDraft())
      )
        throw new Error("当前页的修改尚未保存，问题未发送。请先处理草稿。");
      if (!alive.current || (startKey === NEW_KEY && newSeq.current !== startSlot.seq)) return;
      // A retry, suggestion or history replay never inherits permission from a previous send.
      let direct_edit: AgentTurnRequest["direct_edit"];
      if (
        edit &&
        sent?.mentions.includes(edit) &&
        edit.kind === "board" &&
        edit.id === page?.board_id &&
        page.editRevision !== undefined
      ) {
        const revision = page.saveDraft
          ? client.getQueryData(boardQueryOptions(edit.id).queryKey)?.revision
          : page.editRevision;
        if (revision !== undefined) direct_edit = { board_id: edit.id, revision };
      }
      const receipt = await startAgentTurn({
        ...(direct_edit && { direct_edit }),
        ...(startSlot.sessionId && { session_id: startSlot.sessionId }),
        ...request,
        idempotency_key: randomUuid(),
      });
      const id = receipt.session_id;
      if (
        !alive.current ||
        forgotten.current.has(id) ||
        (startSlot.sessionId !== undefined && forgotten.current.has(startSlot.sessionId))
      )
        return;
      if (startKey === NEW_KEY)
        promoted.current = { slotKey: `${NEW_KEY}:${startSlot.seq}`, sessionId: id };
      setDrafts((all) => {
        const next = new Map(all);
        const sameNew = startKey === NEW_KEY && newSeq.current === startSlot.seq;
        const current = startKey !== NEW_KEY || sameNew ? (next.get(startKey) ?? EMPTY) : EMPTY;
        if (startKey === NEW_KEY && sameNew) next.delete(NEW_KEY);
        next.set(id, {
          ...current,
          submitted: { ...request, turnId: receipt.turn_id },
          mentions: sent
            ? current.mentions.filter((m) => m === edit || !sent.mentions.includes(m))
            : current.mentions,
        });
        return next;
      });
      const active = selected.current;
      const sameSlot =
        active.slot.key === startKey && (startKey !== NEW_KEY || active.slot.seq === startSlot.seq);
      if (sameSlot && startSlot.sessionId !== id) {
        setSlot(slotFor(id, newSeq.current));
        if (active.chatId === null) active.onChatChange?.(id, true);
      }
      follow(beginLiveTurn(receipt, message));
      refresh(id);
    } catch (error) {
      if (
        !alive.current ||
        (startSlot.sessionId !== undefined && forgotten.current.has(startSlot.sessionId))
      )
        return;
      if (startKey === NEW_KEY && newSeq.current !== startSlot.seq) return;
      update(startKey, (current) => ({
        ...current,
        failure: errorText(error) ?? UNREACHABLE,
        text: current.text || (sent ? prompt : ""),
      }));
      if (startSlot.sessionId) refresh(startSlot.sessionId);
    } finally {
      if (alive.current) setAsking((cur) => (cur?.token === token ? undefined : cur));
    }
  }

  function sendDraft(suggestion?: string, edit?: Mention) {
    const written = suggestion ?? draft.text;
    if (!written.trim() || isRunning || blocked || !enabled) return;
    if (suggestion === undefined) update(key, (d) => ({ ...d, text: "" }));
    void start(
      written,
      snapshot(draft.mentions),
      draft,
      suggestion === undefined ? edit : undefined,
    );
  }
  const selectSession = useCallback((id: string | undefined) => {
    const active = selected.current;
    if (id === undefined && active.slot.sessionId === undefined) {
      // Only detach an in-flight first turn. An idle new conversation owns the unsent draft.
      if (active.asking?.key !== NEW_KEY || active.asking.seq !== active.slot.seq) return;
      newSeq.current += 1;
      setSlot(slotFor(undefined, newSeq.current));
      return;
    }
    if (active.chatId !== undefined && (active.chatId ?? undefined) !== id)
      active.onChatChange?.(id, false);
    else setSlot(slotFor(id, newSeq.current));
  }, []);
  const focusWanted = useRef(false);
  const focusComposer = useCallback(() => {
    focusWanted.current = true;
    setFocusKey((key) => key + 1);
  }, []);
  function openCopilot() {
    const ref = pageReference(page);
    if (ref)
      update(key, (d) =>
        !d.text && !d.mentions.length && !d.removed.includes(mentionKey(ref))
          ? { ...attach(d, ref), autoSource: page?.source }
          : d,
      );
    setOpen(true);
    focusComposer();
  }

  const here = live !== undefined && live.sessionId === sessionId;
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

  const askingHere =
    asking !== undefined && asking.key === key && (key !== NEW_KEY || asking.seq === slot.seq);
  const { submitted } = draft;
  const copilot: AgentCopilot = {
    enabled,
    open,
    openCopilot,
    showSidebar: setOpen,
    closeCopilot: useCallback(() => setOpen(false), []),
    toggleCopilot: () => (open ? setOpen(false) : openCopilot()),
    sessionId,
    slotKey,
    selectSession,
    forgetSession: (id) => {
      forgotten.current.add(id);
      if (live?.sessionId === id) {
        subscription.current?.abort();
        setLive(undefined);
      }
      if (lostTurn?.sessionId === id) setLostTurn(undefined);
      setAsking((cur) => (cur?.key === id ? undefined : cur));
      setDrafts((all) => {
        if (!all.has(id)) return all;
        const next = new Map(all);
        next.delete(id);
        return next;
      });
      const active = selected.current;
      if (active.slot.sessionId === id) {
        if (active.chatId === id) active.onChatChange?.(undefined, true, id);
        else setSlot(slotFor(undefined, newSeq.current));
      }
    },
    turns,
    loading: session.isLoading && turns.length === 0,
    asking: askingHere ? asking.question : undefined,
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
    isRunningHere: asking ? askingHere : here && isRunning,
    failure: draft.failure,
    locked,
    unopened:
      session.error && turns.length === 0
        ? { error: session.error, retry: () => void session.refetch() }
        : undefined,
    reconnect:
      lostTurn?.sessionId !== sessionId || sessionId === undefined
        ? undefined
        : () => {
            setFailure(key);
            setLostTurn(undefined);
            refresh(sessionId);
          },
    startTurn: (prompt) => void start(prompt),
    retryTurn:
      submitted && submitted.turnId === turns.at(-1)?.id
        ? () => void start(submitted.message, submitted.context)
        : undefined,
    sendDraft,
    cancelTurn: () => {
      if (live?.turn.status !== "running") return;
      cancelAgentTurn(live.turn.id).catch((error: unknown) =>
        setFailure(key, errorText(error) ?? UNREACHABLE),
      );
    },
    draft: draft.text,
    setDraft: (text) => update(key, (d) => ({ ...d, text, autoSource: undefined })),
    mentions: draft.mentions,
    addMention: (mention) => update(key, (d) => attach(d, mention)),
    removeMention: (mention) =>
      update(key, (d) => ({
        ...d,
        mentions: d.mentions.filter((m) => mentionKey(m) !== mentionKey(mention)),
        removed: [...d.removed, mentionKey(mention)],
      })),
    page,
    focusKey,
    focusComposer,
    claimFocus: useCallback(() => {
      const wanted = focusWanted.current;
      focusWanted.current = false;
      return wanted;
    }, []),
  };

  return (
    <PageRegistry value={setPage}>
      <CopilotContext value={copilot}>{children}</CopilotContext>
    </PageRegistry>
  );
}
