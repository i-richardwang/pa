import type { CatalogDto } from "@pa/semantic";
import type * as React from "react";
import { useMemo, useState } from "react";
import { cn } from "#/lib/cn";
import {
  Autocomplete,
  AutocompleteCollection,
  AutocompleteEmpty,
  AutocompleteGroup,
  AutocompleteGroupLabel,
  AutocompleteItem,
  AutocompleteList,
  AutocompletePopup,
  AutocompleteSearch,
  AutocompleteTrigger,
  Tooltip,
  TooltipPopup,
  TooltipTrigger,
  useAutocompleteFilter,
} from "#/ui/index";

export type PickableMember = {
  id: string;
  kind: "measure" | "dimension";
  title: string;
  description: string;
  groupLabel: string;
  incompatible: boolean;
  incompatibleReason?: string;
  icon?: React.ReactNode;
};

export type MemberGroup = {
  label: string;
  items: PickableMember[];
};

const UNGROUPED_LABEL = "其他";

export function DiamondFilled({ className }: { className?: string }): React.ReactElement {
  return (
    <svg
      aria-hidden="true"
      className={cn("size-4 shrink-0 text-pa-faint", className)}
      fill="none"
      viewBox="0 0 16 16"
      xmlns="http://www.w3.org/2000/svg"
    >
      <path
        d="M3.68478 8.91919C3.1771 8.41151 3.1771 7.5884 3.68478 7.08072L7.08072 3.68478C7.5884 3.1771 8.41151 3.1771 8.91919 3.68478L12.3151 7.08072C12.8228 7.5884 12.8228 8.41151 12.3151 8.91919L8.91919 12.3151C8.41151 12.8228 7.5884 12.8228 7.08072 12.3151L3.68478 8.91919Z"
        fill="currentColor"
      />
    </svg>
  );
}

export function DiamondOutline({ className }: { className?: string }): React.ReactElement {
  return (
    <svg
      aria-hidden="true"
      className={cn("size-4 shrink-0 text-pa-faint", className)}
      fill="none"
      viewBox="0 0 16 16"
      xmlns="http://www.w3.org/2000/svg"
    >
      <path
        clipRule="evenodd"
        d="M7.99995 4.60402L4.60402 7.99995L7.99995 11.3959L11.3959 7.99995L7.99995 4.60402ZM3.68478 7.08072C3.1771 8.41151 3.1771 7.5884 3.68478 8.91919L7.08072 12.3151C7.5884 12.8228 8.41151 12.8228 8.91919 12.3151L12.3151 8.91919C12.8228 8.41151 12.8228 7.5884 12.3151 7.08072L8.91919 3.68478C8.41151 3.1771 7.5884 3.1771 7.08072 3.68478L3.68478 7.08072Z"
        fill="currentColor"
        fillRule="evenodd"
      />
    </svg>
  );
}

export function buildMeasureGroups(
  catalog: CatalogDto,
  candidateIssue?: (metricId: string) => string | undefined,
): MemberGroup[] {
  const domainOrder = catalog.domains.map((domain) => domain.title);
  const domainById = new Map(catalog.domains.map((domain) => [domain.id, domain.title]));
  const items: PickableMember[] = catalog.measures.map((measure) => {
    const reason = candidateIssue?.(measure.id);
    return {
      id: measure.id,
      kind: "measure",
      title: measure.title,
      description: measure.description,
      groupLabel: domainById.get(measure.domain) ?? UNGROUPED_LABEL,
      incompatible: Boolean(reason),
      ...(reason ? { incompatibleReason: reason } : {}),
    };
  });
  return groupMembers(items, domainOrder);
}

export function buildDimensionGroups(
  catalog: CatalogDto,
  candidateIssue?: (dimId: string) => string | undefined,
): MemberGroup[] {
  const groupOrder = catalog.dimension_groups.map((group) => group.title);
  const groupById = new Map(catalog.dimension_groups.map((group) => [group.id, group.title]));
  const items: PickableMember[] = catalog.dimensions.map((dimension) => {
    const reason = candidateIssue?.(dimension.id);
    return {
      id: dimension.id,
      kind: "dimension",
      title: dimension.title,
      description: dimension.description,
      groupLabel: groupById.get(dimension.dimension_group) ?? UNGROUPED_LABEL,
      incompatible: Boolean(reason),
      ...(reason ? { incompatibleReason: reason } : {}),
    };
  });
  return groupMembers(items, groupOrder);
}

function groupMembers(items: PickableMember[], order: readonly string[]): MemberGroup[] {
  const byLabel = new Map<string, PickableMember[]>();
  for (const item of items) {
    const list = byLabel.get(item.groupLabel);
    if (list) list.push(item);
    else byLabel.set(item.groupLabel, [item]);
  }
  const rank = (label: string) => {
    if (label === UNGROUPED_LABEL) return Number.MAX_SAFE_INTEGER;
    const idx = order.indexOf(label);
    return idx >= 0 ? idx : Number.MAX_SAFE_INTEGER - 1;
  };
  return [...byLabel.entries()]
    .sort(([left], [right]) => rank(left) - rank(right))
    .map(([label, groupItems]) => ({ label, items: groupItems }));
}

function MemberItem({
  member,
  chosen,
  onPick,
}: {
  member: PickableMember;
  chosen: boolean;
  onPick: (member: PickableMember) => void;
}): React.ReactElement {
  const state = member.incompatible
    ? (member.incompatibleReason ?? "当前不可用")
    : chosen
      ? "已在当前查询中"
      : "";
  const detail = member.description.trim();
  const item = (
    <AutocompleteItem
      className={state ? "data-disabled:pointer-events-auto" : undefined}
      disabled={Boolean(state)}
      onClick={() => {
        if (!state) onPick(member);
      }}
      value={member}
    >
      {member.icon ?? (member.kind === "measure" ? <DiamondFilled /> : <DiamondOutline />)}
      <span className="min-w-0 flex-1 truncate">{member.title}</span>
      {state ? <span className="sr-only">（{state}）</span> : null}
    </AutocompleteItem>
  );
  if (!state && !detail) return item;
  return (
    <Tooltip>
      <TooltipTrigger render={item} />
      <TooltipPopup align="start" className="max-w-64" side="left">
        <div className="flex flex-col gap-0.5 py-0.5 text-left">
          {state ? <p className="font-medium">{state}</p> : null}
          {detail ? <p className={state ? "opacity-75" : undefined}>{detail}</p> : null}
        </div>
      </TooltipPopup>
    </Tooltip>
  );
}

export function MemberPopover({
  trigger,
  groups,
  selected,
  emptyLabel = "没有可用字段",
  placeholder = "搜索指标或维度",
  extras,
  onPick,
}: {
  trigger: React.ReactElement;
  groups: readonly MemberGroup[];
  selected?: readonly string[];
  emptyLabel?: string;
  placeholder?: string;
  extras?: MemberGroup;
  onPick: (member: PickableMember) => void;
}): React.ReactElement {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const { contains } = useAutocompleteFilter({ sensitivity: "base" });

  const allGroups = useMemo(
    () => (extras?.items.length ? [...groups, extras] : [...groups]),
    [groups, extras],
  );
  const chosenSet = useMemo(() => new Set(selected ?? []), [selected]);

  return (
    <Autocomplete
      filter={(member, input) => {
        const item = member as PickableMember;
        return contains(item.title, input) || contains(item.description, input);
      }}
      itemToStringValue={(member: unknown) => (member as PickableMember).title}
      items={allGroups}
      onOpenChange={setOpen}
      onOpenChangeComplete={() => setQuery("")}
      onValueChange={(next, details) => {
        if (details.reason !== "item-press") setQuery(next);
      }}
      open={open}
      value={query}
    >
      <AutocompleteTrigger render={trigger} />
      <AutocompletePopup align="end" width="picker">
        <AutocompleteSearch aria-label={placeholder} placeholder={placeholder} />
        <AutocompleteEmpty>{emptyLabel}</AutocompleteEmpty>
        <AutocompleteList>
          {(group: MemberGroup) => (
            <AutocompleteGroup items={group.items} key={group.label}>
              <AutocompleteGroupLabel>{group.label}</AutocompleteGroupLabel>
              <AutocompleteCollection>
                {(member: PickableMember) => (
                  <MemberItem
                    chosen={chosenSet.has(member.id)}
                    key={member.id}
                    member={member}
                    onPick={(picked) => {
                      onPick(picked);
                      setOpen(false);
                    }}
                  />
                )}
              </AutocompleteCollection>
            </AutocompleteGroup>
          )}
        </AutocompleteList>
      </AutocompletePopup>
    </Autocomplete>
  );
}
