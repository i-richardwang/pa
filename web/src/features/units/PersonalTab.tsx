import { useQuery } from "@tanstack/react-query";
import { ArchiveIcon, BadgeCheckIcon, PlayIcon, SparklesIcon } from "lucide-react";
import { type ReactElement, useState } from "react";
import { personalMetricsQueryOptions, sessionQueryOptions, useAssetMutation } from "#/queries";
import { useAgentCopilot } from "#/shared/agent/copilot_context";
import { CertifyDialog } from "#/shared/CertifyDialog";
import { matches } from "#/shared/catalog";
import {
  Magpie,
  Badge,
  Button,
  MenuItem,
  RowMenu,
  TableBody,
  toastManager,
  toastMutationFailure,
  ControlCell,
} from "#/ui/index";
import { MetricBrowser } from "./MetricBrowser";
import { AssetRow, MetricList, type TabFrame } from "./list_kit";
import type { UnitsNavigation } from "./units_model";

type PersonalMetric = { id: string; version: string; title: string };

/** The caller's own metrics: drafts and derivations of official ones. */
export function PersonalTab({
  frame,
  navigation,
}: {
  frame: TabFrame;
  navigation: UnitsNavigation;
}): ReactElement {
  const query = useQuery(personalMetricsQueryOptions);
  const admin = useQuery(sessionQueryOptions).data?.principal?.role === "admin";
  const copilot = useAgentCopilot();
  const change = useAssetMutation();

  const [certifying, setCertifying] = useState<PersonalMetric>();
  const [archiving, setArchiving] = useState<PersonalMetric>();

  const rows = (query.data ?? []).filter((metric) =>
    matches(frame.keyword, metric.title, metric.id, metric.description),
  );

  return (
    <>
      <MetricBrowser
        rows={rows}
        navigation={navigation}
        empty={{
          text: "还没有自己的指标",
          description: "在探索中派生或新建指标，保存后可在这里查看。",
          action: (
            <Button onClick={navigation.openStudio} variant="secondary">
              打开探索
            </Button>
          ),
        }}
        frame={frame}
        noun="指标"
        query={query}
        total={query.data?.length ?? 0}
        unit="项指标"
      >
        {(current, read, opener) => (
          <MetricList>
            <TableBody>
              {rows.map((metric) => {
                const mention = { kind: "metric", id: metric.id, title: metric.title } as const;
                return (
                  <AssetRow
                    opener={opener}
                    description={
                      metric.description ||
                      (metric.derived_from && `基于「${metric.derived_from.title}」`)
                    }
                    key={metric.id}
                    current={current === metric.id}
                    mark={metric.status === "derived" ? null : <Badge>草稿</Badge>}
                    onOpen={() => read(metric.id)}
                    title={metric.title}
                  >
                    <ControlCell>
                      <RowMenu label={`指标操作：${metric.title}`}>
                        <MenuItem onClick={() => navigation.runUnit(metric.id)} icon={<PlayIcon />}>
                          查看数据
                        </MenuItem>
                        {copilot.enabled ? (
                          <MenuItem
                            onClick={() => {
                              copilot.addMention(mention);
                              copilot.openCopilot();
                            }}
                            icon={<SparklesIcon />}
                          >
                            向 AI 提问
                          </MenuItem>
                        ) : null}
                        {admin ? (
                          <MenuItem onClick={() => setCertifying(metric)} icon={<BadgeCheckIcon />}>
                            发布为官方指标
                          </MenuItem>
                        ) : null}
                        <MenuItem onClick={() => setArchiving(metric)} icon={<ArchiveIcon />}>
                          归档
                        </MenuItem>
                      </RowMenu>
                    </ControlCell>
                  </AssetRow>
                );
              })}
            </TableBody>
          </MetricList>
        )}
      </MetricBrowser>
      {certifying ? (
        <CertifyDialog onOpenChange={() => setCertifying(undefined)} open personal={certifying} />
      ) : null}
      <Magpie.ConfirmDialog
        onOpenChange={(open) => !open && setArchiving(undefined)}
        open={!!archiving}
        busy={change.isPending}
        title={<>归档「{archiving?.title}」？</>}
        description="归档后不能在控制台恢复。已保存的视图和看板不受影响。"
        confirmLabel="归档"
        onConfirm={() =>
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
        variant="danger"
      />
    </>
  );
}
