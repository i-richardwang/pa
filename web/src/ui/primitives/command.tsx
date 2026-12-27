import { Autocomplete as AutocompletePrimitive } from "@base-ui/react/autocomplete";
import { SearchIcon, XIcon } from "lucide-react";
import type * as React from "react";
import { cn } from "#/lib/cn";
import { Button } from "#/ui/primitives/button";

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

export function CommandInput({
  className,
  placeholder = "跳转至",
  ...props
}: AutocompletePrimitive.Input.Props): React.ReactElement {
  return (
    <div className={cn("group flex shrink-0 items-center", "h-10 gap-2 pr-1.5 pl-3")}>
      <SearchIcon
        aria-hidden="true"
        className={"size-4 shrink-0 text-tertiary"}
        strokeWidth={1.6}
      />
      <AutocompletePrimitive.Input
        autoComplete="off"
        autoFocus
        className={cn(
          "min-w-0 grow border-0 bg-transparent text-primary leading-tight placeholder:text-tertiary focus:outline-hidden",
          "text-base md:text-xs",
          className,
        )}
        placeholder={placeholder}
        spellCheck={false}
        {...props}
      />
      <AutocompletePrimitive.Clear
        aria-label="清除"
        className="text-secondary data-popup-open:not-hover:bg-transparent"
        render={<Button size="icon-xs" variant="tertiary" />}
      >
        <XIcon aria-hidden="true" />
      </AutocompletePrimitive.Clear>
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
        "flex min-h-11 cursor-pointer select-none items-center gap-2 space-x-1 rounded-xl pr-4 pl-3.5 outline-none data-highlighted:bg-trans-5",
        className,
      )}
      data-slot="command-item"
      {...props}
    />
  );
}
