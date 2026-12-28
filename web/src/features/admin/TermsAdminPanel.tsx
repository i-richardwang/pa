import type { BusinessTerm } from "@pa/server/console-protocol";
import { useQuery } from "@tanstack/react-query";
import { ArchiveIcon, PencilIcon, PlusIcon, RotateCcwIcon } from "lucide-react";
import { type ReactElement, useMemo, useState } from "react";
import { governanceQueryOptions, termsQueryOptions, useSetTermArchivedMutation } from "#/queries";
import { LoadFailure } from "#/shared/LoadFailure";
import { buildTermMemberOptions, filterBusinessTerms, termMatch } from "#/shared/terms";
import {
  ControlCell,
  EmptyPanel,
  HeaderTextAction,
  ListControlCategory,
  ListCount,
  ListControlBar,
  ListToolGroup,
  ListControlSearch,
  ListReset,
  ListScrollBody,
  MenuItem,
  OpenRow,
  RowMenu,
  RowOpener,
  RowTitle,
  ListTable,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TimeText,
  toastMutationFailure,
  toastWithUndo,
  useSetTitlebarActions,
  Magpie,
} from "#/ui/index";
import { PanelProgress } from "./PanelProgress";
import { TermEditorDialog } from "./TermEditorDialog";
import { formatTermAliases, resolveTermMembers } from "./term_helpers";

type TermArchiveFilter = "active" | "archived" | "all";

const ARCHIVE_FILTER_OPTIONS: ReadonlyArray<{ value: TermArchiveFilter; label: string }> = [
  { value: "active", label: "使用中" },
  { value: "archived", label: "已归档" },
  { value: "all", label: "全部" },
];

export function TermsAdminPanel(): ReactElement {
  const [filter, setFilter] = useState<TermArchiveFilter>("active");
  const [keyword, setKeyword] = useState("");
  const [editor, setEditor] = useState<{ open: boolean; term: BusinessTerm | null }>({
    open: false,
    term: null,
  });

  const termsQuery = useQuery(termsQueryOptions);
  const governanceQuery = useQuery(governanceQueryOptions);
  const archiveMutation = useSetTermArchivedMutation();
  const memberById = useMemo(
    () =>
      new Map(
        buildTermMemberOptions(
          governanceQuery.data?.catalog_sources ?? [],
          governanceQuery.data?.catalog_metrics ?? [],
        ).map((option) => [option.id, option]),
      ),
    [governanceQuery.data?.catalog_sources, governanceQuery.data?.catalog_metrics],
  );

  useSetTitlebarActions(
    useMemo(
      () => (
        <HeaderTextAction
          icon={<PlusIcon />}
          variant="primary"
          onClick={() => setEditor({ open: true, term: null })}
        >
          新建术语
        </HeaderTextAction>
      ),
      [],
    ),
  );

  const visibleTerms = useMemo(() => {
    const byStatus = (termsQuery.data ?? []).filter(
      (term) => filter === "all" || (term.archived_at === null) === (filter === "active"),
    );
    return filterBusinessTerms(byStatus, keyword, memberById);
  }, [termsQuery.data, filter, keyword, memberById]);

  function setArchived(term: BusinessTerm, archived: boolean): void {
    const verb = archived ? "归档" : "恢复";
    archiveMutation.mutate(
      { id: term.id, archived, revision: term.revision },
      {
        onSuccess: (updated) => {
          toastWithUndo({
            title: `已${verb}术语「${term.name}」`,
            undo: () =>
              archiveMutation.mutateAsync({
                id: updated.id,
                archived: !archived,
                revision: updated.revision,
              }),
          });
        },
        onError: (reason) => toastMutationFailure(`${verb}术语失败`, reason),
      },
    );
  }

  return (
    <>
      <ListControlBar
        left={
          <>
            <ListToolGroup label="术语筛选">
              <ListControlCategory
                aria-label="术语状态"
                value={filter}
                onValueChange={setFilter}
                options={ARCHIVE_FILTER_OPTIONS}
              />
            </ListToolGroup>
            {termsQuery.isSuccess && <ListCount shown={visibleTerms.length} unit="个术语" />}
          </>
        }
        right={
          <ListControlSearch
            searching={termsQuery.isPending}
            aria-label="搜索业务术语"
            onValueChange={setKeyword}
            placeholder="搜索术语或定义"
            value={keyword}
          />
        }
      />

      <ListScrollBody resetKey={JSON.stringify([filter, keyword.trim()])}>
        {termsQuery.error ? (
          <div className="mb-4">
            <LoadFailure error={termsQuery.error} retry={() => void termsQuery.refetch()} />
          </div>
        ) : null}

        {termsQuery.error || !termsQuery.data ? (
          termsQuery.isPending ? (
            <PanelProgress />
          ) : null
        ) : visibleTerms.length === 0 ? (
          <EmptyPanel
            action={
              <ListReset
                searched={Boolean(keyword.trim())}
                filtered={filter !== "all" && termsQuery.data.length > 0}
                onReset={() => {
                  setKeyword("");
                  setFilter("all");
                }}
              />
            }
            text={
              keyword.trim()
                ? "没有匹配的术语"
                : filter === "archived"
                  ? "没有已归档的术语"
                  : filter === "active" && termsQuery.data.length > 0
                    ? "没有使用中的术语"
                    : "还没有业务术语"
            }
          />
        ) : (
          <ListTable stack className="table-fixed">
            <TableHeader>
              <TableRow>
                <TableHead className="w-[38%] @xl/admin:w-[30%] @5xl/admin:w-[22%]">术语</TableHead>
                <TableHead>定义</TableHead>
                <TableHead className="w-[24%] @max-3xl/admin:hidden @5xl/admin:w-[31%]">
                  关联
                </TableHead>
                <TableHead className="w-28 @max-xl/admin:hidden">更新</TableHead>
                <TableHead className="w-12" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {visibleTerms.map((term) => {
                const hit = termMatch(term, keyword, memberById);
                return (
                  <OpenRow key={term.id} onOpen={() => setEditor({ open: true, term })}>
                    <TableCell className="min-w-0">
                      <div className="flex min-w-0 items-center gap-2">
                        <RowTitle
                          description={
                            hit && hit.kind !== "definition"
                              ? hit.text
                              : formatTermAliases(term.aliases)
                          }
                          title={<RowOpener>{term.name}</RowOpener>}
                        />
                        {term.archived_at !== null && filter === "all" ? (
                          <Magpie.Tag>已归档</Magpie.Tag>
                        ) : null}
                      </div>
                    </TableCell>
                    <TableCell className="min-w-0">
                      <span
                        className="line-clamp-2 whitespace-normal text-pretty text-secondary text-caption leading-5"
                        title={
                          term.context ? `${term.definition}\n${term.context}` : term.definition
                        }
                      >
                        {hit?.kind === "definition" ? hit.text : term.definition}
                      </span>
                    </TableCell>
                    <TableCell className="min-w-0 @max-3xl/admin:hidden">
                      <TermMembers members={resolveTermMembers(term, memberById)} />
                    </TableCell>
                    <TableCell className="text-secondary text-caption tabular-nums @max-xl/admin:hidden">
                      <TimeText value={term.updated_at} />
                    </TableCell>
                    <ControlCell className="w-12 px-1.5">
                      <RowMenu label={`术语操作：${term.name}`}>
                        <MenuItem
                          onClick={() => setEditor({ open: true, term })}
                          icon={<PencilIcon />}
                        >
                          编辑
                        </MenuItem>
                        {term.archived_at !== null ? (
                          <MenuItem
                            disabled={archiveMutation.isPending}
                            onClick={() => setArchived(term, false)}
                            icon={<RotateCcwIcon />}
                          >
                            恢复
                          </MenuItem>
                        ) : (
                          <MenuItem
                            disabled={archiveMutation.isPending}
                            onClick={() => setArchived(term, true)}
                            icon={<ArchiveIcon />}
                          >
                            归档
                          </MenuItem>
                        )}
                      </RowMenu>
                    </ControlCell>
                  </OpenRow>
                );
              })}
            </TableBody>
          </ListTable>
        )}
      </ListScrollBody>

      <TermEditorDialog
        onOpenChange={(open) => setEditor((current) => ({ ...current, open }))}
        open={editor.open}
        term={editor.term}
      />
    </>
  );
}

function TermMembers({
  members,
}: {
  members: ReturnType<typeof resolveTermMembers>;
}): ReactElement | null {
  if (members.length === 0) return null;
  const offline = members.filter((member) => member.offline).length;
  const titles = members
    .filter((member) => !member.offline)
    .map((member) => member.title)
    .join("、");
  return (
    <div className="flex min-w-0 items-center gap-2">
      <span className="truncate text-secondary text-caption" title={titles}>
        {titles}
      </span>
      {offline > 0 ? <Magpie.Tag tone="warning">{offline} 项已下线</Magpie.Tag> : null}
    </div>
  );
}
