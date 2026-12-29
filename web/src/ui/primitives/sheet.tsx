import { Sheet as StandardSheet } from "./magpie/components/ui/index";
import { Drawer } from "@base-ui/react/drawer";
import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { OverlaySession } from "./overlay_session";
import { cn } from "#/lib/cn";
import { ScrollArea } from "#/ui/primitives/scroll-area";
import { type OverlayControl, useDismissibleParts } from "./magpie/components/ui/contract/overlay";
import { CloseButton } from "./magpie/components/ui/cromma/close-button";

/** Cromma edge panels share dismissal, focus, scrolling and swipe behavior. */
type PanelProps = OverlayControl & {
  children: React.ReactNode;
  header: React.ReactNode;
  initialFocus?: Drawer.Popup.Props["initialFocus"];
  finalFocus?: Drawer.Popup.Props["finalFocus"];
  compact?: boolean;
  edge?: "right" | "bottom";
  contentRef?: React.Ref<HTMLDivElement>;
};

type BottomSheetProps = Omit<PanelProps, "header" | "edge" | "compact"> & {
  edge: "bottom";
  title: string;
  back?: React.ReactNode;
};

type SidePanelProps = Omit<PanelProps, "edge">;

export function Sheet(
  props: SidePanelProps | BottomSheetProps | React.ComponentProps<typeof StandardSheet>,
) {
  const children = (
    <OverlaySession open={props.open} busy={props.busy}>
      {props.children}
    </OverlaySession>
  );
  if ("edge" in props) {
    const { title, back, ...panel } = props;
    return (
      <Panel
        {...panel}
        header={
          <div className="cromma-overlay-header flex items-center gap-1">
            {back}
            <Drawer.Title className="cromma-overlay-title">{title}</Drawer.Title>
          </div>
        }
      >
        {children}
      </Panel>
    );
  }
  return "header" in props ? (
    <Panel {...props}>{children}</Panel>
  ) : (
    <StandardSheet {...props}>{children}</StandardSheet>
  );
}

function Panel({
  children,
  header,
  initialFocus,
  finalFocus,
  contentRef,
  compact,
  edge = "right",
  ...control
}: PanelProps): React.ReactElement {
  const { root, outside, popup } = useDismissibleParts(control);
  return (
    <Drawer.Root {...root} swipeDirection={edge === "bottom" ? "down" : "right"}>
      <Drawer.Portal>
        <Drawer.Backdrop className="cromma-overlay-backdrop" />
        <Drawer.Viewport {...outside} className="cromma-overlay-viewport">
          <Drawer.Popup
            {...popup}
            initialFocus={initialFocus}
            finalFocus={finalFocus ?? popup.finalFocus}
            className={cn(
              "cromma-overlay-card cromma-overlay-edge text-caption",
              edge === "bottom"
                ? "cromma-drawer"
                : [
                    "cromma-sheet w-[calc(100vw-12px)]",
                    compact ? "max-w-md" : "sm:w-[calc(100vw-60px)] sm:max-w-3xl",
                  ],
            )}
            data-picker-density={edge === "bottom" ? "comfortable" : undefined}
            data-slot="sheet-popup"
          >
            <div className="cromma-overlay-close">
              <Drawer.Close disabled={control.busy} render={<CloseButton />} />
            </div>
            {header}
            <Drawer.Content ref={contentRef} className="cromma-overlay-content">
              {children}
            </Drawer.Content>
          </Drawer.Popup>
        </Drawer.Viewport>
      </Drawer.Portal>
    </Drawer.Root>
  );
}

export function SheetHeader({
  className,
  render,
  ...props
}: useRender.ComponentProps<"div">): React.ReactElement {
  const defaultProps = {
    className: cn(
      "flex flex-col gap-1.5 px-6 pt-3 pb-6 in-[[data-slot=sheet-popup]:has([data-slot=sheet-panel])]:pb-3",
      className,
    ),
    "data-slot": "sheet-header",
  };

  return useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(defaultProps, props),
    render,
  });
}

export function SheetTitle({ className, ...props }: Drawer.Title.Props): React.ReactElement {
  return (
    <Drawer.Title
      className={cn("pe-8 font-medium text-headline leading-6", className)}
      data-slot="sheet-title"
      {...props}
    />
  );
}

export function SheetDescription({
  className,
  ...props
}: Drawer.Description.Props): React.ReactElement {
  return (
    <Drawer.Description
      className={cn("text-secondary text-xs leading-5", className)}
      data-slot="sheet-description"
      {...props}
    />
  );
}

export function SheetPanel({
  className,
  scrollFade = true,
  render,
  ...props
}: useRender.ComponentProps<"div"> & {
  scrollFade?: boolean;
}): React.ReactElement {
  const defaultProps = {
    className: cn("p-6 in-[[data-slot=sheet-popup]:has([data-slot=sheet-header])]:pt-1", className),
    "data-slot": "sheet-panel",
  };

  return (
    <ScrollArea scrollFade={scrollFade}>
      {useRender({
        defaultTagName: "div",
        props: mergeProps<"div">(defaultProps, props),
        render,
      })}
    </ScrollArea>
  );
}
