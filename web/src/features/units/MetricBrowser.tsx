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
import { AssetSheet } from "#/shared/assets/AssetSheet";
import { type ListContent, listState } from "#/shared/assets/list_kit";
import { pageKey, type UnitsNavigation } from "#/shared/assets/units_model";

type Candidate = { id: string; title: string; version: string };

function MetricToolbar({
  list,
  chip,
  shown,
  wide,
  searched,
}: {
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
  rows,
  navigation,
  chip,
  children,
  ...list
}: ListContent & {
  rows: readonly Candidate[];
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
  const [chosen, setChosen] = useState<string>();
  const [revision, setRevision] = useState(0);
  const entering = useRef(false);
  const activeRow = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const reader = useRef<HTMLDivElement>(null);
  const { status, searched, showControls, resetKey } = listState(list, rows.length);
  const { linked } = list.frame;
  const selected = rows.find((row) => row.id === (linked?.id ?? chosen));
  const candidate = linked
    ? selected && { ...selected, version: linked.version ?? selected.version }
    : (selected ?? (wide ? rows[0] : undefined));
  const current = status ? undefined : candidate;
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
    if (wide) activeRow.current?.focus();
    else {
      opener.current = activeRow.current;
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
              list={list}
              searched={searched}
              chip={chip}
              wide={wide}
              shown={rows.length}
            />
          )}
          <ListScrollBody resetKey={resetKey}>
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
