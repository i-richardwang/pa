import { CheckIcon, CopyIcon } from "lucide-react";
import type * as React from "react";
import { useCopyToClipboard } from "#/lib/clipboard";
import { cn } from "#/lib/cn";
import { Button, type ButtonProps } from "#/ui/primitives/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "#/ui/primitives/tooltip";

export type CopyButtonProps = Omit<
  ButtonProps,
  | "children"
  | "onClick"
  | "unavailable"
  | "unavailable"
  | "unavailable"
  | "unavailable"
  | "unavailable"
> & {
  value: string;
  label?: string;
  copiedLabel?: string;
  hint?: string;
  iconOnly?: boolean;
  responsiveLabel?: boolean;
};

export function CopyButton({
  value,
  label = "复制",
  copiedLabel = "已复制",
  hint,
  iconOnly = false,
  responsiveLabel = false,
  variant = "tertiary",
  size,
  className,
  ...props
}: CopyButtonProps): React.ReactElement {
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const visibleText = isCopied ? copiedLabel : label;
  const button = (
    <Button
      aria-label={props["aria-label"] ?? label}
      className={cn("[&_svg]:size-4", className)}
      onClick={() => copyToClipboard(value)}
      size={size ?? (iconOnly ? "icon-sm" : "default")}
      variant={variant}
      {...props}
    >
      {isCopied ? <CheckIcon aria-hidden="true" /> : <CopyIcon aria-hidden="true" />}
      {iconOnly ? null : responsiveLabel ? (
        <span className="hidden sm:inline">{visibleText}</span>
      ) : (
        visibleText
      )}
    </Button>
  );

  if (!hint) return button;

  return (
    <Tooltip>
      <TooltipTrigger render={button} />
      <TooltipPopup>
        <p>{hint}</p>
      </TooltipPopup>
    </Tooltip>
  );
}
