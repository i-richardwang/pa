import type { PresentationMode } from "@pa/kernel/protocol";
import {
  type ComponentPropsWithRef,
  type ComponentType,
  createContext,
  type ReactNode,
  useContext,
} from "react";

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

/** The console supplies its toolbar. Embedded cards can render without the console UI library. */
export const CardToolbarKit = createContext<{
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
  Toolbar: ComponentType<{ "aria-label": string; children: ReactNode }>;
  ToolbarButton: ComponentType<{
    label: string;
    icon: ReactNode;
    caption: string;
    ref?: React.Ref<HTMLButtonElement>;
    disabled?: boolean;
    onClick?: React.MouseEventHandler<HTMLButtonElement>;
  }>;
} | null>(null);

export function CardToolbar({ children }: { children: ReactNode }) {
  const kit = useContext(CardToolbarKit);
  return kit ? (
    <kit.Toolbar aria-label="卡片操作">{children}</kit.Toolbar>
  ) : (
    <fieldset aria-label="卡片操作" className="pa-result-tools">
      {children}
    </fieldset>
  );
}

export function CardTrigger({
  toolbar,
  children,
  className,
  title,
  ...props
}: ComponentPropsWithRef<"button"> & { toolbar?: string }) {
  const kit = useContext(CardToolbarKit);
  const label = props["aria-label"];
  if (kit && toolbar && label) {
    return <kit.ToolbarButton {...props} label={label} icon={children} caption={toolbar} />;
  }
  return (
    <button {...props} type="button" className={className} title={title}>
      {children}
    </button>
  );
}

export function ResultSheet({ heading, children, supplement, footer }: ResultSheetProps) {
  const kit = useContext(CardToolbarKit);
  return kit ? (
    <kit.Sheet heading={heading} supplement={supplement} footer={footer}>
      {children}
    </kit.Sheet>
  ) : (
    <>
      {heading}
      {children}
      {supplement}
      {footer}
    </>
  );
}
