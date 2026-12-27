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
import { matches } from "#/shared/catalog";
import { LoadFailure } from "#/shared/LoadFailure";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
  Badge,
  Button,
  ControlCell,
  EmptyPanel,
  HeaderTextAction,
  ListControlBar,
  ListControlSearch,
  ListScrollBody,
  MenuItem,
  OpenRow,
  PopupSection,
  RowMenu,
  RowOpener,
  RowTitle,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  toastManager,
  toastMutationFailure,
  useSetTitlebarActions,
} from "#/ui/index";
import { AccessPackEditorSheet } from "./AccessPackEditorSheet";
import { type AccessPackCatalogState, summarizeAccessPack } from "./access_packs_helpers";
import { PanelProgress } from "./PanelProgress";

export function AccessPacksPanel(): ReactElement {
  const packsQuery = useQuery(accessPacksQueryOptions);
  const governanceQuery = useQuery(governanceQueryOptions);
  const deleteMutation = useDeleteAccessPackMutation();

  const [editor, setEditor] = useState<{ open: boolean; pack: AccessPack | null }>({
    open: false,
    pack: null,
  });
  const [keyword, setKeyword] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<AccessPack | null>(null);

  const catalogSources = governanceQuery.data?.catalog_sources;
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
  const packs = packsQuery.data;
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
  const rows = summaries.filter(({ pack, summary }) =>
    matches(keyword, pack.name, pack.description, ...(catalogSources ? summary.sourceTitles : [])),
  );
  const checkingMatches = Boolean(keyword.trim()) && catalogState.status === "loading";

  useSetTitlebarActions(
    useMemo(
      () => (
        <HeaderTextAction onClick={() => setEditor({ open: true, pack: null })}>
          <PlusIcon aria-hidden="true" />
          新建配置包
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
          packs?.length && !checkingMatches ? (
            <span aria-live="polite" className="px-2 text-secondary text-caption tabular-nums">
              {rows.length === packs.length ? rows.length : `${rows.length} / ${packs.length}`}{" "}
              个权限包
            </span>
          ) : null
        }
        right={
          packsQuery.isPending || packs?.length || keyword ? (
            <ListControlSearch
              aria-label="搜索数据权限包"
              onValueChange={setKeyword}
              placeholder="搜索权限包或数据表"
              value={keyword}
            />
          ) : null
        }
      />
      <ListScrollBody>
        <div className="flex flex-col gap-4">
          {failed ? <LoadFailure error={failed.error} retry={() => void failed.refetch()} /> : null}

          {checkingMatches || packsQuery.isPending ? (
            <PanelProgress />
          ) : !packs ? null : packs.length === 0 ? (
            <EmptyPanel
              description="选择可访问的数据表、业务字段与实名下钻范围，再到「成员与权限」分配。"
              text="还没有数据权限包"
            />
          ) : rows.length === 0 ? (
            <EmptyPanel
              text={
                catalogState.status === "failed" ? "包名和说明中没有匹配项" : "没有匹配的数据权限包"
              }
            />
          ) : (
            <Table className="table-fixed">
              <TableHeader>
                <TableRow>
                  <TableHead className="@xl/admin:w-[40%]">名称与说明</TableHead>
                  <TableHead className="@max-xl/admin:hidden">数据表与字段</TableHead>
                  <TableHead className="w-36 @max-3xl/admin:hidden">实名明细下钻</TableHead>
                  <TableHead className="w-20 text-right @xl/admin:w-28">成员数</TableHead>
                  <TableHead className="w-12" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map(({ pack, summary }) => (
                  <OpenRow key={pack.id} onOpen={() => setEditor({ open: true, pack })}>
                    <TableCell>
                      <RowTitle
                        description={
                          <>
                            <span className="@max-xl/admin:hidden" title={pack.description}>
                              {pack.description}
                            </span>
                            <span className="@xl/admin:hidden">
                              {scopeUnavailable ??
                                (summary.sourceCount
                                  ? `${summary.sourceCount} 张表 · ${summary.drilldownCount > 0 ? "可查实名明细" : "仅看汇总"}`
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
                      {scopeUnavailable ?? summary.scopeText}
                      {!scopeUnavailable && summary.drilldownCount > 0 ? (
                        <span className="block text-xs @3xl/admin:hidden">允许实名下钻</span>
                      ) : null}
                    </TableCell>
                    <TableCell
                      className="text-secondary @max-3xl/admin:hidden"
                      title={summary.drilldownTitles.join("、") || undefined}
                    >
                      {scopeUnavailable ? (
                        "—"
                      ) : summary.drilldownCount > 0 ? (
                        <Badge>{summary.drilldownText}</Badge>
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
                      <RowMenu label={`配置包操作：${pack.name}`}>
                        <MenuItem onClick={() => setEditor({ open: true, pack })}>
                          <PencilIcon aria-hidden="true" />
                          编辑
                        </MenuItem>
                        <PopupSection>
                          <MenuItem onClick={() => setDeleteTarget(pack)}>
                            <Trash2Icon aria-hidden="true" />
                            删除
                          </MenuItem>
                        </PopupSection>
                      </RowMenu>
                    </ControlCell>
                  </OpenRow>
                ))}
              </TableBody>
            </Table>
          )}
        </div>
      </ListScrollBody>

      <AccessPackEditorSheet
        catalogState={catalogState}
        onOpenChange={(open) => setEditor((current) => ({ ...current, open }))}
        open={editor.open}
        pack={editor.pack}
      />

      <AlertDialog
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        open={deleteTarget !== null}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {deleteTarget ? `删除「${deleteTarget.name}」？` : "删除配置包"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {deleteTarget && deleteTarget.user_count > 0
                ? `当前有 ${deleteTarget.user_count} 名成员绑定了该数据权限包，删除后会立即移除这些成员的对应访问权限，且不可撤销。`
                : "删除后该数据权限包无法恢复，请确认不再需要。"}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="tertiary" />}>取消</AlertDialogClose>
            <Button
              loading={deleteMutation.isPending}
              onClick={() => void handleConfirmDelete()}
              variant="primary-destructive"
            >
              删除配置包
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}
