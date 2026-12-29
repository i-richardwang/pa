import { useVisitState, useVisitBookmark } from "#/shared/visit_history";
import type { AccessPack } from "@pa/server/console-protocol";
import { useQuery } from "@tanstack/react-query";
import { PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { type ReactElement, useMemo, useState } from "react";
import { normalizeAppError } from "#/lib/errors";
import {
  accessPacksQueryOptions,
  governanceQueryOptions,
  useDeleteAccessPackMutation,
} from "#/queries";
import { matchedDescription, matches } from "#/shared/catalog";
import { LoadFailure } from "#/shared/LoadFailure";
import {
  useOverlayTarget,
  ControlCell,
  EmptyPanel,
  HeaderTextAction,
  ListControlBar,
  ListToolGroup,
  ListControlCategory,
  ListControlSearch,
  ListCount,
  ListReset,
  ListScrollBody,
  MenuItem,
  OpenRow,
  PopupSection,
  RowMenu,
  RowOpener,
  RowTitle,
  ListTable,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  toastManager,
  toastMutationFailure,
  useSetTitlebarActions,
  ConfirmDialog,
} from "#/ui/index";
import { AccessPackEditorSheet } from "./AccessPackEditorSheet";
import { type AccessPackCatalogState, summarizeAccessPack } from "./access_packs_helpers";
import { PanelProgress } from "./PanelProgress";

const FILTERS = [
  { value: "all", label: "全部权限包" },
  { value: "assigned", label: "已分配" },
  { value: "unused", label: "未分配" },
  { value: "drilldown", label: "含明细" },
  { value: "personal", label: "含实名明细" },
] as const;

export function AccessPacksPanel(): ReactElement {
  const packsQuery = useQuery(accessPacksQueryOptions);
  const governanceQuery = useQuery(governanceQueryOptions);
  const deleteMutation = useDeleteAccessPackMutation();

  const [editor, setEditor] = useState<{ pack: AccessPack | null } | null>(null);
  const bookmark = useVisitBookmark("AccessPacksPanel");
  const [filter, setFilter] = useVisitState<(typeof FILTERS)[number]["value"]>(
    "AccessPacksPanel.filter",
    "all",
  );
  const [keyword, setKeyword] = useVisitState("AccessPacksPanel.keyword", "");
  const [deleteTarget, setDeleteTarget] = useState<AccessPack | null>(null);
  const { shown: deleting, onClosed } = useOverlayTarget(deleteTarget);

  const catalogSources = governanceQuery.error ? undefined : governanceQuery.data?.catalog_sources;
  const catalogState = useMemo<AccessPackCatalogState>(() => {
    if (catalogSources !== undefined) {
      return { status: "ready", sources: catalogSources };
    }
    if (governanceQuery.error) {
      return {
        status: "failed",
        error: governanceQuery.error,
        retry: () => {
          void governanceQuery.refetch();
        },
      };
    }
    return { status: "loading" };
  }, [catalogSources, governanceQuery.error, governanceQuery.refetch]);
  const packs = packsQuery.error ? undefined : packsQuery.data;
  const failed = [packsQuery, governanceQuery].find((query) => query.error);
  const summaries = useMemo(
    () =>
      (packs ?? []).map((pack) => ({ pack, summary: summarizeAccessPack(pack, catalogSources) })),
    [packs, catalogSources],
  );
  const scopeUnavailable =
    catalogState.status === "loading"
      ? "正在核对"
      : catalogState.status === "failed"
        ? "无法核对"
        : undefined;
  const detailFilter = filter === "drilldown" || filter === "personal";
  const rows = summaries.filter(({ pack, summary }) => {
    if (filter === "assigned" && !pack.user_count) return false;
    if (filter === "unused" && pack.user_count) return false;
    if (detailFilter && (!catalogSources || !summary.drilldownCount)) return false;
    if (filter === "personal" && !summary.hasPersonalDetails) return false;
    return matches(
      keyword,
      pack.name,
      pack.description,
      ...(catalogSources ? summary.sourceTitles : []),
    );
  });
  const checkingMatches =
    (Boolean(keyword.trim()) || detailFilter) && catalogState.status === "loading";

  useSetTitlebarActions(
    useMemo(
      () => (
        <HeaderTextAction
          icon={<PlusIcon />}
          variant="primary"
          onClick={() => setEditor({ pack: null })}
        >
          新建权限包
        </HeaderTextAction>
      ),
      [],
    ),
  );

  async function handleConfirmDelete(): Promise<void> {
    if (!deleteTarget || deleteMutation.isPending) return;
    try {
      await deleteMutation.mutateAsync({
        id: deleteTarget.id,
        revision: deleteTarget.revision,
      });
      toastManager.add({
        type: "success",
        title: `已删除数据权限包「${deleteTarget.name}」`,
      });
      setDeleteTarget(null);
    } catch (reason) {
      toastMutationFailure("删除数据权限包失败", reason);
      const { status } = normalizeAppError(reason);
      if (status === 404 || status === 409) setDeleteTarget(null);
    }
  }

  return (
    <>
      <ListControlBar
        left={
          packsQuery.isPending || packs?.length ? (
            <>
              <ListToolGroup variant="quiet" label="权限包筛选">
                <ListControlCategory
                  aria-label="权限包筛选"
                  options={FILTERS}
                  value={filter}
                  onValueChange={setFilter}
                />
              </ListToolGroup>
              {packs && !checkingMatches && !(scopeUnavailable && detailFilter) ? (
                <ListCount shown={rows.length} unit="个" />
              ) : null}
            </>
          ) : null
        }
        right={
          packsQuery.isPending || packs?.length || keyword ? (
            <ListControlSearch
              searching={packsQuery.isPending || checkingMatches}
              aria-label="搜索数据权限包"
              onValueChange={setKeyword}
              placeholder="搜索权限包或数据表"
              value={keyword}
            />
          ) : null
        }
      />
      <ListScrollBody bookmark={bookmark} resetKey={JSON.stringify([filter, keyword.trim()])}>
        <div className="flex flex-col gap-4">
          {failed ? <LoadFailure error={failed.error} retry={() => void failed.refetch()} /> : null}

          {checkingMatches || packsQuery.isPending ? (
            <PanelProgress />
          ) : !packs ? null : packs.length === 0 ? (
            <EmptyPanel
              description="选择数据表并设置字段权限，再到「成员与权限」分配。"
              text="还没有数据权限包"
            />
          ) : rows.length === 0 ? (
            <EmptyPanel
              action={
                <ListReset
                  searched={Boolean(keyword.trim())}
                  filtered={filter !== "all"}
                  onReset={() => {
                    setKeyword("");
                    setFilter("all");
                  }}
                />
              }
              text={
                catalogState.status === "failed"
                  ? detailFilter
                    ? "无法核对明细权限"
                    : "包名和说明中没有匹配项"
                  : "没有匹配的数据权限包"
              }
            />
          ) : (
            <ListTable className="table-fixed">
              <TableHeader>
                <TableRow>
                  <TableHead className="@xl/admin:w-[40%]">权限包</TableHead>
                  <TableHead className="@max-xl/admin:hidden">数据表与字段</TableHead>
                  <TableHead className="w-36 @max-3xl/admin:hidden">明细权限</TableHead>
                  <TableHead className="w-20 text-right @xl/admin:w-28">成员数</TableHead>
                  <TableHead className="w-12" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map(({ pack, summary }) => (
                  <OpenRow key={pack.id} onOpen={() => setEditor({ pack })}>
                    <TableCell>
                      <RowTitle
                        description={
                          <>
                            <span className="block truncate">
                              {matchedDescription(keyword, pack.description, pack.name) ??
                                (catalogSources && !matches(keyword, pack.name)
                                  ? summary.sourceTitles.find((title) => matches(keyword, title))
                                  : undefined)}
                            </span>
                            <span className="@xl/admin:hidden">
                              {scopeUnavailable ??
                                (summary.sourceCount
                                  ? `${summary.sourceCount} 张表 · ${summary.hasPersonalDetails ? "含实名明细" : summary.drilldownCount > 0 ? "可看明细" : "仅汇总"}`
                                  : "未授权任何表")}
                            </span>
                          </>
                        }
                        title={<RowOpener>{pack.name}</RowOpener>}
                      />
                    </TableCell>
                    <TableCell
                      className="max-w-64 truncate text-secondary @max-xl/admin:hidden"
                      title={summary.sourceTitles.join("、") || undefined}
                    >
                      <span className="block truncate">
                        {scopeUnavailable ?? summary.scopeText}
                      </span>
                      {!scopeUnavailable && summary.sourceCount > 0 ? (
                        <span className="block text-xs @3xl/admin:hidden">
                          {summary.hasPersonalDetails
                            ? "含实名明细"
                            : summary.drilldownCount
                              ? "可看明细"
                              : "仅汇总"}
                        </span>
                      ) : null}
                    </TableCell>
                    <TableCell
                      className="text-secondary @max-3xl/admin:hidden"
                      title={summary.drilldownTitles.join("、") || undefined}
                    >
                      {scopeUnavailable ? (
                        "—"
                      ) : summary.drilldownCount > 0 ? (
                        <span className="font-medium text-primary">
                          {summary.hasPersonalDetails ? "含实名明细" : summary.drilldownText}
                        </span>
                      ) : summary.sourceCount ? (
                        summary.drilldownText
                      ) : (
                        "—"
                      )}
                    </TableCell>
                    <TableCell className="text-right text-secondary tabular-nums">
                      {pack.user_count} 人
                    </TableCell>
                    <ControlCell className="w-12 px-1.5">
                      <RowMenu label={`权限包操作：${pack.name}`}>
                        <MenuItem onClick={() => setEditor({ pack })} icon={<PencilIcon />}>
                          编辑
                        </MenuItem>
                        <PopupSection>
                          <MenuItem
                            variant="danger"
                            onClick={() => setDeleteTarget(pack)}
                            icon={<Trash2Icon />}
                          >
                            删除
                          </MenuItem>
                        </PopupSection>
                      </RowMenu>
                    </ControlCell>
                  </OpenRow>
                ))}
              </TableBody>
            </ListTable>
          )}
        </div>
      </ListScrollBody>

      <AccessPackEditorSheet
        catalogState={catalogState}
        onOpenChange={(open) => !open && setEditor(null)}
        open={editor != null}
        pack={editor?.pack ?? null}
      />

      <ConfirmDialog
        onClosed={onClosed}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        open={deleteTarget !== null}
        busy={deleteMutation.isPending}
        title={deleting ? `删除「${deleting.name}」？` : "删除权限包"}
        description={
          deleting && deleting.user_count > 0
            ? `当前有 ${deleting.user_count} 名成员绑定了该数据权限包，删除后会立即移除这些成员的对应访问权限，且不可撤销。`
            : "删除后该数据权限包无法恢复，请确认不再需要。"
        }
        confirmLabel="删除权限包"
        onConfirm={() => void handleConfirmDelete()}
        variant="danger"
      />
    </>
  );
}
