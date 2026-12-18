import type { ArtifactView, CertifiedUnitView } from "@pa/kernel/protocol";
import { LoadingMark } from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import { BookmarkIcon, PlayIcon } from "lucide-react";
import { type ReactElement, useMemo, useState } from "react";
import { errorText } from "#/lib/errors";
import { artifactsQueryOptions, certifiedUnitsQueryOptions } from "#/queries";
import { Alert, AlertTitle, Badge, EmptyPanel, Input, ScrollArea } from "#/ui/index";
import { artifactLogicLabel } from "../units/units_model";

export function filterUnits(units: readonly CertifiedUnitView[], keyword: string) {
  const needle = keyword.trim().toLowerCase();
  if (!needle) return [...units];
  return units.filter((unit) =>
    `${unit.title} ${unit.id} ${unit.description ?? ""}`.toLowerCase().includes(needle),
  );
}

export function filterSavedArtifacts(artifacts: readonly ArtifactView[], keyword: string) {
  const needle = keyword.trim().toLowerCase();
  return artifacts.filter(
    (artifact) =>
      !artifact.archived &&
      (!needle ||
        `${artifact.title} ${artifact.description ?? ""} ${artifact.logic_pin.unit_id}`
          .toLowerCase()
          .includes(needle)),
  );
}

/** Without a configured agent, Studio runs certified units and replays saved cards directly. */
export function QuickLauncher({
  onRun,
  onRunArtifact,
  runningId,
}: {
  onRun: (unitId: string) => void;
  onRunArtifact: (artifactId: string) => void;
  runningId: string | null;
}): ReactElement {
  const units = useQuery(certifiedUnitsQueryOptions);
  const artifacts = useQuery(artifactsQueryOptions);
  const [keyword, setKeyword] = useState("");
  const visibleUnits = useMemo(() => filterUnits(units.data ?? [], keyword), [units.data, keyword]);
  const activeArtifacts = useMemo(
    () => (artifacts.data ?? []).filter((artifact) => !artifact.archived),
    [artifacts.data],
  );
  const visibleArtifacts = useMemo(
    () => filterSavedArtifacts(activeArtifacts, keyword),
    [activeArtifacts, keyword],
  );
  const error = errorText(units.error) ?? errorText(artifacts.error);

  return (
    <section aria-label="官方积木速选" className="flex min-h-0 flex-1 flex-col">
      <header className="flex flex-col gap-2 border-trans-10 border-b px-3 py-3">
        <p className="text-secondary text-2xs leading-5">
          未配置内置智能体，可直接运行官方积木或重放已存卡片；调整观察时点与参数后可存为新卡片。
        </p>
        <Input
          aria-label="搜索官方积木"
          onChange={(event) => setKeyword(event.target.value)}
          placeholder="搜索官方积木或已存卡片"
          size="sm"
          type="search"
          value={keyword}
        />
      </header>
      <ScrollArea className="min-h-0 flex-1" scrollFade>
        <div className="flex flex-col gap-3 p-2">
          {error ? (
            <Alert variant="error">
              <AlertTitle>{error}</AlertTitle>
            </Alert>
          ) : null}
          {units.isPending ? <LoadingMark className="py-10" /> : null}

          <div className="flex flex-col gap-1">
            <h2 className="px-2.5 pt-1 font-book text-secondary text-2xs">官方积木</h2>
            {units.data && visibleUnits.length === 0 ? (
              <EmptyPanel text="没有匹配的官方积木" />
            ) : null}
            {visibleUnits.map((unit) => (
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

          {activeArtifacts.length > 0 ? (
            <div className="flex flex-col gap-1 border-trans-10 border-t pt-2">
              <h2 className="px-2.5 pt-1 font-book text-secondary text-2xs">已存卡片</h2>
              {visibleArtifacts.length === 0 ? (
                <p className="px-2.5 py-2 text-secondary text-2xs">没有匹配的已存卡片</p>
              ) : null}
              {visibleArtifacts.map((artifact) => (
                <button
                  className="group flex w-full flex-col gap-1 rounded-md px-2.5 py-2 text-left hover:bg-trans-5 disabled:opacity-60"
                  disabled={runningId !== null}
                  key={artifact.id}
                  onClick={() => onRunArtifact(artifact.id)}
                  type="button"
                >
                  <span className="flex items-center gap-1.5 font-book text-primary text-xs">
                    <BookmarkIcon aria-hidden="true" className="size-3 shrink-0 text-secondary" />
                    <span className="min-w-0 flex-1 truncate">{artifact.title}</span>
                    {runningId === artifact.id ? (
                      <LoadingMark className="size-3" />
                    ) : (
                      <PlayIcon
                        aria-hidden="true"
                        className="size-3 opacity-0 group-hover:opacity-100"
                      />
                    )}
                  </span>
                  <span className="flex flex-wrap items-center gap-1 pl-4 text-2xs text-secondary">
                    <Badge>{artifact.visibility === "shared" ? "共享" : "私有"}</Badge>
                    <span className="truncate">{artifactLogicLabel(artifact)}</span>
                  </span>
                </button>
              ))}
            </div>
          ) : null}
        </div>
      </ScrollArea>
      <footer className="border-trans-10 border-t px-3 py-2 text-secondary text-2xs tabular-nums">
        共 {units.data?.length ?? 0} 个官方积木 · {activeArtifacts.length} 张已存卡片
      </footer>
    </section>
  );
}
