import { useQuery } from "@tanstack/react-query";
import { ArchiveIcon, BadgeCheckIcon, PlayIcon, SparklesIcon } from "lucide-react";
import { type ReactElement, useState } from "react";
import {
  certifiedUnitsQueryOptions,
  personalMetricsQueryOptions,
  sessionQueryOptions,
  useAssetMutation,
  useRunQueryMutation,
} from "#/queries";
import { useAgentCopilot } from "#/shared/agent/copilot_context";
import { changeText } from "#/shared/ChangeList";
import { CrystallizeDialog } from "#/shared/CrystallizeDialog";
import { matches } from "#/shared/catalog";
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
  MenuItem,
  RowMenu,
  Table,
  TableBody,
  TableHead,
  TableHeader,
  TableRow,
  toastManager,
  toastMutationFailure,
  ControlCell,
} from "#/ui/index";
import { AssetSheet } from "./AssetSheet";
import { ListTab, LongTextCell, NameHead, AssetRow, type TabFrame, WIDE_ONLY } from "./list_kit";
import { type AssetPage, UNSEEN_METRIC_TITLE, type UnitsNavigation } from "./units_model";

type PersonalMetric = { id: string; version: string; title: string };

/** The caller's own metrics: drafts and derivations of official ones, with what each changed. */
export function PersonalTab({
  frame,
  navigation,
}: {
  frame: TabFrame;
  navigation: UnitsNavigation;
}): ReactElement {
  const query = useQuery(personalMetricsQueryOptions);
  const certified = useQuery(certifiedUnitsQueryOptions);
  const admin = useQuery(sessionQueryOptions).data?.principal?.role === "admin";
  const copilot = useAgentCopilot();
  const run = useRunQueryMutation();
  const change = useAssetMutation();
  const [page, setPage] = useState<AssetPage>();
  const [certifying, setCertifying] = useState<PersonalMetric>();
  const [archiving, setArchiving] = useState<PersonalMetric>();

  /** Opens at once and fills in when the numbers to publish it against have been computed. */
  function certify(metric: PersonalMetric): void {
    setCertifying(metric);
    run.mutate(
      { metrics: [{ unit_id: metric.id, version: metric.version }] },
      {
        onError: (reason) => {
          setCertifying(undefined);
          toastMutationFailure("无法计算这项指标", reason);
        },
      },
    );
  }

  const rows = (query.data ?? []).filter((metric) =>
    matches(frame.keyword, metric.title, metric.id, metric.description),
  );
  const titleOf = (id: string) =>
    [...(query.data ?? []), ...(certified.data ?? [])].find((unit) => unit.id === id)?.title;

  return (
    <>
      <ListTab
        empty={{
          text: "还没有自己的指标",
          description: "在探索中调整官方指标的口径后，会保存在这里。",
          action: (
            <Button onClick={navigation.openStudio} variant="secondary">
              打开探索
            </Button>
          ),
        }}
        frame={frame}
        noun="指标"
        query={query}
        shown={rows.length}
        total={query.data?.length ?? 0}
        unit="项指标"
      >
        <Table>
          <TableHeader className="max-lg:hidden">
            <TableRow>
              <NameHead>指标</NameHead>
              <TableHead className={WIDE_ONLY}>基于</TableHead>
              <TableHead className="p-0" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((metric) => {
              const mention = { kind: "metric", id: metric.id, title: metric.title } as const;
              return (
                <AssetRow
                  description={
                    metric.lineage?.patch_summary?.map(changeText).join("；") || metric.description
                  }
                  key={metric.id}
                  mark={metric.status === "derived" ? null : <Badge>草稿</Badge>}
                  onOpen={() => setPage(mention)}
                  title={metric.title}
                >
                  <LongTextCell
                    text={
                      metric.lineage && (titleOf(metric.lineage.parent_id) ?? UNSEEN_METRIC_TITLE)
                    }
                  />
                  <ControlCell>
                    <RowMenu label={`指标操作：${metric.title}`}>
                      <MenuItem onClick={() => navigation.runUnit(metric.id)}>
                        <PlayIcon aria-hidden="true" />
                        查看数据
                      </MenuItem>
                      {copilot.enabled ? (
                        <MenuItem
                          onClick={() => {
                            copilot.addMention(mention);
                            copilot.openCopilot();
                          }}
                        >
                          <SparklesIcon aria-hidden="true" />向 AI 提问
                        </MenuItem>
                      ) : null}
                      {admin ? (
                        <MenuItem disabled={run.isPending} onClick={() => certify(metric)}>
                          <BadgeCheckIcon aria-hidden="true" />
                          存为官方指标
                        </MenuItem>
                      ) : null}
                      <MenuItem onClick={() => setArchiving(metric)}>
                        <ArchiveIcon aria-hidden="true" />
                        归档
                      </MenuItem>
                    </RowMenu>
                  </ControlCell>
                </AssetRow>
              );
            })}
          </TableBody>
        </Table>
      </ListTab>
      {page ? (
        <AssetSheet close={() => setPage(undefined)} navigation={navigation} root={page} />
      ) : null}
      {certifying ? (
        <CrystallizeDialog
          onOpenChange={() => setCertifying(undefined)}
          open
          payload={run.data}
          personal={certifying}
        />
      ) : null}
      <AlertDialog onOpenChange={(open) => !open && setArchiving(undefined)} open={!!archiving}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>归档「{archiving?.title}」？</AlertDialogTitle>
            <AlertDialogDescription>
              归档后不能在控制台恢复。已保存的视图和看板不受影响。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="tertiary" />}>取消</AlertDialogClose>
            <Button
              loading={change.isPending}
              onClick={() =>
                archiving &&
                change.mutate(
                  { id: archiving.id, action: "archivePersonal" },
                  {
                    onError: (reason) => toastMutationFailure("归档失败", reason),
                    onSuccess: () => {
                      toastManager.add({
                        type: "success",
                        title: `已归档「${archiving.title}」`,
                      });
                      setArchiving(undefined);
                    },
                  },
                )
              }
              variant="primary-destructive"
            >
              归档
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}
