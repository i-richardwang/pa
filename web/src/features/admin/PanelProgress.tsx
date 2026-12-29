import type { ReactElement } from "react";
import { Spinner } from "#/ui/index";

export function PanelProgress({ updating = false }: { updating?: boolean }): ReactElement {
  return updating ? (
    <div className="pointer-events-none sticky top-11 z-10 flex h-0 justify-center">
      <output className="pa-progress flex h-fit items-center gap-2 rounded-full border border-hairline bg-raised px-3 py-1.5 text-caption shadow-control">
        <Spinner size="sm" />
        正在更新，仍显示上次结果
      </output>
    </div>
  ) : (
    <div className="pa-progress grid place-items-center py-16">
      <Spinner aria-label="正在读取" size="lg" />
    </div>
  );
}
