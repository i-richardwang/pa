import { LoadingMark } from "@pa/result-view";
import type { BusinessTermDto, CatalogDto } from "@pa/semantic";
import { useQuery } from "@tanstack/react-query";
import { ArchiveIcon, PencilIcon, PlusIcon, RotateCcwIcon } from "lucide-react";
import { type ReactElement, useMemo, useState } from "react";
import {
  filterBusinessTerms,
  formatTermAliases,
  resolveTermMembers,
  TermEditorDialog,
} from "#/features/catalog";
import { errorText } from "#/lib/errors";
import { termsQueryOptions, useArchiveTermMutation, useRestoreTermMutation } from "#/queries";
import {
  Alert,
  AlertTitle,
  Badge,
  EmptyPanel,
  HeaderTextAction,
  ListCategoryPill,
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
import { formatAdminDateTime } from "./users_guard";

type TermArchiveFilter = "active" | "archived" | "all";

const ARCHIVE_FILTER_OPTIONS: ReadonlyArray<{ value: TermArchiveFilter; label: string }> = [
  { value: "active", label: "生效中" },
  { value: "archived", label: "已归档" },
  { value: "all", label: "全部" },
];

export function TermsAdminPanel({
  catalog,
  onNavigateCatalog,
}: {
  catalog: CatalogDto | null;
  onNavigateCatalog?: (tab: "metrics" | "dimensions", itemId: string) => void;
}): ReactElement {
  const [filter, setFilter] = useState<TermArchiveFilter>("active");
  const [keyword, setKeyword] = useState("");
  const [editorState, setEditorState] = useState<{ open: boolean; term: BusinessTermDto | null }>({
    open: false,
    term: null,
  });

  const termsQuery = useQuery(termsQueryOptions({ scope: "admin" }));
  const archiveMutation = useArchiveTermMutation();
  const restoreMutation = useRestoreTermMutation();

  const error = errorText(termsQuery.error);

  useSetTitlebarActions(
    () => (
      <HeaderTextAction onClick={() => setEditorState({ open: true, term: null })}>
        <PlusIcon aria-hidden="true" />
        新建术语
      </HeaderTextAction>
    ),
    [],
  );

  const visibleTerms = useMemo(() => {
    const allTerms = termsQuery.data ?? [];
    const byStatus = allTerms.filter((term) => {
      if (filter === "active") return term.archived_at === null;
      if (filter === "archived") return term.archived_at !== null;
      return true;
    });
    return filterBusinessTerms(byStatus, catalog, keyword);
  }, [termsQuery.data, filter, catalog, keyword]);

  function handleArchive(term: BusinessTermDto): void {
    archiveMutation.mutate(
      { id: term.id },
      {
        onSuccess: () => {
          toastWithUndo({
            title: `已归档术语「${term.name}」`,
            undo: () => restoreMutation.mutateAsync({ id: term.id }),
          });
        },
        onError: (reason) => toastMutationFailure("归档术语失败", reason),
      },
    );
  }

  function handleRestore(term: BusinessTermDto): void {
    restoreMutation.mutate(
      { id: term.id },
      {
        onSuccess: () => {
          toastWithUndo({
            title: `已恢复术语「${term.name}」`,
            undo: () => archiveMutation.mutateAsync({ id: term.id }),
          });
        },
        onError: (reason) => toastMutationFailure("恢复术语失败", reason),
      },
    );
  }

  return (
    <div className="flex flex-col gap-4">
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
          description={
            keyword.trim()
              ? "清空关键词或切换状态标签后重试。"
              : filter === "archived"
                ? "当前没有已归档的业务术语。"
                : "点击右上角「新建术语」维护团队通用的业务口径。"
          }
          text={keyword.trim() ? "没有匹配的业务术语" : "暂无业务术语"}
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
              const resolvedMembers = resolveTermMembers(term, catalog);
              const isArchived = term.archived_at !== null;
              return (
                <TableRow key={term.id}>
                  <TableCell className="whitespace-normal align-top">
                    <div className="flex min-w-0 flex-col gap-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-medium text-pa-fg text-sm">{term.name}</span>
                        {isArchived ? <Badge>已归档</Badge> : null}
                      </div>
                      {term.aliases.length > 0 ? (
                        <span className="text-pa-muted text-xs">
                          也叫：{formatTermAliases(term.aliases)}
                        </span>
                      ) : null}
                    </div>
                  </TableCell>
                  <TableCell className="whitespace-normal align-top text-pa-fg text-sm leading-5">
                    <p>{term.definition}</p>
                    {term.context ? (
                      <p className="mt-1 text-pa-muted text-xs leading-5">语境：{term.context}</p>
                    ) : null}
                  </TableCell>
                  <TableCell className="whitespace-normal align-top">
                    <div className="flex flex-wrap gap-1">
                      {resolvedMembers.length > 0 ? (
                        resolvedMembers.map((member) =>
                          member.status === "offline" ? (
                            <Badge key={member.id} variant="warning">
                              {member.title === "已下线成员"
                                ? "已下线"
                                : `${member.title} · 已下线`}
                            </Badge>
                          ) : (member.kind === "measure" || member.kind === "dimension") &&
                            onNavigateCatalog ? (
                            <ListCategoryPill
                              key={member.id}
                              onClick={() =>
                                onNavigateCatalog(
                                  member.kind === "dimension" ? "dimensions" : "metrics",
                                  member.id,
                                )
                              }
                            >
                              {member.title}
                            </ListCategoryPill>
                          ) : (
                            <Badge key={member.id}>{member.title}</Badge>
                          ),
                        )
                      ) : (
                        <span className="text-pa-muted text-xs">无需绑定</span>
                      )}
                    </div>
                  </TableCell>
                  <TableCell className="align-top text-pa-muted text-xs tabular-nums">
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
        catalog={catalog}
        onOpenChange={(open) => setEditorState((prev) => ({ ...prev, open }))}
        open={editorState.open}
        term={editorState.term}
      />
    </div>
  );
}
