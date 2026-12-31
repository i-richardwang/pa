import type { PresentationMode } from "@pa/kernel/protocol";
import {
  type ComponentPropsWithRef,
  type ComponentType,
  createContext,
  useContext,
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
  type Dispatch,
  type SetStateAction,
} from "react";

import { observeElementSize } from "../theme/element_size.ts";
import { useResultControls } from "./ResultControls.ts";

export type MenuEntry = {
  key: string;
  label: string;
  icon?: ReactNode;
  title?: string;
  summary?: string;
  /** Set where the entries are alternatives: whether this is the one in effect. */
  checked?: boolean;
  disabled?: boolean;
  divider?: boolean;
} & (
  | { onSelect: () => void }
  | {
      panel: ReactNode | ((close: () => void, back: ReactNode) => ReactNode);
      wide?: boolean;
      popupLabel?: string;
    }
);

export type QuerySheetProps = {
  title: string;
  open: boolean;
  onOpenChange: (next: boolean) => void;
  children: ReactNode;
};
export const CardEditorSheet = createContext<ComponentType<QuerySheetProps> | undefined>(undefined);

export interface QueryDrawerProps {
  disabled?: boolean;
  entries: readonly MenuEntry[];
  triggerRef?: React.Ref<HTMLButtonElement>;
}
type ResultSheetProps = {
  heading: ReactNode;
  children: ReactNode;
  supplement?: ReactNode;
  footer?: ReactNode;
};

/** A dedicated analysis page owns the top bar and the surrounding sheet. */
export type AnalysisPage = {
  kind: "page";
  Sheet: ComponentType<ResultSheetProps>;
  QueryDrawer: ComponentType<QueryDrawerProps>;
  EditorSheet: ComponentType<QuerySheetProps>;
  displaySlot?: HTMLElement | null;
  zoomSlot?: HTMLElement | null;
  Segmented: ComponentType<{
    "aria-label": string;
    value: PresentationMode;
    options: { value: PresentationMode; label: string; icon: ReactNode }[];
    onValueChange: (value: PresentationMode) => void;
  }>;
};

export type AnalysisSurface = AnalysisPage | { kind: "inline"; bounded?: boolean };
export type ToolPlacement = "inline" | "toolbar" | "drawer";

// A page editor belongs to the trigger that opened it. Replacing the toolbar with
// a drawer mid-edit would unmount the editor and discard its draft.
export const PageEditors = createContext<Dispatch<SetStateAction<number>> | undefined>(undefined);

export function usePageEditor(open: boolean) {
  const count = useContext(PageEditors);
  useLayoutEffect(() => {
    if (!open || !count) return;
    count((n) => n + 1);
    return () => count((n) => n - 1);
  }, [open, count]);
}

export function useAnalysisLayout(
  surface: AnalysisSurface,
  root: RefObject<HTMLElement | null>,
  queryTrigger: RefObject<HTMLButtonElement | null>,
) {
  const page = surface.kind === "page" ? surface : undefined;
  const [editors, setEditors] = useState(0);
  const [drawer, setDrawer] = useState(false);
  const isPage = !!page;
  const transferFocus = useRef(false);
  useLayoutEffect(() => {
    if (transferFocus.current) {
      transferFocus.current = false;
      restoreCardFocus(() => queryTrigger.current);
    }
    const card = root.current;
    if (!isPage || !card || editors) return;
    return observeElementSize(card, ({ width }) => {
      const next = width < 580;
      if (!width || drawer === next) return;
      const active = document.activeElement;
      transferFocus.current =
        active === queryTrigger.current ||
        !!(card.contains(active) && active?.closest('[role="toolbar"]'));
      setDrawer(next);
    });
  }, [root, isPage, editors, drawer, queryTrigger]);
  const tools: ToolPlacement = !page ? "inline" : drawer ? "drawer" : "toolbar";
  return {
    page,
    tools,
    setEditors: page ? setEditors : undefined,
  };
}

/** A returning button may have just joined a roving toolbar. Let its items register
 * before focusing, and leave a focus chosen outside the departing surface alone. */
export function restoreCardFocus(resolve: () => HTMLElement | null) {
  queueMicrotask(() => {
    const target = resolve();
    if (target?.isConnected && document.activeElement === document.body)
      target.focus({ preventScroll: true });
  });
}

export function CardToolbar({ compact, children }: { compact: boolean; children: ReactNode }) {
  const { Toolbar } = useResultControls();
  return (
    <Toolbar aria-label="卡片操作" compact={compact}>
      {children}
    </Toolbar>
  );
}

export function CardTrigger({
  toolbar,
  children,
  className,
  title,
  ...props
}: ComponentPropsWithRef<"button"> & { toolbar?: string }) {
  const { ToolbarButton } = useResultControls();
  const label = props["aria-label"];
  if (toolbar && label) {
    return <ToolbarButton {...props} label={label} icon={children} caption={toolbar} />;
  }
  return (
    <button {...props} type="button" className={className} title={title}>
      {children}
    </button>
  );
}

export function InlineSheet({ heading, children, supplement, footer }: ResultSheetProps) {
  return (
    <>
      {heading}
      {children}
      {supplement}
      {footer}
    </>
  );
}
