import { LoadingMark } from "@pa/result-view";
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
} from "#/ui/index";
import { AccessPackEditorSheet } from "./AccessPackEditorSheet";
import { type AccessPackCatalogState, summarizeAccessPack } from "./access_packs_helpers";

export function AccessPacksPanel(): ReactElement {
  const packsQuery = useQuery(accessPacksQueryOptions);
  const governanceQuery = useQuery(governanceQueryOptions);
  const deleteMutation = useDeleteAccessPackMutation();

  const [editor, setEditor] = useState<{ open: boolean; pack: AccessPack | null }>({
    open: false,
    pack: null,
  });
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
      <ListScrollBody className="pt-3">
        <div className="flex flex-col gap-5 pb-8">
          <header className="flex flex-wrap items-start justify-between gap-3 px-2">
            <div className="flex min-w-0 flex-col gap-1">
              <h2 className="font-medium text-primary text-xl">数据权限包</h2>
              <p className="text-secondary text-xs leading-5">
                按数据表、可选业务字段与受控实名下钻组合权限包，分配给成员后即刻生效。
              </p>
            </div>
            <Button onClick={() => setEditor({ open: true, pack: null })} variant="primary">
              <PlusIcon aria-hidden="true" />
              新建配置包
            </Button>
          </header>

          {failed ? <LoadFailure error={failed.error} retry={() => void failed.refetch()} /> : null}

          {!packs ? (
            packsQuery.isPending ? (
              <LoadingMark className="py-16" />
            ) : null
          ) : packs.length === 0 ? (
            <EmptyPanel
              action={
                <Button onClick={() => setEditor({ open: true, pack: null })} variant="primary">
                  新建配置包
                </Button>
              }
              description="创建数据权限包后，可在「成员与权限」中为成员分配。"
              text="还没有数据权限包"
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="md:w-[38%]">名称与说明</TableHead>
                  <TableHead className="max-md:hidden">数据表与字段</TableHead>
                  <TableHead className="w-36 max-lg:hidden">实名明细下钻</TableHead>
                  <TableHead className="w-28">已分配成员</TableHead>
                  <TableHead className="w-12" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {packs.map((pack) => {
                  const summary = summarizeAccessPack(pack, catalogSources);
                  return (
                    <OpenRow key={pack.id} onOpen={() => setEditor({ open: true, pack })}>
                      <TableCell className="max-w-0">
                        <RowTitle
                          description={pack.description}
                          title={<RowOpener>{pack.name}</RowOpener>}
                        />
                      </TableCell>
                      <TableCell
                        className="max-w-64 truncate text-secondary max-md:hidden"
                        title={summary.sourceTitles.join("、") || undefined}
                      >
                        {summary.scopeText}
                      </TableCell>
                      <TableCell
                        className="text-secondary max-lg:hidden"
                        title={summary.drilldownTitles.join("、") || undefined}
                      >
                        {summary.drilldownCount > 0 ? (
                          <Badge>{summary.drilldownText}</Badge>
                        ) : (
                          summary.drilldownText
                        )}
                      </TableCell>
                      <TableCell className="text-secondary tabular-nums">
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
                  );
                })}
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
