import type { ComponentProps } from "react";
import { Toolbar, ToolbarButton } from "#/ui/primitives/magpie/components/ui/index";

export function QueryToolbar(props: Omit<ComponentProps<typeof Toolbar>, "className">) {
  return <Toolbar {...props} className="pa-query-toolbar" />;
}

export function QueryToolbarButton({
  caption,
  icon,
  ...props
}: ComponentProps<typeof ToolbarButton> & { caption: string }) {
  return (
    <ToolbarButton
      {...props}
      icon={
        <span className="pa-tool-key">
          {icon}
          <span>{caption}</span>
        </span>
      }
    />
  );
}
