import { type HistoryState, useRouterState } from "@tanstack/react-router";
import {
  createContext,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";

declare module "@tanstack/react-router" {
  interface HistoryState {
    /** Only opaque visit keys travel with the route. Search text stays in this signed-in shell. */
    sourceVisit?: string;
    restoreVisit?: string;
  }
}

/** Even replace() allocates a history key. Only routes continuing the same task copy its fields. */
export function continueVisit({ __TSR_key }: { __TSR_key?: string }): HistoryState {
  return { restoreVisit: __TSR_key };
}

type Visit = {
  fields: Map<string, unknown>;
  origin: Pick<HistoryState, "exploreOrigin" | "exploreTab" | "sourceVisit">;
};
const CurrentVisit = createContext<Visit | undefined>(undefined);
const Visits = createContext<ReadonlyMap<string, Visit> | undefined>(undefined);

export function VisitHistory({ children }: { children: ReactNode }) {
  const state = useRouterState({
    select: ({ matches, location, resolvedLocation }) => {
      // The outlet can switch while a loader is still pending. Follow the rendered match.
      const path = matches.at(-1)?.pathname.replace(/\/$/, "");
      return resolvedLocation && path !== location.pathname.replace(/\/$/, "")
        ? resolvedLocation.state
        : location.state;
    },
  });
  return <VisitScope state={state}>{children}</VisitScope>;
}

/** A return copies the fields of its source, so browser Back can still restore the earlier visit. */
export function VisitScope({
  children,
  state,
}: {
  children: ReactNode;
  state: HistoryState & { __TSR_key?: string };
}) {
  const [visits] = useState(() => new Map<string, Visit>());
  const { __TSR_key: key, restoreVisit, exploreOrigin, exploreTab, sourceVisit } = state;
  const current = useMemo(() => {
    if (!key) return;
    return (
      visits.get(key) ?? {
        fields: new Map(restoreVisit ? visits.get(restoreVisit)?.fields : undefined),
        origin: { exploreOrigin, exploreTab, sourceVisit },
      }
    );
  }, [key, restoreVisit, visits, exploreOrigin, exploreTab, sourceVisit]);

  useLayoutEffect(() => {
    if (!key || !current) return;
    visits.delete(key);
    visits.set(key, current);
    const oldest = visits.keys().next().value;
    if (visits.size > 64 && oldest) visits.delete(oldest);
  }, [visits, key, current]);
  return (
    <Visits value={visits}>
      <CurrentVisit value={current}>{children}</CurrentVisit>
    </Visits>
  );
}

/** Keep each previous destination's own way back without nesting browser history objects. */
export function useReturnVisit(sourceVisit?: string) {
  const visits = useContext(Visits);
  return sourceVisit ? visits?.get(sourceVisit)?.origin : undefined;
}

/** Opt in only reading and list position, never drafts, server results or active overlays. */
export function useVisitState<T>(field: string, initial: T) {
  const visit = useContext(CurrentVisit);
  const read = () => (visit?.fields.has(field) ? (visit.fields.get(field) as T) : initial);
  const state = useState<T>(read);
  const [value, setValue] = state;
  // The same mounted list may move between history entries. Restore before writing to it.
  const [previous, setPrevious] = useState(visit);
  if (visit !== previous) {
    setPrevious(visit);
    setValue(read);
  }
  useLayoutEffect(() => {
    visit?.fields.set(field, value);
  }, [visit, field, value]);
  return state;
}

/** ListScrollBody saves its final offset on unmount, including after the visit has changed. */
export function useVisitBookmark(name: string) {
  const visit = useContext(CurrentVisit);
  const field = `scroll.${name}`;
  type Bookmark = { current: { key?: string; top: number } | null };
  const bookmark = useMemo<Bookmark>(() => {
    const saved = visit?.fields.get(field) as Bookmark | undefined;
    return { current: saved?.current ?? null };
  }, [visit, field]);
  useLayoutEffect(() => {
    visit?.fields.set(field, bookmark);
  }, [visit, field, bookmark]);
  return bookmark;
}
