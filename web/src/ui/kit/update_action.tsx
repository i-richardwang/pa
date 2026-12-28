import { ChevronRightIcon } from "lucide-react";
import * as Magpie from "#/ui/primitives/magpie/components/ui/index";

/** Opens the comparison without opening the row or tile behind it. */
export function UpdateAction({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Magpie.Button
      aria-label={label}
      className="pa-update-action"
      icon={<ChevronRightIcon aria-hidden />}
      iconPosition="end"
      onClick={(event) => {
        event.stopPropagation();
        onClick();
      }}
      size="sm"
      variant="ghost"
    >
      有更新
    </Magpie.Button>
  );
}
