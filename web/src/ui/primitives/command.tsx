import { Autocomplete as AutocompletePrimitive } from "@base-ui/react/autocomplete";
import { Dialog as CommandDialogPrimitive } from "@base-ui/react/dialog";
import { SearchIcon, XIcon } from "lucide-react";
import type * as React from "react";
import { useCallback, useRef } from "react";
import { cn } from "#/lib/cn";
import { Button } from "#/ui/primitives/button";
import { DIALOG_BACKDROP_CLASS } from "#/ui/primitives/dialog";

export const CommandDialog: typeof CommandDialogPrimitive.Root = CommandDialogPrimitive.Root;

export type CommandFinalFocus = CommandDialogPrimitive.Popup.Props["finalFocus"];

export function useOpenerFocus(): {
  capture: () => void;
  finalFocus: NonNullable<CommandFinalFocus>;
} {
  const opener = useRef<HTMLElement | null>(null);
  return {
    capture: useCallback(() => {
      opener.current =
        typeof document !== "undefined" ? (document.activeElement as HTMLElement | null) : null;
    }, []),
    finalFocus: useCallback(() => {
      const target = opener.current;
      return target?.isConnected ? target : true;
    }, []),
  };
}

export function CommandDialogPopup({
  className,
  children,
  portalProps,
  ...props
}: CommandDialogPrimitive.Popup.Props & {
  portalProps?: CommandDialogPrimitive.Portal.Props;
}): React.ReactElement {
  return (
    <CommandDialogPrimitive.Portal {...portalProps}>
      <CommandDialogPrimitive.Backdrop
        className={DIALOG_BACKDROP_CLASS}
        data-slot="command-dialog-backdrop"
      />
      <CommandDialogPrimitive.Viewport
        className="fixed inset-0 z-50 flex flex-col items-center px-4 pt-[12vh] pb-4 max-md:pt-4"
        data-slot="command-dialog-viewport"
      >
        <CommandDialogPrimitive.Popup
          className={cn(
            "relative flex max-h-[76vh] min-h-0 w-[600px] max-w-full flex-col rounded-2xl bg-bg-modal shadow-popover-glow outline-none backdrop-blur-lg transition-[scale,opacity] duration-150 ease-out data-ending-style:scale-[0.99] data-ending-style:opacity-0 data-starting-style:scale-[0.99] data-starting-style:opacity-0",
            className,
          )}
          data-slot="command-dialog-popup"
          {...props}
        >
          {children}
        </CommandDialogPrimitive.Popup>
      </CommandDialogPrimitive.Viewport>
    </CommandDialogPrimitive.Portal>
  );
}

export function Command({
  autoHighlight = "always",
  keepHighlight = true,
  ...props
}: AutocompletePrimitive.Root.Props<unknown>): React.ReactElement {
  return (
    <AutocompletePrimitive.Root
      autoHighlight={autoHighlight}
      inline
      keepHighlight={keepHighlight}
      open
      {...props}
    />
  );
}

/**
 * `compact` fits a popover instead of a dialog. A dialog also closes from here on a phone, where
 * there is no Esc key and little backdrop to tap.
 */
export function CommandInput({
  className,
  placeholder = "跳转至",
  compact = false,
  ...props
}: AutocompletePrimitive.Input.Props & { compact?: boolean }): React.ReactElement {
  return (
    <div
      className={cn(
        "group flex shrink-0 items-center",
        compact ? "h-10 gap-2 pr-1.5 pl-3" : "h-16 gap-2.5 pr-3.5 pl-5 max-md:h-14 max-md:pl-4",
      )}
    >
      <SearchIcon
        aria-hidden="true"
        className={cn("shrink-0 text-tertiary", compact ? "size-4" : "size-6 max-md:size-5")}
        strokeWidth={1.6}
      />
      <AutocompletePrimitive.Input
        autoComplete="off"
        autoFocus
        className={cn(
          "min-w-0 grow border-0 bg-transparent text-primary leading-tight placeholder:text-tertiary focus:outline-hidden",
          compact ? "text-base md:text-xs" : "pb-0.5 text-xl max-md:text-base",
          className,
        )}
        placeholder={placeholder}
        spellCheck={false}
        {...props}
      />
      <AutocompletePrimitive.Clear
        aria-label="清除"
        className="text-secondary data-popup-open:not-hover:bg-transparent"
        render={<Button size={compact ? "icon-xs" : "icon-sm"} variant="tertiary" />}
      >
        <XIcon aria-hidden="true" />
      </AutocompletePrimitive.Clear>
      {compact ? null : (
        <CommandDialogPrimitive.Close
          className="-mr-1.5 -ml-1.5 md:hidden"
          render={<Button variant="tertiary" />}
        >
          取消
        </CommandDialogPrimitive.Close>
      )}
    </div>
  );
}

export function CommandPanel({
  className,
  ...props
}: React.ComponentProps<"div">): React.ReactElement {
  return (
    <div
      className={cn("pa-fade-y flex-1 overflow-y-auto border-trans-10 border-t p-2", className)}
      data-slot="command-panel"
      {...props}
    />
  );
}

export function CommandList({
  className,
  ...props
}: AutocompletePrimitive.List.Props): React.ReactElement {
  return (
    <AutocompletePrimitive.List
      className={cn("flex flex-col outline-none", className)}
      data-slot="command-list"
      {...props}
    />
  );
}

export function CommandGroup(props: AutocompletePrimitive.Group.Props): React.ReactElement {
  return (
    <AutocompletePrimitive.Group
      className="flex flex-col not-first:mt-1"
      data-slot="command-group"
      {...props}
    />
  );
}

export function CommandGroupLabel({
  className,
  ...props
}: AutocompletePrimitive.GroupLabel.Props): React.ReactElement {
  return (
    <AutocompletePrimitive.GroupLabel
      className={cn("px-3.5 pt-2 pb-1 text-tertiary text-xs", className)}
      data-slot="command-group-label"
      {...props}
    />
  );
}

export const CommandCollection: typeof AutocompletePrimitive.Collection =
  AutocompletePrimitive.Collection;

export function CommandEmpty({
  className,
  ...props
}: AutocompletePrimitive.Empty.Props): React.ReactElement {
  return (
    <AutocompletePrimitive.Empty
      className={cn("text-tertiary not-empty:px-3.5 not-empty:py-3", className)}
      data-slot="command-empty"
      {...props}
    />
  );
}

export function CommandItem({
  className,
  ...props
}: AutocompletePrimitive.Item.Props): React.ReactElement {
  return (
    <AutocompletePrimitive.Item
      className={cn(
        "flex h-[48px] cursor-pointer select-none items-center gap-2 space-x-1 rounded-md pr-4 pl-3.5 outline-none data-highlighted:bg-trans-5",
        className,
      )}
      data-slot="command-item"
      {...props}
    />
  );
}

export function CommandFooter({
  className,
  ...props
}: React.ComponentProps<"div">): React.ReactElement {
  return (
    <div
      className={cn(
        "flex items-center gap-1.5 border-trans-10 border-t pt-3 pr-3.5 pb-3.5 pl-4",
        className,
      )}
      data-slot="command-footer"
      {...props}
    />
  );
}

export function CommandKbd({
  className,
  ...props
}: React.ComponentProps<"kbd">): React.ReactElement {
  return (
    <kbd
      className={cn(
        "hidden h-5 min-w-5 shrink-0 items-center justify-center gap-1 rounded-md bg-trans-5 px-1 text-center font-sans text-2xs text-current/60 md:inline-flex",
        className,
      )}
      data-slot="command-kbd"
      {...props}
    />
  );
}
