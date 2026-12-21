import { useQuery } from "@tanstack/react-query";
import { ArchiveIcon, BadgeCheckIcon, PlayIcon } from "lucide-react";
import { type ReactElement, useState } from "react";
import { CrystallizeDialog } from "#/features/studio/CrystallizeDialog";
import { errorText } from "#/lib/errors";
import {
  certifiedUnitsQueryOptions,
  personalMetricsQueryOptions,
  sessionQueryOptions,
  useAssetMutation,
  useRunQueryMutation,
} from "#/queries";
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
  EmptyPanel,
  toastManager,
} from "#/ui/index";
import { MetricDetails } from "./AssetDetails";
import { QueryState } from "./QueryState";
import type { UnitsNavigation } from "./units_model";

type PersonalMetric = { id: string; version: string; title: string };

function failure(reason: unknown): void {
  toastManager.add({ type: "error", title: errorText(reason) ?? "操作失败" });
}

/** The caller's own metrics: drafts and derivations of official ones, with what each changed. */
export function PersonalTab({
  keyword,
  navigation,
}: {
  keyword: string;
  navigation: UnitsNavigation;
}): ReactElement | null {
  const query = useQuery(personalMetricsQueryOptions);
  const certified = useQuery(certifiedUnitsQueryOptions);
  const admin = useQuery(sessionQueryOptions).data?.principal?.role === "admin";
  const run = useRunQueryMutation();
  const change = useAssetMutation();
  const [detail, setDetail] = useState<string>();
  const [certifying, setCertifying] = useState<PersonalMetric>();
  const [archiving, setArchiving] = useState<PersonalMetric>();
  if (!query.data) return <QueryState error={query.error} pending={query.isPending} />;

  const needle = keyword.trim().toLowerCase();
  const rows = query.data.filter(
    (m) => !needle || `${m.title} ${m.id} ${m.description ?? ""}`.toLowerCase().includes(needle),
  );
  const titleOf = (id: string) =>
    [...query.data, ...(certified.data ?? [])].find((u) => u.id === id)?.title;

  return (
    <div className="flex flex-col gap-3">
      {rows.length === 0 ? (
        <EmptyPanel
          description="在探索中基于官方指标派生或调整口径后，新口径会保存为你的个人指标。"
          text={needle ? "没有匹配的个人指标" : "还没有个人指标"}
        />
      ) : null}
      {rows.map((m) => (
        <article
          className="flex flex-wrap items-center gap-3 rounded-xl border border-trans-10 bg-surface-primary p-4 text-xs"
          key={m.id}
        >
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                className="h-auto px-0 py-0 text-left text-sm"
                onClick={() => setDetail(m.id)}
                size="xs"
                variant="tertiary"
              >
                {m.title}
              </Button>
              <Badge>{m.status === "derived" ? "派生" : "草稿"}</Badge>
            </div>
            <span className="font-mono text-2xs text-tertiary">
              {m.id}@{m.version}
            </span>
            {m.lineage ? (
              <p className="text-2xs text-secondary leading-5">
                派生自「{titleOf(m.lineage.parent_id) ?? "已不可见的指标"}」 v
                {m.lineage.parent_version}
                {m.lineage.patch_summary?.length ? `：${m.lineage.patch_summary.join("；")}` : null}
              </p>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <Button onClick={() => navigation.runUnit(m.id)} size="xs" variant="secondary">
              <PlayIcon aria-hidden="true" />
              运行
            </Button>
            {admin ? (
              <Button
                disabled={run.isPending}
                onClick={() =>
                  run.mutate(
                    { metrics: [{ unit_id: m.id, version: m.version }] },
                    { onSuccess: () => setCertifying(m), onError: failure },
                  )
                }
                size="xs"
                variant="tertiary"
              >
                <BadgeCheckIcon aria-hidden="true" />
                转正认证
              </Button>
            ) : null}
            <Button onClick={() => setArchiving(m)} size="xs" variant="tertiary">
              <ArchiveIcon aria-hidden="true" />
              归档
            </Button>
          </div>
        </article>
      ))}
      {detail ? (
        <MetricDetails close={() => setDetail(undefined)} id={detail} navigation={navigation} />
      ) : null}
      {certifying && run.data ? (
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
            <AlertDialogTitle>归档个人指标「{archiving?.title}」？</AlertDialogTitle>
            <AlertDialogDescription>
              归档后它不再出现在指标字典与探索的指标列表中，也不能在控制台恢复；已保存的视图与看板仍按原口径回放。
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
                    onError: failure,
                    onSuccess: () => {
                      toastManager.add({
                        type: "success",
                        title: `已归档个人指标「${archiving.title}」`,
                      });
                      setArchiving(undefined);
                    },
                  },
                )
              }
              variant="primary-destructive"
            >
              确认归档
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </div>
  );
}
