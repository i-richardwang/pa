import { useQuery } from "@tanstack/react-query";
import { ArchiveIcon, BadgeCheckIcon, PlayIcon } from "lucide-react";
import { type ReactElement, useState } from "react";
import { personalMetricsQueryOptions, sessionQueryOptions, useAssetMutation } from "#/queries";
import { useAgentCopilot, useOpenCopilot } from "#/shared/agent/copilot_context";
import { CertifyDialog } from "#/shared/CertifyDialog";
import { matchedDescription, matches } from "#/shared/catalog";
import {
  useOverlayTarget,
  useObjectOverlay,
  Button,
  MenuItem,
  RowMenu,
  TableBody,
  toastManager,
  toastMutationFailure,
  ControlCell,
  ConfirmDialog,
  Tag,
} from "#/ui/index";
import { MetricBrowser } from "./MetricBrowser";
import { AssetRow, MetricList, type TabFrame } from "#/shared/assets/list_kit";
import type { UnitsNavigation } from "#/shared/assets/units_model";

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
  const { enabled } = useAgentCopilot();
  const openCopilot = useOpenCopilot();
  const change = useAssetMutation();

  const [certifying, setCertifying] = useState<PersonalMetric>();
  const [archiving, setArchiving] = useState<PersonalMetric>();
  const { shown, overlay } = useObjectOverlay(certifying, () => setCertifying(undefined));
  const { shown: archiveTitle, onClosed } = useOverlayTarget(archiving?.title);

  const rows = (query.data ?? []).filter((metric) =>
    matches(frame.keyword, metric.title, metric.id, metric.description),
  );

  return (
    <>
      <MetricBrowser
        space="personal"
        rows={rows}
        catalog={query.data}
        navigation={navigation}
        empty={{
          text: "还没有自己的指标",
          description: enabled
            ? "在 AI 助手中派生或新建指标，确认保存后可在这里查看。"
            : "通过已接入的 MCP 客户端派生或新建指标，保存后可在这里查看。",
          action: openCopilot ? (
            <Button onClick={openCopilot} variant="secondary">
              打开 AI 助手
            </Button>
          ) : undefined,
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
                return (
                  <AssetRow
                    opener={current === metric.id ? opener : undefined}
                    description={matchedDescription(
                      frame.keyword,
                      metric.description,
                      metric.title,
                    )}
                    key={metric.id}
                    current={current === metric.id}
                    mark={metric.status === "derived" ? null : <Tag>草稿</Tag>}
                    onOpen={() => read(metric.id)}
                    title={metric.title}
                  >
                    <ControlCell>
                      <RowMenu label={`指标操作：${metric.title}`}>
                        <MenuItem
                          onClick={() =>
                            navigation.runUnit({
                              id: metric.id,
                              version: metric.version,
                              space: "personal",
                            })
                          }
                          icon={<PlayIcon />}
                        >
                          查看数据
                        </MenuItem>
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
      {shown ? <CertifyDialog key={shown.id} overlay={overlay} personal={shown} /> : null}
      <ConfirmDialog
        onClosed={onClosed}
        onOpenChange={(open) => !open && setArchiving(undefined)}
        open={!!archiving}
        busy={change.isPending}
        title={<>归档「{archiveTitle}」？</>}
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
