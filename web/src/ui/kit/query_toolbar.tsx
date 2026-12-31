import { createContext, use, type ComponentProps } from "react";
import { Toolbar, ToolbarButton } from "../primitives/magpie/components/ui/cromma/toolbar";

const Compact = createContext(false);

export function QueryToolbar({
  compact = false,
  children,
  ...props
}: Omit<ComponentProps<typeof Toolbar>, "className"> & { compact?: boolean }) {
  return (
    <Toolbar {...props} className={compact ? "pa-card-toolbar" : "pa-query-toolbar"}>
      <Compact value={compact}>{children}</Compact>
    </Toolbar>
  );
}

export function QueryToolbarButton({
  caption,
  icon,
  ...props
}: ComponentProps<typeof ToolbarButton> & { caption: string }) {
  const compact = use(Compact);
  // Floating UI describes the trigger through ARIA. Cromma also uses these states
  // for its disabled keys and popup styling.
  const disabled =
    props.disabled || props["aria-disabled"] === true || props["aria-disabled"] === "true";
  const expanded = props["aria-expanded"] === true || props["aria-expanded"] === "true";
  return (
    <ToolbarButton
      {...props}
      disabled={disabled}
      data-popup-open={expanded ? "" : undefined}
      icon={
        compact ? (
          icon
        ) : (
          <span className="pa-tool-key">
            {icon}
            <span>{caption}</span>
          </span>
        )
      }
    />
  );
}
