import { CheckIcon, CopyIcon } from "lucide-react";
import * as React from "react";
import { useCopyToClipboard } from "#/lib/clipboard";
import { cn } from "#/lib/cn";
import { Button, type ButtonProps } from "#/ui/primitives/button";
import { toastManager } from "#/ui/primitives/toast";
import * as Magpie from "#/ui/primitives/magpie/components/ui/index";

type CopyButtonProps = Omit<ButtonProps, "children" | "onClick" | "unavailable"> & {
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
  const notice = React.useRef<string | undefined>(undefined);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 复制内容变化时清除上一份内容的回执
  React.useLayoutEffect(
    () => () => {
      if (notice.current) toastManager.close(notice.current);
      notice.current = undefined;
    },
    [value],
  );

  const { copyToClipboard, isCopied } = useCopyToClipboard(value, (ok) => {
    if (notice.current) toastManager.close(notice.current);
    notice.current = toastManager.add({
      type: ok ? "success" : "error",
      priority: ok ? "low" : "high",
      title: ok ? copiedLabel : "复制失败，请检查剪贴板权限",
      description: label.replace(/^复制/, "") || undefined,
    });
  });
  const tooltip = hint ?? (iconOnly && !props.title ? label : undefined);
  const button = (
    <Button
      aria-label={props["aria-label"] ?? label}
      className={cn("[&_svg]:size-4", className)}
      data-copied={isCopied || undefined}
      onClick={() => void copyToClipboard()}
      size={size ?? (iconOnly ? "icon-sm" : "default")}
      variant={variant}
      {...props}
    >
      {isCopied ? <CheckIcon aria-hidden="true" /> : <CopyIcon aria-hidden="true" />}
      {iconOnly ? null : responsiveLabel ? (
        <span className="hidden sm:inline">{label}</span>
      ) : (
        label
      )}
    </Button>
  );

  return tooltip ? <Magpie.Tooltip content={tooltip}>{button}</Magpie.Tooltip> : button;
}
