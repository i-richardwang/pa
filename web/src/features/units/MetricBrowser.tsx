import {
  type ComponentProps,
  type ReactElement,
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { AssetSheet } from "./AssetSheet";
import { ListTab } from "./list_kit";
import { pageKey, type UnitsNavigation } from "./units_model";

type Candidate = { id: string; title: string; version: string };

export function MetricBrowser({
  rows,
  navigation,
  children,
  ...list
}: Omit<ComponentProps<typeof ListTab>, "children" | "shown" | "reader" | "single" | "browsing"> & {
  rows: readonly Candidate[];
  navigation: UnitsNavigation;
  children: (current: string | undefined, read: (id: string) => void) => ReactNode;
}): ReactElement {
  const host = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(false);
  const [chosen, setChosen] = useState<string>();
  const [revision, setRevision] = useState(0);
  const entering = useRef(false);
  const opener = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWide(entry.contentRect.width >= 800);
    });
    observer.observe(host.current!);
    return () => observer.disconnect();
  }, []);

  const { linked } = list.frame;
  const selected = rows.find((row) => row.id === (linked?.id ?? chosen));
  const candidate = linked
    ? selected && { ...selected, version: linked.version ?? selected.version }
    : (selected ?? (wide ? rows[0] : undefined));
  const current = list.query.error || list.query.isPending ? undefined : candidate;
  const root = current && {
    kind: "metric" as const,
    id: current.id,
    title: current.title,
    version: current.version,
  };
  function read(id: string) {
    linked?.close();
    entering.current = true;
    setChosen(id);
    // Selecting the same candidate again also returns from any reference being read.
    setRevision((value) => value + 1);
  }
  function back() {
    linked?.close();
    opener.current =
      host.current?.querySelector<HTMLButtonElement>(
        "[data-slot=row-title] button[aria-current=true]",
      ) ?? null;
    if (wide) {
      opener.current?.focus();
      opener.current = null;
    } else setChosen(undefined);
  }
  useLayoutEffect(() => {
    if (entering.current && revision) {
      entering.current = false;
      host.current
        ?.querySelector<HTMLElement>("[data-slot=metric-reader]")
        ?.focus({ preventScroll: true });
    }
    if (!chosen && !linked?.id && opener.current) {
      opener.current.focus({ preventScroll: true });
      opener.current = null;
    }
  }, [chosen, revision, linked?.id]);
  return (
    <div ref={host} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <ListTab
        {...list}
        browsing
        shown={rows.length}
        single={!!root && !wide}
        reader={
          root ? (
            <AssetSheet
              key={`${pageKey(root)}:${revision}`}
              inline={wide ? "split" : "single"}
              onRead={() => {
                if (!linked) setChosen(root.id);
              }}
              close={back}
              navigation={navigation}
              root={root}
            />
          ) : undefined
        }
      >
        {children(current?.id, read)}
      </ListTab>
    </div>
  );
}
