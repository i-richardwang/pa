import { Autocomplete as AutocompletePrimitive } from "@base-ui/react/autocomplete";
import { SearchIcon } from "lucide-react";
import type React from "react";
import { cn } from "#/lib/cn";
import { ScrollArea } from "#/ui/primitives/scroll-area";
import {
  POPUP_GROUP_DIVIDER,
  POPUP_GROUP_LABEL,
  POPUP_LIST_PADDING,
  POPUP_MOTION,
  POPUP_ROW,
  POPUP_SURFACE,
  POPUP_WIDTH,
  type PopupWidth,
} from "#/ui/primitives/surface";

export const Autocomplete: typeof AutocompletePrimitive.Root = AutocompletePrimitive.Root;

export function AutocompletePopup({
  className,
  children,
  width,
  side = "bottom",
  sideOffset = 4,
  alignOffset,
  align = "start",
  anchor,
  portalProps,
  ...props
}: AutocompletePrimitive.Popup.Props & {
  width?: PopupWidth;
  align?: AutocompletePrimitive.Positioner.Props["align"];
  sideOffset?: AutocompletePrimitive.Positioner.Props["sideOffset"];
  alignOffset?: AutocompletePrimitive.Positioner.Props["alignOffset"];
  side?: AutocompletePrimitive.Positioner.Props["side"];
  anchor?: AutocompletePrimitive.Positioner.Props["anchor"];
  portalProps?: AutocompletePrimitive.Portal.Props;
}): React.ReactElement {
  return (
    <AutocompletePrimitive.Portal {...portalProps}>
      <AutocompletePrimitive.Positioner
        align={align}
        alignOffset={alignOffset}
        anchor={anchor}
        className="z-50 select-none"
        data-slot="autocomplete-positioner"
        side={side}
        sideOffset={sideOffset}
      >
        <AutocompletePrimitive.Popup
          className={cn(
            "relative max-h-(--available-height) min-h-0 max-w-(--available-width)",
            POPUP_SURFACE,
            POPUP_MOTION,
            width && POPUP_WIDTH[width],
            className,
          )}
          data-slot="autocomplete-popup"
          {...props}
        >
          {children}
        </AutocompletePrimitive.Popup>
      </AutocompletePrimitive.Positioner>
    </AutocompletePrimitive.Portal>
  );
}

export function AutocompleteSearch({
  className,
  ...props
}: AutocompletePrimitive.Input.Props): React.ReactElement {
  return (
    <div className="shrink-0 p-1.5 pb-0" data-slot="autocomplete-search">
      <div className="flex w-full min-w-0 items-center gap-2 px-2.5 py-2.5 md:py-1.5">
        <SearchIcon aria-hidden="true" className="ml-1 size-4 shrink-0 text-tertiary md:ml-0" />
        <AutocompletePrimitive.Input
          autoComplete="off"
          className={cn(
            "min-w-0 grow border-0 bg-transparent text-primary outline-none placeholder:text-tertiary",
            className,
          )}
          spellCheck={false}
          {...props}
        />
      </div>
      <div aria-hidden="true" className="m-1.5 mb-0 h-[0.5px] shrink-0 bg-trans-15" />
    </div>
  );
}

export function AutocompleteItem({
  className,
  children,
  ...props
}: AutocompletePrimitive.Item.Props): React.ReactElement {
  return (
    <AutocompletePrimitive.Item
      className={cn(POPUP_ROW, "shrink-0 select-none", className)}
      data-slot="autocomplete-item"
      {...props}
    >
      {children}
    </AutocompletePrimitive.Item>
  );
}

export function AutocompleteGroup({
  className,
  ...props
}: AutocompletePrimitive.Group.Props): React.ReactElement {
  return (
    <AutocompletePrimitive.Group
      className={cn("contents", className)}
      data-slot="autocomplete-group"
      {...props}
    />
  );
}

export function AutocompleteGroupLabel({
  className,
  ...props
}: AutocompletePrimitive.GroupLabel.Props): React.ReactElement {
  return (
    <>
      <div
        aria-hidden="true"
        className={cn(POPUP_GROUP_DIVIDER, "[[role=group]:first-child>&]:hidden")}
        data-slot="autocomplete-group-divider"
      />
      <AutocompletePrimitive.GroupLabel
        className={cn(POPUP_GROUP_LABEL, className)}
        data-slot="autocomplete-group-label"
        {...props}
      />
    </>
  );
}

export function AutocompleteEmpty({
  className,
  ...props
}: AutocompletePrimitive.Empty.Props): React.ReactElement {
  return (
    <AutocompletePrimitive.Empty
      className={cn(
        "text-left text-tertiary not-empty:m-2 not-empty:px-3 not-empty:py-2 md:not-empty:m-1.5 md:not-empty:px-2.5 md:not-empty:py-1.5",
        className,
      )}
      data-slot="autocomplete-empty"
      {...props}
    />
  );
}

export function AutocompleteList({
  className,
  ...props
}: AutocompletePrimitive.List.Props): React.ReactElement {
  return (
    <ScrollArea className="max-h-[32rem] min-h-0 flex-1" scrollFade>
      <AutocompletePrimitive.List
        className={cn(
          "flex min-h-0 w-full min-w-0 flex-col overflow-x-clip outline-none empty:hidden not-empty:scroll-pt-6 not-empty:scroll-pb-2",
          POPUP_LIST_PADDING,
          className,
        )}
        data-slot="autocomplete-list"
        {...props}
      />
    </ScrollArea>
  );
}

export const AutocompleteCollection: typeof AutocompletePrimitive.Collection =
  AutocompletePrimitive.Collection;

export const useAutocompleteFilter: typeof AutocompletePrimitive.useFilter =
  AutocompletePrimitive.useFilter;

export function AutocompleteTrigger({
  className,
  children,
  ...props
}: AutocompletePrimitive.Trigger.Props): React.ReactElement {
  return (
    <AutocompletePrimitive.Trigger
      className={className}
      data-slot="autocomplete-trigger"
      {...props}
    >
      {children}
    </AutocompletePrimitive.Trigger>
  );
}
