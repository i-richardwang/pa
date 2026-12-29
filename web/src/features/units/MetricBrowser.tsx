import { useVisitState } from "#/shared/visit_history";
import {
  type ReactElement,
  type ReactNode,
  type Ref,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  ListControlSearch,
  ListCount,
  ListScrollBody,
  SplitLayout,
  useSplitLayout,
} from "#/ui/index";
import { useAgentCopilot } from "#/shared/agent/copilot_context";
import { AssetSheet } from "#/shared/assets/AssetSheet";
import { type ListContent, listState } from "#/shared/assets/list_kit";
import { pageKey, type UnitsNavigation } from "#/shared/assets/units_model";

type Candidate = { id: string; title: string; version: string };

// Opening the assistant on a referenced preview counts as reading it. Keep this subscription
// off the directory so typing in the composer doesn't re-render every row.
function PreviewReference({
  metric: { id, version },
  select,
}: {
  metric: Candidate;
  select: (id: string) => void;
}) {
  const { open, mentions } = useAgentCopilot();
  const wasOpen = useRef(open);
  useLayoutEffect(() => {
    const opening = open && !wasOpen.current;
    wasOpen.current = open;
    if (
      opening &&
      mentions.some((m) => m.kind === "metric" && m.id === id && m.version === version)
    )
      select(id);
  }, [open, mentions, id, version, select]);
  return null;
}

function MetricToolbar({
  inputRef,
  list,
  chip,
  shown,
  wide,
  searched,
}: {
  inputRef: React.RefObject<HTMLInputElement | null>;
  list: ListContent;
  chip?: ReactNode;
  shown: number;
  wide: boolean;
  searched: boolean;
}) {
  const { frame, query, narrowing, total, noun, filter, unit } = list;
  return (
    <div data-slot="catalog-tools" className={wide ? "px-1" : undefined}>
      <div className="flex items-center gap-1">
        <ListControlSearch
          inputRef={inputRef}
          searching={query.isPending}
          aria-label="搜索指标字典"
          onValueChange={frame.onKeyword}
          placeholder={
            narrowing?.active
              ? "在当前业务域搜索"
              : total && !query.error
                ? `搜索 ${total} 项${noun}`
                : `搜索${noun}`
          }
          value={frame.keyword}
        />
        {!query.error && filter}
      </div>
      {(searched || chip) && !query.error && !query.isPending && (
        <div className="mt-2 flex items-center justify-between text-caption">
          {chip}
          <ListCount shown={shown} total={total} unit={unit} />
        </div>
      )}
    </div>
  );
}

export function MetricBrowser({
  space,
  rows,
  catalog,
  navigation,
  chip,
  children,
  ...list
}: ListContent & {
  space: "certified" | "personal";
  rows: readonly Candidate[];
  catalog: readonly Candidate[] | undefined;
  navigation: UnitsNavigation;
  chip?: ReactNode;
  children: (
    current: string | undefined,
    read: (id: string) => void,
    opener: Ref<HTMLButtonElement>,
  ) => ReactNode;
}): ReactElement {
  const layout = useSplitLayout();
  const wide = !!layout.bounds;
  const [chosen, setChosen] = useVisitState<string | undefined>(
    `catalog.metric.${space}`,
    undefined,
  );
  const [revision, setRevision] = useState(0);
  const entering = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const activeRow = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLElement>(null);
  const reader = useRef<HTMLDivElement>(null);
  const { status, searched, showControls, resetKey } = listState(list, rows.length);
  const { linked } = list.frame;
  const target = linked?.id ?? chosen;
  const candidate = target ? catalog?.find((row) => row.id === target) : wide ? rows[0] : undefined;
  const current = list.query.isPending || list.query.error ? undefined : candidate;
  const outside = current && target && !rows.some((row) => row.id === target);
  const root = current && {
    kind: "metric" as const,
    id: current.id,
    title: current.title,
    version: linked?.version ?? current.version,
  };

  function read(id: string) {
    linked?.close();
    entering.current = true;
    setChosen(id);
    // Selecting the same candidate again also returns from any reference being read.
    setRevision((value) => value + 1);
  }
  function back() {
    const target = activeRow.current ?? inputRef.current;
    if (wide) target?.focus();
    else {
      linked?.close();
      opener.current = target ?? null;
      setChosen(undefined);
    }
  }
  useLayoutEffect(() => {
    if (entering.current && revision) {
      entering.current = false;
      reader.current?.focus({ preventScroll: true });
    }
    if (!chosen && !linked?.id && opener.current) {
      opener.current.focus({ preventScroll: true });
      opener.current = null;
    }
  }, [chosen, revision, linked?.id]);

  const details = root ? (
    <>
      <AssetSheet
        key={`${pageKey(root)}:${revision}`}
        readerRef={reader}
        inline={wide ? "split" : "single"}
        onRead={() => {
          if (!linked) setChosen(root.id);
        }}
        close={back}
        navigation={navigation}
        root={root}
      />
      {!target && <PreviewReference metric={root} select={setChosen} />}
    </>
  ) : null;
  const statusInReader = wide && !details && status;
  return (
    <SplitLayout
      layout={layout}
      panelProps={list.frame.panelProps}
      pending={list.query.isPending}
      directory={
        <>
          {showControls && (
            <MetricToolbar
              inputRef={inputRef}
              list={list}
              searched={searched}
              chip={chip}
              wide={wide}
              shown={rows.length}
            />
          )}
          {outside && wide && (
            <p className="mt-2 px-2 text-caption text-secondary" role="status">
              正在阅读的指标不在筛选结果中
            </p>
          )}
          <ListScrollBody bookmark={list.frame.bookmark} resetKey={resetKey}>
            {statusInReader ? null : (status ?? children(current?.id, read, activeRow))}
          </ListScrollBody>
        </>
      }
      reader={
        statusInReader ? <div className="overflow-y-auto px-6 pt-titlebar">{status}</div> : details
      }
    />
  );
}
