import { useQuery } from "@tanstack/react-query";
import { type ReactElement, useState } from "react";
import { visibleTermsQueryOptions } from "#/queries";
import { filterBusinessTerms } from "#/shared/terms";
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
  const [picked, setPicked] = useState<string>();
  const rows = filterBusinessTerms(query.data ?? [], frame.keyword);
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
            {rows.map((term) => (
              <AssetRow
                description={term.definition}
                key={term.id}
                onOpen={() => setPicked(term.id)}
                title={term.name}
              >
                <LongTextCell text={term.aliases.join("、")} />
              </AssetRow>
            ))}
          </TableBody>
        </ListTable>
      </ListTab>
      {shown && query.data ? (
        <AssetSheet
          close={() => {
            setPicked(undefined);
            if (linked) onCloseLinked();
          }}
          key={shown}
          navigation={navigation}
          root={{
            kind: "term",
            id: shown,
            title: query.data.find((term) => term.id === shown)?.name ?? "业务术语",
          }}
        />
      ) : null}
    </>
  );
}
