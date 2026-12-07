import { SearchIcon } from "lucide-react";
import type * as React from "react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { cn } from "#/lib/cn";
import { escapeClaimsAside } from "#/lib/keyboard";
import { useIsMobile } from "#/lib/use-mobile";
import { Button } from "#/ui/primitives/button";
import { useOpenerFocus } from "#/ui/primitives/command";
import type { InspectorFace } from "#/ui/primitives/inspector";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "#/ui/primitives/select";
import { Sheet, SheetPopup } from "#/ui/primitives/sheet";

type Slot<T> = { value: T; set: (next: T) => void };

function useSlotState<T>(empty: T): Slot<T> {
  const [value, setValue] = useState<T>(empty);
  const set = useCallback((next: T) => setValue(() => next), []);
  return useMemo(() => ({ value, set }), [value, set]);
}

// 页面和外壳须在同一次浏览器绘制前同步。
function useSlotWriter<T>({ set }: Slot<T | null>, value: T | null): void {
  useLayoutEffect(() => {
    set(value);
    return () => set(null);
  }, [set, value]);
}

const TitlebarActionsContext = createContext<Slot<React.ReactNode | null>>({
  value: null,
  set: () => {},
});

export function useTitlebarActions(): React.ReactNode {
  return useContext(TitlebarActionsContext).value;
}

export function useSetTitlebarActions(value: React.ReactNode | null): void {
  useSlotWriter(useContext(TitlebarActionsContext), value);
}

const TitlebarTabsContext = createContext<Slot<React.ReactNode | null>>({
  value: null,
  set: () => {},
});

export function TitlebarTabsOutlet(): React.ReactNode {
  return useContext(TitlebarTabsContext).value;
}

// 页面子模块的文字页签，显示在标题栏标题之后。
export function useSetTitlebarTabs(value: React.ReactNode | null): void {
  useSlotWriter(useContext(TitlebarTabsContext), value);
}

export type DetailCrumb = {
  parentHref: string;
  parentLabel: string;
  current: string;
  onParentNavigate?: () => void;
};

const DetailCrumbContext = createContext<Slot<DetailCrumb | null>>({
  value: null,
  set: () => {},
});

export function useDetailCrumb(): DetailCrumb | null {
  return useContext(DetailCrumbContext).value;
}

export function useSetDetailCrumb(value: DetailCrumb | null): void {
  useSlotWriter(useContext(DetailCrumbContext), value);
}

export type StageAsideState = {
  node: React.ReactNode;
  face: InspectorFace;
  dismiss: () => void;
  label?: string;
};

const STAGE_ASIDE_WIDTH = { settings: 320, profile: 380 } as const;

const StageAsideContext = createContext<Slot<StageAsideState | null>>({
  value: null,
  set: () => {},
});

export function useStageAside(): StageAsideState | null {
  return useContext(StageAsideContext).value;
}

export function useSetStageAside(
  node: React.ReactNode,
  dismiss: () => void,
  face: InspectorFace = "settings",
  label?: string,
): void {
  const aside = useMemo(
    () => (node ? { node, face, dismiss, label } : null),
    [node, face, dismiss, label],
  );
  useSlotWriter(useContext(StageAsideContext), aside);
}

export function ShellChromeProvider({
  children,
}: {
  children: React.ReactNode;
}): React.ReactElement {
  const titlebar = useSlotState<React.ReactNode | null>(null);
  const tabs = useSlotState<React.ReactNode | null>(null);
  const crumb = useSlotState<DetailCrumb | null>(null);
  const aside = useSlotState<StageAsideState | null>(null);
  return (
    <TitlebarActionsContext value={titlebar}>
      <TitlebarTabsContext value={tabs}>
        <DetailCrumbContext value={crumb}>
          <StageAsideContext value={aside}>{children}</StageAsideContext>
        </DetailCrumbContext>
      </TitlebarTabsContext>
    </TitlebarActionsContext>
  );
}

// 捕获阶段监听 document：无 Trigger 的 Sheet 不处理 Esc 且不保证冒泡。
function useStageAsideEscape(
  aside: StageAsideState | null,
  rootRef: React.RefObject<HTMLElement | null>,
): void {
  const face = aside?.face;
  const dismiss = useEffectEvent(() => aside?.dismiss());

  useEffect(() => {
    if (face !== "profile" || typeof document === "undefined") return;
    const onKey = (event: KeyboardEvent) => {
      if (escapeClaimsAside(event, rootRef.current)) {
        dismiss();
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [face, rootRef]);
}

function StageAsideSheet({
  aside,
  popupRef,
}: {
  aside: StageAsideState;
  popupRef: React.Ref<HTMLDivElement>;
}): React.ReactElement {
  const { capture, finalFocus } = useOpenerFocus();
  const captured = useRef(false);
  if (!captured.current) {
    captured.current = true;
    capture();
  }
  return (
    <Sheet
      onOpenChange={(next, eventDetails) => {
        if (next) return;
        // 配置栏（inspector/settings）按规格不响应 Esc 关闭。
        if (aside.face === "settings" && eventDetails?.reason === "escape-key") {
          eventDetails.cancel();
          return;
        }
        aside.dismiss();
      }}
      open
    >
      <SheetPopup
        aria-label={aside.label ?? (aside.face === "profile" ? "详情" : "配置")}
        className="h-[85svh] overflow-hidden rounded-t-xl"
        data-face={aside.face}
        finalFocus={finalFocus}
        ref={popupRef}
        showCloseButton={false}
        side="bottom"
      >
        {aside.node}
      </SheetPopup>
    </Sheet>
  );
}

export function StageAside({
  aside,
}: {
  aside: StageAsideState | null;
}): React.ReactElement | null {
  const isMobile = useIsMobile();
  const asideRootRef = useRef<HTMLDivElement | null>(null);
  useStageAsideEscape(aside, asideRootRef);

  if (!aside) return null;

  if (isMobile) {
    return <StageAsideSheet aside={aside} popupRef={asideRootRef} />;
  }

  return (
    <div
      className="flex h-full min-h-0 w-(--stage-aside) shrink-0 flex-col border-trans-10 border-l-0.5"
      data-face={aside.face}
      data-slot="chart-stage-aside"
      ref={asideRootRef}
      style={
        {
          "--stage-aside": `${STAGE_ASIDE_WIDTH[aside.face]}px`,
        } as React.CSSProperties
      }
    >
      {aside.node}
    </div>
  );
}

export const MAIN_CARD_BODY_INSET = "px-4 pt-0 pb-4" as const;

export function ListPageBody({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}): React.ReactElement {
  return (
    <div
      className={cn("flex min-h-0 w-full flex-1 flex-col", MAIN_CARD_BODY_INSET, className)}
      data-slot="list-page-body"
    >
      {children}
    </div>
  );
}

export function ListScrollBody({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}): React.ReactElement {
  return (
    <div
      className={cn("min-h-0 flex-1 overflow-y-auto pt-5", className)}
      data-slot="list-scroll-body"
    >
      {children}
    </div>
  );
}

export function ListControlBar({
  left,
  right,
  className,
}: {
  left?: React.ReactNode;
  right?: React.ReactNode;
  className?: string;
}): React.ReactElement {
  return (
    <div className={cn("shrink-0 bg-surface-primary", className)} data-slot="list-control-bar">
      <nav className="flex flex-row items-center justify-between gap-2 rounded-xl border-0.5 border-trans-10 bg-surface-secondary p-2.5 dark:border-trans-5">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">{left}</div>
        {right ? <div className="flex shrink-0 items-center gap-2">{right}</div> : null}
      </nav>
    </div>
  );
}

export function ListControlCategory<T extends string>({
  value,
  onValueChange,
  options,
  "aria-label": ariaLabel = "分类",
}: {
  value: T;
  onValueChange: (value: T) => void;
  options: ReadonlyArray<{ value: T; label: string }>;
  "aria-label"?: string;
}): React.ReactElement {
  return (
    <Select
      onValueChange={(next) => {
        if (typeof next === "string") onValueChange(next as T);
      }}
      value={value}
    >
      <SelectTrigger aria-label={ariaLabel} className="w-auto" variant="ghost">
        <SelectValue>
          {options.find((option) => option.value === value)?.label ?? ariaLabel}
        </SelectValue>
      </SelectTrigger>
      <SelectPopup align="start" className="min-w-40">
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

export function ListCategoryPill({
  children,
  className,
  absent = false,
  ...props
}: React.ComponentProps<"button"> & { absent?: boolean }): React.ReactElement {
  return (
    <Button
      className={cn(
        "text-secondary",
        !props.onClick && "cursor-default hover:border-trans-10",
        absent && "border-dashed",
        className,
      )}
      render={props.onClick ? undefined : <span />}
      size="xs"
      {...props}
    >
      {children}
    </Button>
  );
}

export function ListControlSearch({
  value,
  onValueChange,
  placeholder = "搜索",
  "aria-label": ariaLabel = "搜索",
}: {
  value: string;
  onValueChange: (value: string) => void;
  placeholder?: string;
  "aria-label"?: string;
}): React.ReactElement {
  return (
    <label
      className={cn(
        "group flex h-10 w-[182px] max-w-full gap-2 rounded-full border border-trans-10 px-3 transition duration-200 ease-in-out md:h-8 md:rounded-lg md:px-2 md:hover:not-has-disabled:border-trans-15",
        "pa-focus-within",
      )}
    >
      <SearchIcon
        aria-hidden="true"
        className="my-auto size-5 shrink-0 text-input-placeholder group-focus-within:text-gray-strong md:size-4"
      />
      <input
        aria-label={ariaLabel}
        autoComplete="off"
        className="w-full min-w-0 bg-transparent pb-0.5 text-primary leading-tight outline-none placeholder:text-input-placeholder [&::-webkit-search-cancel-button]:appearance-none [&::-webkit-search-decoration]:appearance-none"
        onChange={(e) => onValueChange(e.target.value)}
        placeholder={placeholder}
        spellCheck={false}
        type="search"
        value={value}
      />
    </label>
  );
}
