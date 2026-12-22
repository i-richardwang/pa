import { LoadingMark } from "@pa/result-view";
import type { BusinessTerm } from "@pa/server/console-protocol";
import { useQuery } from "@tanstack/react-query";
import { ArchiveIcon, PencilIcon, PlusIcon, RotateCcwIcon } from "lucide-react";
import { type ReactElement, useMemo, useState } from "react";
import { errorText } from "#/lib/errors";
import {
  certifiedUnitsQueryOptions,
  termsQueryOptions,
  useSetTermArchivedMutation,
  workspaceQueryOptions,
} from "#/queries";
import {
  buildTermMemberOptions,
  filterBusinessTerms,
  TERM_MEMBER_KIND_LABELS,
} from "#/shared/terms";
import {
  Alert,
  AlertTitle,
  Badge,
  EmptyPanel,
  HeaderTextAction,
  ListControlBar,
  ListControlSearch,
  ListSegment,
  ListSegmentGroup,
  MenuItem,
  PopupSection,
  RowMenu,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  toastMutationFailure,
  toastWithUndo,
  useSetTitlebarActions,
} from "#/ui/index";
import { TermEditorDialog } from "./TermEditorDialog";
import { formatTermAliases, resolveTermMembers } from "./term_helpers";
import { formatAdminDateTime } from "./users_guard";

type TermArchiveFilter = "active" | "archived" | "all";

const ARCHIVE_FILTER_OPTIONS: ReadonlyArray<{ value: TermArchiveFilter; label: string }> = [
  { value: "active", label: "生效中" },
  { value: "archived", label: "已归档" },
  { value: "all", label: "全部" },
];

export function TermsAdminPanel(): ReactElement {
  const [filter, setFilter] = useState<TermArchiveFilter>("active");
  const [keyword, setKeyword] = useState("");
  const [editorState, setEditorState] = useState<{ open: boolean; term: BusinessTerm | null }>({
    open: false,
    term: null,
  });

  const termsQuery = useQuery(termsQueryOptions);
  const workspaceQuery = useQuery(workspaceQueryOptions);
  const unitsQuery = useQuery(certifiedUnitsQueryOptions);
  const archiveMutation = useSetTermArchivedMutation();
  const memberById = useMemo(
    () =>
      new Map(
        buildTermMemberOptions(workspaceQuery.data?.sources ?? [], unitsQuery.data ?? []).map(
          (option) => [option.id, option],
        ),
      ),
    [workspaceQuery.data, unitsQuery.data],
  );

  const error = errorText(termsQuery.error);

  useSetTitlebarActions(
    useMemo(
      () => (
        <HeaderTextAction onClick={() => setEditorState({ open: true, term: null })}>
          <PlusIcon aria-hidden="true" />
          新建术语
        </HeaderTextAction>
      ),
      [],
    ),
  );

  const visibleTerms = useMemo(() => {
    const allTerms = termsQuery.data ?? [];
    const byStatus = allTerms.filter((term) => {
      if (filter === "active") return term.archived_at === null;
      if (filter === "archived") return term.archived_at !== null;
      return true;
    });
    return filterBusinessTerms(byStatus, keyword);
  }, [termsQuery.data, filter, keyword]);

  function handleArchive(term: BusinessTerm): void {
    archiveMutation.mutate(
      { id: term.id, archived: true },
      {
        onSuccess: () => {
          toastWithUndo({
            title: `已归档术语「${term.name}」`,
            undo: () => archiveMutation.mutateAsync({ id: term.id, archived: false }),
          });
        },
        onError: (reason) => toastMutationFailure("归档术语失败", reason),
      },
    );
  }

  function handleRestore(term: BusinessTerm): void {
    archiveMutation.mutate(
      { id: term.id, archived: false },
      {
        onSuccess: () => {
          toastWithUndo({
            title: `已恢复术语「${term.name}」`,
            undo: () => archiveMutation.mutateAsync({ id: term.id, archived: true }),
          });
        },
        onError: (reason) => toastMutationFailure("恢复术语失败", reason),
      },
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <ListControlBar
        left={
          <ListSegmentGroup label="术语状态">
            {ARCHIVE_FILTER_OPTIONS.map((option) => (
              <ListSegment
                key={option.value}
                onClick={() => setFilter(option.value)}
                selected={filter === option.value}
              >
                {option.label}
              </ListSegment>
            ))}
          </ListSegmentGroup>
        }
        right={
          <ListControlSearch
            aria-label="搜索业务术语"
            onValueChange={setKeyword}
            placeholder="搜索术语、别名或定义"
            value={keyword}
          />
        }
      />

      {error ? (
        <Alert variant="error">
          <AlertTitle>{error}</AlertTitle>
        </Alert>
      ) : null}

      {termsQuery.isPending && !termsQuery.data ? (
        <LoadingMark className="py-16" />
      ) : visibleTerms.length === 0 ? (
        <EmptyPanel
          text={
            keyword.trim()
              ? "没有匹配的业务术语"
              : filter === "archived"
                ? "没有已归档的业务术语"
                : "暂无业务术语"
          }
        />
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-[22%]">规范术语</TableHead>
              <TableHead className="w-[38%]">定义与语境</TableHead>
              <TableHead className="w-[24%]">关联成员</TableHead>
              <TableHead className="w-[11%]">更新时间</TableHead>
              <TableHead className="w-[5%]" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {visibleTerms.map((term) => {
              const resolvedMembers = resolveTermMembers(term, memberById);
              const isArchived = term.archived_at !== null;
              return (
                <TableRow key={term.id}>
                  <TableCell className="whitespace-normal align-top">
                    <div className="flex min-w-0 flex-col gap-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-book text-primary text-xs">{term.name}</span>
                        {isArchived ? <Badge>已归档</Badge> : null}
                      </div>
                      {term.aliases.length > 0 ? (
                        <span className="text-secondary text-2xs">
                          也叫：{formatTermAliases(term.aliases)}
                        </span>
                      ) : null}
                    </div>
                  </TableCell>
                  <TableCell className="whitespace-normal align-top text-primary">
                    <p>{term.definition}</p>
                    {term.context ? (
                      <p className="mt-1 text-secondary text-2xs leading-5">语境：{term.context}</p>
                    ) : null}
                  </TableCell>
                  <TableCell className="whitespace-normal align-top">
                    <div className="flex flex-wrap gap-1">
                      {resolvedMembers.length > 0 ? (
                        resolvedMembers.map((member) =>
                          member.offline ? (
                            <Badge key={member.id} variant="warning">
                              {`${member.title} · 已下线`}
                            </Badge>
                          ) : (
                            <Badge key={member.id}>
                              {member.kind
                                ? `${TERM_MEMBER_KIND_LABELS[member.kind]} · ${member.title}`
                                : member.title}
                            </Badge>
                          ),
                        )
                      ) : (
                        <span className="text-secondary">—</span>
                      )}
                    </div>
                  </TableCell>
                  <TableCell className="align-top text-secondary tabular-nums">
                    {formatAdminDateTime(term.updated_at)}
                  </TableCell>
                  <TableCell className="px-1.5 align-top">
                    <RowMenu label={`术语操作：${term.name}`}>
                      <MenuItem onClick={() => setEditorState({ open: true, term })}>
                        <PencilIcon aria-hidden="true" />
                        编辑术语
                      </MenuItem>
                      <PopupSection>
                        {isArchived ? (
                          <MenuItem onClick={() => handleRestore(term)}>
                            <RotateCcwIcon aria-hidden="true" />
                            恢复术语
                          </MenuItem>
                        ) : (
                          <MenuItem onClick={() => handleArchive(term)}>
                            <ArchiveIcon aria-hidden="true" />
                            归档术语
                          </MenuItem>
                        )}
                      </PopupSection>
                    </RowMenu>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}

      <TermEditorDialog
        onOpenChange={(open) => setEditorState((prev) => ({ ...prev, open }))}
        open={editorState.open}
        term={editorState.term}
      />
    </div>
  );
}
