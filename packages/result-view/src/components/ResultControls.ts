import { createContext, use, type ComponentType, type ReactNode } from "react";

type Controls = {
  Toolbar: ComponentType<{ compact?: boolean; "aria-label": string; children: ReactNode }>;
  ToolbarButton: ComponentType<{
    label: string;
    icon: ReactNode;
    caption: string;
    ref?: React.Ref<HTMLButtonElement>;
    disabled?: boolean;
    onClick?: React.MouseEventHandler<HTMLButtonElement>;
  }>;
  SearchInput: ComponentType<{
    "aria-label": string;
    value: string;
    onValueChange: (value: string) => void;
    placeholder: string;
    className: string;
  }>;
  Spinner: ComponentType<{ size: "sm" | "lg" }>;
};

/** The two entry points install one design system, independent of the card's host capabilities. */
export const ResultControls = createContext<Controls | null>(null);

export function useResultControls(): Controls {
  const controls = use(ResultControls);
  if (!controls) throw new Error("Result cards require a ResultControls provider");
  return controls;
}
