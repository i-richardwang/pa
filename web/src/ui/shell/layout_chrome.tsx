import { SearchIcon } from "lucide-react";
import type * as React from "react";
import {
  createContext,
  type DependencyList,
  useCallback,
  useContext,
  useEffect,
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

function depsEqual(prev: DependencyList | undefined, next: DependencyList): boolean {
  if (!prev || prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i++) {
    if (!Object.is(prev[i], next[i])) return false;
  }
  return true;
}

function useMemoizedFactory<T>(factory: () => T, deps: DependencyList): T {
  const cacheRef = useRef<{ deps: DependencyList; value: T } | null>(null);
  if (!cacheRef.current || !depsEqual(cacheRef.current.deps, deps)) {
    cacheRef.current = { deps, value: factory() };
  }
  return cacheRef.current.value;
}

// 插槽在布局阶段写入，外壳随页面同一次提交、绘制前更新；普通 effect 的写入会让外壳落后页面一次渲染。
function useSlotWriter<T>(slot: Slot<T>, factory: () => T, deps: DependencyList, empty: T): void {
  const next = useMemoizedFactory(factory, deps);
  useLayoutEffect(() => {
    slot.set(next);
    return () => slot.set(empty);
  }, [next, slot.set, empty]);
}

const TitlebarActionsContext = createContext<Slot<React.ReactNode | null>>({
  value: null,
  set: () => {},
});

export function TitlebarActionsOutlet(): React.ReactNode {
  return useContext(TitlebarActionsContext).value;
}

export function useSetTitlebarActions(
  factory: () => React.ReactNode | null,
  deps: DependencyList,
): void {
  useSlotWriter(useContext(TitlebarActionsContext), factory, deps, null);
}

const TitlebarTabsContext = createContext<Slot<React.ReactNode | null>>({
  value: null,
  set: () => {},
});

export function TitlebarTabsOutlet(): React.ReactNode {
  return useContext(TitlebarTabsContext).value;
}

// 页面子模块的文字页签，显示在标题栏标题之后。
export function useSetTitlebarTabs(
  factory: () => React.ReactNode | null,
  deps: DependencyList,
): void {
  useSlotWriter(useContext(TitlebarTabsContext), factory, deps, null);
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

export function useSetDetailCrumb(factory: () => DetailCrumb | null, deps: DependencyList): void {
  useSlotWriter(useContext(DetailCrumbContext), factory, deps, null);
}

export type StageAsideMode = "inspector" | "detail";
export type StageAsideFace = InspectorFace | StageAsideMode;

export function resolveAsideFace(face: StageAsideFace = "settings"): InspectorFace {
  return face === "detail" || face === "profile" ? "profile" : "settings";
}

export type StageAsideState = {
  node: React.ReactNode;
  face: InspectorFace;
  dismiss: () => void;
  label?: string;
};

export const STAGE_ASIDE_WIDTH = { settings: 320, profile: 380 } as const;

const StageAsideContext = createContext<Slot<StageAsideState | null>>({
  value: null,
  set: () => {},
});

export function useStageAside(): StageAsideState | null {
  return useContext(StageAsideContext).value;
}

// 与 useSlotWriter 同样在布局阶段写入；dismiss 通过 ref 持有而不进依赖数组，避免回调换引用导致右栏卸载重挂。
export function useSetStageAside(
  factory: () => React.ReactNode | null,
  deps: DependencyList,
  dismiss: () => void,
  face: StageAsideFace = "settings",
  label?: string,
): void {
  const slot = useContext(StageAsideContext);
  const node = useMemoizedFactory(factory, deps);
  const resolvedFace = resolveAsideFace(face);
  const dismissRef = useRef(dismiss);
  dismissRef.current = dismiss;
  useLayoutEffect(() => {
    slot.set(
      node
        ? {
            node,
            face: resolvedFace,
            dismiss: () => dismissRef.current(),
            label,
          }
        : null,
    );
    return () => slot.set(null);
  }, [node, resolvedFace, label, slot.set]);
}

export type ShellChromeContextValue = {
  titlebarActions: React.ReactNode | null;
  setTitlebarActions: (node: React.ReactNode | null) => void;
  detailCrumb: DetailCrumb | null;
  setDetailCrumb: (crumb: DetailCrumb | null) => void;
  stageAside: StageAsideState | null;
  setStageAside: (aside: StageAsideState | null) => void;
  dismissStageAside: () => void;
};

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
    <TitlebarActionsContext.Provider value={titlebar}>
      <TitlebarTabsContext.Provider value={tabs}>
        <DetailCrumbContext.Provider value={crumb}>
          <StageAsideContext.Provider value={aside}>{children}</StageAsideContext.Provider>
        </DetailCrumbContext.Provider>
      </TitlebarTabsContext.Provider>
    </TitlebarActionsContext.Provider>
  );
}

export function useShellChrome(): ShellChromeContextValue {
  const titlebar = useContext(TitlebarActionsContext);
  const crumb = useContext(DetailCrumbContext);
  const aside = useContext(StageAsideContext);
  const dismissStageAside = useCallback(() => {
    aside.value?.dismiss();
    aside.set(null);
  }, [aside]);

  return useMemo(
    () => ({
      titlebarActions: titlebar.value,
      setTitlebarActions: titlebar.set,
      detailCrumb: crumb.value,
      setDetailCrumb: crumb.set,
      stageAside: aside.value,
      setStageAside: aside.set,
      dismissStageAside,
    }),
    [titlebar, crumb, aside, dismissStageAside],
  );
}

// 捕获阶段监听 document：无 Trigger 的 Sheet 不处理 Esc 且不保证冒泡。
function useStageAsideEscape(
  aside: StageAsideState | null,
  rootRef: React.RefObject<HTMLElement | null>,
): void {
  const face = aside?.face;
  const dismissRef = useRef(aside?.dismiss);
  dismissRef.current = aside?.dismiss;

  useEffect(() => {
    if (face !== "profile" || typeof document === "undefined") return;
    const onKey = (event: KeyboardEvent) => {
      if (escapeClaimsAside(event, rootRef.current)) {
        dismissRef.current?.();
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

export type StageAsideProps = {
  aside?: StageAsideState | null;
  mode?: StageAsideFace;
  open?: boolean;
  onDismiss?: () => void;
  label?: string;
  children?: React.ReactNode;
};

export function StageAside({
  aside,
  mode = "inspector",
  open = true,
  onDismiss,
  label,
  children,
}: StageAsideProps): React.ReactElement | null {
  const isMobile = useIsMobile();
  const asideRootRef = useRef<HTMLDivElement | null>(null);

  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;
  const resolvedFace = resolveAsideFace(mode);

  const effectiveAside = useMemo<StageAsideState | null>(() => {
    if (aside !== undefined) return aside;
    if (!open || children == null) return null;
    return {
      node: children,
      face: resolvedFace,
      dismiss: () => dismissRef.current?.(),
      label,
    };
  }, [aside, open, children, resolvedFace, label]);

  useStageAsideEscape(effectiveAside, asideRootRef);

  if (!effectiveAside) return null;

  if (isMobile) {
    return <StageAsideSheet aside={effectiveAside} popupRef={asideRootRef} />;
  }

  return (
    <div
      className="flex h-full min-h-0 w-(--stage-aside) shrink-0 flex-col border-trans-10 border-l-0.5"
      data-face={effectiveAside.face}
      data-slot="chart-stage-aside"
      ref={asideRootRef}
      style={
        {
          "--stage-aside": `${STAGE_ASIDE_WIDTH[effectiveAside.face]}px`,
        } as React.CSSProperties
      }
    >
      {effectiveAside.node}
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
