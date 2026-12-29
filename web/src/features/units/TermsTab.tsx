import { useVisitState } from "#/shared/visit_history";
import { useQuery } from "@tanstack/react-query";
import { type ReactElement, useMemo } from "react";
import {
  workspaceQueryOptions,
  certifiedUnitsQueryOptions,
  visibleTermsQueryOptions,
} from "#/queries";
import { buildTermMemberOptions, filterBusinessTerms, termMatch } from "#/shared/terms";
import { ListTable, TableBody, TableHead, TableHeader, TableRow } from "#/ui/index";
import { AssetSheet } from "#/shared/assets/AssetSheet";
import {
  ListTab,
  LongTextCell,
  NameHead,
  AssetRow,
  type TabFrame,
  WIDE_ONLY,
} from "#/shared/assets/list_kit";
import type { UnitsNavigation } from "#/shared/assets/units_model";

/** The business glossary. `linked` is the term an address points at, open until it is closed. */
export function TermsTab({
  frame,
  navigation,
  linked,
  onCloseLinked,
}: {
  frame: TabFrame;
  navigation: UnitsNavigation;
  linked?: string;
  onCloseLinked: () => void;
}): ReactElement {
  const query = useQuery(visibleTermsQueryOptions);
  const [picked, setPicked] = useVisitState<string | undefined>("catalog.term", undefined);
  const workspace = useQuery(workspaceQueryOptions);
  const units = useQuery(certifiedUnitsQueryOptions);
  const members = useMemo(
    () =>
      new Map(
        buildTermMemberOptions(workspace.data?.sources ?? [], units.data ?? []).map((option) => [
          option.id,
          option,
        ]),
      ),
    [workspace.data, units.data],
  );
  const rows = filterBusinessTerms(query.data ?? [], frame.keyword, members);
  const shown = picked ?? linked;

  return (
    <>
      <ListTab
        frame={frame}
        noun="业务术语"
        query={query}
        shown={rows.length}
        total={query.data?.length ?? 0}
        unit="个术语"
      >
        <ListTable>
          <TableHeader className={WIDE_ONLY}>
            <TableRow>
              <NameHead>术语</NameHead>
              <TableHead className={WIDE_ONLY}>又称</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((term) => {
              const hit = termMatch(term, frame.keyword, members);
              const alias = hit?.kind === "alias" ? hit.alias : undefined;
              return (
                <AssetRow
                  description={
                    alias ? (
                      <>
                        <span className={WIDE_ONLY}>{term.definition}</span>
                        <span className="@3xl/catalog:hidden">{hit?.text}</span>
                      </>
                    ) : (
                      (hit?.text ?? term.definition)
                    )
                  }
                  key={term.id}
                  onOpen={() => setPicked(term.id)}
                  title={term.name}
                >
                  <LongTextCell text={alias ?? term.aliases.join("、")} />
                </AssetRow>
              );
            })}
          </TableBody>
        </ListTable>
      </ListTab>
      <AssetSheet
        close={() => {
          setPicked(undefined);
          if (linked) onCloseLinked();
        }}
        navigation={navigation}
        root={
          shown && query.data
            ? {
                kind: "term",
                id: shown,
                title: query.data.find((term) => term.id === shown)?.name ?? "业务术语",
              }
            : undefined
        }
      />
    </>
  );
}
