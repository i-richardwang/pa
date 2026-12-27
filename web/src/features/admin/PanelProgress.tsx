import type { ReactElement } from "react";
import { Magpie } from "#/ui/index";

export function PanelProgress({ updating = false }: { updating?: boolean }): ReactElement {
  return updating ? (
    <div className="pointer-events-none sticky top-11 z-10 flex h-0 justify-center">
      <output className="flex h-fit items-center gap-2 rounded-full border border-hairline bg-raised px-3 py-1.5 text-caption shadow-control">
        <Magpie.Spinner size="sm" />
        正在更新，仍显示上次结果
      </output>
    </div>
  ) : (
    <div className="grid place-items-center py-16">
      <Magpie.Spinner aria-label="正在读取" size="lg" />
    </div>
  );
}
