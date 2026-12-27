import { InboxIcon } from "lucide-react";
import type * as React from "react";
import { Empty } from "#/ui/primitives/magpie/components/ui/index";
export function EmptyPanel({
  text,
  description,
  icon,
  action,
  className,
}: {
  text: string;
  description?: string;
  icon?: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
}): React.ReactElement {
  return (
    <Empty
      title={text}
      description={description}
      icon={icon ?? <InboxIcon />}
      className={className}
    >
      {action}
    </Empty>
  );
}
