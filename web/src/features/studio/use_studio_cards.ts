import type { CrystalBoxPayload } from "@pa/kernel/protocol";
import type { ResolvedPins } from "@pa/server/console-protocol";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { createRequestCoordinator } from "#/lib/request_coordinator";
import { orgDirectoryQueryOptions, useOpenCardMutation } from "#/queries";
import {
  cardLaunch,
  inheritableOrgScope,
  type StudioSearch,
  type StudioTarget,
  studioTarget,
  targetKey,
  targetSearch,
} from "./studio_model";

/** One card Studio has shown. Cards edited from one another share a `lineage`. */
type Entry = {
  card: CrystalBoxPayload;
  pins: ResolvedPins | null;
  lineage: number;
  at: number;
};

const HISTORY_LIMIT = 30;

/**
 * The cards of the page: its history, the launch in flight and the address that names the card on
 * screen. An address changed from outside opens what it names.
 */
export function useStudioCards({
  search,
  onSearchChange,
  ready,
  onForked,
}: {
  search: StudioSearch;
  onSearchChange: (update: (current: StudioSearch) => StudioSearch) => void;
  /** Whether it is known if there is an agent to hand a forked card to. */
  ready: boolean;
  onForked: (payload: CrystalBoxPayload) => void;
}) {
  const orgDirectory = useQuery(orgDirectoryQueryOptions);
  const open = useOpenCardMutation();
  const [launches] = useState(createRequestCoordinator);
  // The page is its history: the card on screen is the entry at `index`.
  const [history, setHistory] = useState<{ entries: Entry[]; index: number }>({
    entries: [],
    index: -1,
  });
  const current = history.entries[history.index];
  const lineages = useRef(0);
  /** Key of the target on screen, so that the page's own address changes launch nothing. */
  const shown = useRef<string | null>(null);
  const target = studioTarget(search);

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
    const org = inheritableOrgScope(current?.card.view_spec.org_scope, orgDirectory.data);
    open.mutate(
      { launch: cardLaunch(next, org), signal: handle.signal },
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

  // An address the page did not write itself (a link, the launcher of another page, the browser's
  // history) names a target to open.
  const followAddress = useRef<(key: string | null, ready: boolean) => void>(() => {});
  followAddress.current = (key, agentKnown) => {
    if (!target) shown.current = null;
    if (!target || key === shown.current) return;
    if (target.kind === "fork" && !agentKnown) return;
    shown.current = key;
    launch(target, target.kind === "fork" ? onForked : undefined);
  };
  const addressKey = target ? targetKey(target) : null;
  useEffect(() => followAddress.current(addressKey, ready), [addressKey, ready]);
  // Leaving the page abandons its launch and forgets the target, so that a remount opens it again.
  useEffect(
    () => () => {
      launches.invalidate();
      shown.current = null;
    },
    [launches],
  );

  return {
    /** Whether the address names a card, which then has the canvas. */
    addressed: target !== null,
    entries: history.entries,
    current,
    opening: open.isPending,
    /** Why the target of the address could not be shown. */
    failure: open.error,
    retry: () => target && launch(target),
    start,
    /** Shows the card an edit of the one on screen produced. */
    amend: (card: CrystalBoxPayload) =>
      current && record({ card, pins: current.pins }, current.lineage),
    /** Opens a run, from the page's own history when it is still there. */
    openRun: (runId: string, payload?: CrystalBoxPayload) => {
      const index = history.entries.findLastIndex((entry) => entry.card.run_id === runId);
      if (index >= 0) go(index);
      else if (payload) record({ card: payload, pins: null });
      else start({ kind: "run", id: runId });
    },
    back: history.index > 0 ? () => go(history.index - 1) : undefined,
    forward: history.index + 1 < history.entries.length ? () => go(history.index + 1) : undefined,
    /** Gives the canvas back to a conversation, or to none. */
    leave: (session: string | undefined) => {
      abandonLaunch();
      onSearchChange(() => (session ? { session } : {}));
    },
  };
}
