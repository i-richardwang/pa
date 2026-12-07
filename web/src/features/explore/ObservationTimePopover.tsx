import type { TimeSpec, Wave } from "@pa/semantic";
import { CheckIcon, LayersIcon } from "lucide-react";
import type * as React from "react";
import {
  Button,
  Input,
  Popover,
  PopoverListRow,
  PopoverPopup,
  PopoverTrigger,
  PopupSection,
  PopupTitle,
  popoverListCheck,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  ToggleGroup,
  ToggleGroupItem,
  toastManager,
} from "#/ui/index";
import { OBSERVATION_MODE_LABELS } from "#/ui/kit/time_presentation";

type ObservationSelection = Extract<TimeSpec, { kind: "observation" }>["selection"];

export function ObservationTimePopover({
  open,
  onOpenChange,
  selection,
  sortedWaves,
  safeAnchor,
  single,
  compact,
  onCommit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  selection: ObservationSelection;
  sortedWaves: readonly Wave[];
  safeAnchor: string;
  single: boolean;
  compact: boolean;
  onCommit: (next: TimeSpec) => boolean;
}): React.ReactElement {
  const toggleWaveInOccurrences = (waveId: string) => {
    if (selection.kind !== "occurrences") return;
    const current = selection.ids;
    const exists = current.includes(waveId);
    if (exists && current.length <= 1) {
      toastManager.add({ type: "info", title: "请至少保留一个观测期次" });
      return;
    }
    const nextIds = exists ? current.filter((id) => id !== waveId) : [...current, waveId];
    onCommit({ kind: "observation", selection: { kind: "occurrences", ids: nextIds } });
  };

  return (
    <Popover onOpenChange={onOpenChange} open={open}>
      <PopoverTrigger
        render={
          <Button
            aria-label="观测期次设置"
            className="min-w-0"
            size={compact ? "compact" : "default"}
            variant="subtle"
          />
        }
      >
        <LayersIcon aria-hidden="true" className="size-3.5 shrink-0" />
        <span className="truncate">{OBSERVATION_MODE_LABELS[selection.kind]}</span>
      </PopoverTrigger>
      <PopoverPopup align="start" side="top" width="picker">
        <div className="flex flex-col gap-2 p-2">
          <PopupTitle>观测期次</PopupTitle>
          <ToggleGroup
            aria-label="观测期次选择方式"
            bordered
            columns={3}
            onValueChange={(vals) => {
              const mode = vals[0] as ObservationSelection["kind"] | undefined;
              if (!mode) return;
              if (mode === "latest") {
                onCommit({ kind: "observation", selection: { kind: "latest" } });
              } else if (mode === "occurrence") {
                const fallbackId = sortedWaves.at(-1)?.id ?? "";
                if (fallbackId) {
                  onCommit({
                    kind: "observation",
                    selection: { kind: "occurrence", id: fallbackId },
                  });
                }
              } else if (mode === "as_of") {
                const fallbackDate = sortedWaves.at(-1)?.date ?? `${safeAnchor}-01`;
                onCommit({
                  kind: "observation",
                  selection: { kind: "as_of", date: fallbackDate },
                });
              } else if (mode === "last_n" && !single) {
                onCommit({ kind: "observation", selection: { kind: "last_n", count: 3 } });
              } else if (mode === "occurrences" && !single) {
                const latestWave = sortedWaves.at(-1);
                if (latestWave) {
                  onCommit({
                    kind: "observation",
                    selection: { kind: "occurrences", ids: [latestWave.id] },
                  });
                }
              } else if (mode === "trend" && !single) {
                onCommit({ kind: "observation", selection: { kind: "trend" } });
              }
            }}
            value={
              selection.kind === "latest" ||
              selection.kind === "occurrence" ||
              selection.kind === "as_of"
                ? [selection.kind]
                : []
            }
          >
            <ToggleGroupItem className="h-7 text-2xs" value="latest">
              最新期次
            </ToggleGroupItem>
            <ToggleGroupItem
              className="h-7 text-2xs"
              disabled={sortedWaves.length === 0}
              value="occurrence"
            >
              指定期次
            </ToggleGroupItem>
            <ToggleGroupItem className="h-7 text-2xs" value="as_of">
              截至日期
            </ToggleGroupItem>
          </ToggleGroup>

          {!single ? (
            <ToggleGroup
              aria-label="多期次方式"
              bordered
              columns={3}
              onValueChange={(vals) => {
                const mode = vals[0] as "last_n" | "occurrences" | "trend" | undefined;
                if (!mode) return;
                if (mode === "last_n") {
                  onCommit({ kind: "observation", selection: { kind: "last_n", count: 3 } });
                } else if (mode === "occurrences") {
                  const latestWave = sortedWaves.at(-1);
                  if (latestWave) {
                    onCommit({
                      kind: "observation",
                      selection: { kind: "occurrences", ids: [latestWave.id] },
                    });
                  }
                } else if (mode === "trend") {
                  onCommit({ kind: "observation", selection: { kind: "trend" } });
                }
              }}
              value={
                selection.kind === "last_n" ||
                selection.kind === "occurrences" ||
                selection.kind === "trend"
                  ? [selection.kind]
                  : []
              }
            >
              <ToggleGroupItem className="h-7 text-2xs" value="last_n">
                最近多期
              </ToggleGroupItem>
              <ToggleGroupItem
                className="h-7 text-2xs"
                disabled={sortedWaves.length === 0}
                value="occurrences"
              >
                自选多期
              </ToggleGroupItem>
              <ToggleGroupItem className="h-7 text-2xs" value="trend">
                日期区间
              </ToggleGroupItem>
            </ToggleGroup>
          ) : null}

          {selection.kind === "occurrence" ? (
            <PopupSection label="选择期次">
              <div className="max-h-44 overflow-y-auto">
                {sortedWaves.map((wave) => (
                  <PopoverListRow
                    detail={wave.date}
                    key={wave.id}
                    onClick={() =>
                      onCommit({
                        kind: "observation",
                        selection: {
                          kind: "occurrence",
                          id: wave.id,
                          ...(selection.compare_id && selection.compare_id !== wave.id
                            ? { compare_id: selection.compare_id }
                            : {}),
                        },
                      })
                    }
                    selected={selection.id === wave.id}
                    trailing={popoverListCheck(selection.id === wave.id)}
                  >
                    {wave.title}
                  </PopoverListRow>
                ))}
              </div>
              {!single && sortedWaves.length > 1 ? (
                <PopupSection label="对比期次（可选）">
                  <Select
                    onValueChange={(next) => {
                      const compareId =
                        typeof next === "string" && next !== "__none__" ? next : undefined;
                      onCommit({
                        kind: "observation",
                        selection: {
                          kind: "occurrence",
                          id: selection.id,
                          ...(compareId ? { compare_id: compareId } : {}),
                        },
                      });
                    }}
                    value={selection.compare_id ?? "__none__"}
                  >
                    <SelectTrigger aria-label="对比期次" size="sm">
                      <SelectValue>
                        {selection.compare_id
                          ? (sortedWaves.find((w) => w.id === selection.compare_id)?.title ??
                            "对比期次")
                          : "无对比"}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      <SelectItem value="__none__">无对比</SelectItem>
                      {sortedWaves
                        .filter((w) => w.id !== selection.id)
                        .map((w) => (
                          <SelectItem key={w.id} value={w.id}>
                            {w.title} · {w.date}
                          </SelectItem>
                        ))}
                    </SelectPopup>
                  </Select>
                </PopupSection>
              ) : null}
            </PopupSection>
          ) : null}

          {selection.kind === "occurrences" ? (
            <PopupSection label={`勾选多个期次（已选 ${selection.ids.length} 期）`}>
              <div className="max-h-48 overflow-y-auto">
                {sortedWaves.map((wave) => {
                  const checked = selection.ids.includes(wave.id);
                  return (
                    <PopoverListRow
                      detail={wave.date}
                      key={wave.id}
                      onClick={() => toggleWaveInOccurrences(wave.id)}
                      selected={checked}
                      trailing={
                        checked ? <CheckIcon aria-hidden="true" className="size-3.5" /> : undefined
                      }
                    >
                      {wave.title}
                    </PopoverListRow>
                  );
                })}
              </div>
            </PopupSection>
          ) : null}

          {selection.kind === "last_n" ? (
            <PopupSection label="最近期次数">
              <div className="flex items-center gap-2 px-2 py-1">
                <Input
                  aria-label="最近期次数"
                  className="w-24"
                  max={120}
                  min={1}
                  onChange={(event) => {
                    const parsed = Number.parseInt(event.target.value, 10);
                    if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 120) {
                      onCommit({
                        kind: "observation",
                        selection: { kind: "last_n", count: parsed },
                      });
                    }
                  }}
                  size="sm"
                  type="number"
                  value={selection.count}
                />
                <span className="text-secondary text-2xs">期</span>
              </div>
            </PopupSection>
          ) : null}

          {selection.kind === "as_of" ? (
            <PopupSection label="截至日期">
              <div className="px-2 py-1">
                <Input
                  aria-label="观测截至日期"
                  onChange={(event) => {
                    const date = event.target.value;
                    if (date) {
                      onCommit({ kind: "observation", selection: { kind: "as_of", date } });
                    }
                  }}
                  size="sm"
                  type="date"
                  value={selection.date}
                />
              </div>
            </PopupSection>
          ) : null}

          {selection.kind === "trend" ? (
            <PopupSection label="观测日期区间">
              <div className="flex flex-col gap-2 px-2 py-1">
                <div className="flex items-center gap-2">
                  <span className="w-10 shrink-0 text-secondary text-2xs">起始</span>
                  <Input
                    aria-label="观测起始日期"
                    onChange={(event) => {
                      const from = event.target.value || undefined;
                      if (from && selection.to && from > selection.to) return;
                      onCommit({
                        kind: "observation",
                        selection: {
                          kind: "trend",
                          ...(from ? { from } : {}),
                          ...(selection.to ? { to: selection.to } : {}),
                        },
                      });
                    }}
                    size="sm"
                    type="date"
                    value={selection.from ?? ""}
                  />
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-10 shrink-0 text-secondary text-2xs">结束</span>
                  <Input
                    aria-label="观测结束日期"
                    onChange={(event) => {
                      const to = event.target.value || undefined;
                      if (to && selection.from && selection.from > to) return;
                      onCommit({
                        kind: "observation",
                        selection: {
                          kind: "trend",
                          ...(selection.from ? { from: selection.from } : {}),
                          ...(to ? { to } : {}),
                        },
                      });
                    }}
                    size="sm"
                    type="date"
                    value={selection.to ?? ""}
                  />
                </div>
              </div>
            </PopupSection>
          ) : null}
        </div>
      </PopoverPopup>
    </Popover>
  );
}
