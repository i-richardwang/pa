import type { CertifiedUnitView } from "@pa/kernel/protocol";
import { LoadingMark } from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import { PlayIcon } from "lucide-react";
import { type ReactElement, useMemo, useState } from "react";
import { errorText } from "#/lib/errors";
import { certifiedUnitsQueryOptions } from "#/queries";
import { Alert, AlertTitle, EmptyPanel, Input, ScrollArea } from "#/ui/index";

export function filterUnits(units: readonly CertifiedUnitView[], keyword: string) {
  const needle = keyword.trim().toLowerCase();
  if (!needle) return [...units];
  return units.filter((unit) =>
    `${unit.title} ${unit.id} ${unit.description ?? ""}`.toLowerCase().includes(needle),
  );
}

/** Without a configured agent, Studio runs certified units directly at their latest clock. */
export function QuickLauncher({
  onRun,
  runningId,
}: {
  onRun: (unitId: string) => void;
  runningId: string | null;
}): ReactElement {
  const units = useQuery(certifiedUnitsQueryOptions);
  const [keyword, setKeyword] = useState("");
  const visible = useMemo(() => filterUnits(units.data ?? [], keyword), [units.data, keyword]);
  const error = errorText(units.error);

  return (
    <section aria-label="官方积木速选" className="flex min-h-0 flex-1 flex-col">
      <header className="flex flex-col gap-2 border-trans-10 border-b px-3 py-3">
        <p className="text-secondary text-2xs leading-5">
          未配置内置智能体，可直接运行官方积木；调整观察时点与参数后可存为卡片。
        </p>
        <Input
          aria-label="搜索官方积木"
          onChange={(event) => setKeyword(event.target.value)}
          placeholder="搜索官方积木"
          size="sm"
          type="search"
          value={keyword}
        />
      </header>
      <ScrollArea className="min-h-0 flex-1" scrollFade>
        <div className="flex flex-col gap-1 p-2">
          {error ? (
            <Alert variant="error">
              <AlertTitle>{error}</AlertTitle>
            </Alert>
          ) : null}
          {units.isPending ? <LoadingMark className="py-10" /> : null}
          {units.data && visible.length === 0 ? <EmptyPanel text="没有匹配的官方积木" /> : null}
          {visible.map((unit) => (
            <button
              className="group flex w-full flex-col gap-0.5 rounded-md px-2.5 py-2 text-left hover:bg-trans-5 disabled:opacity-60"
              disabled={runningId !== null}
              key={unit.id}
              onClick={() => onRun(unit.id)}
              type="button"
            >
              <span className="flex items-center gap-1.5 font-book text-primary text-xs">
                <span className="min-w-0 flex-1 truncate">{unit.title}</span>
                {runningId === unit.id ? (
                  <LoadingMark className="size-3" />
                ) : (
                  <PlayIcon
                    aria-hidden="true"
                    className="size-3 opacity-0 group-hover:opacity-100"
                  />
                )}
              </span>
              {unit.description ? (
                <span className="line-clamp-2 text-secondary text-2xs leading-5">
                  {unit.description}
                </span>
              ) : null}
            </button>
          ))}
        </div>
      </ScrollArea>
      <footer className="border-trans-10 border-t px-3 py-2 text-secondary text-2xs">
        共 {units.data?.length ?? 0} 个官方积木
      </footer>
    </section>
  );
}
