import type { ArtifactView } from "@pa/server/console-protocol";
import { useQuery } from "@tanstack/react-query";
import { ArchiveIcon, PencilIcon, PlayIcon } from "lucide-react";
import { type ReactElement, useMemo, useState } from "react";
import { artifactsQueryOptions, useArchiveArtifactMutation, useAssetMutation } from "#/queries";
import {
  artifactHasDrift,
  artifactMetricSummary,
  artifactModeBadge,
  filterArtifacts,
} from "#/shared/saved_view";
import {
  Badge,
  Button,
  ListControlCategory,
  MenuItem,
  RowMenu,
  ListTable,
  TableBody,
  TableHead,
  TableHeader,
  TableRow,
  TimeText,
  toastMutationFailure,
  toastWithUndo,
  ControlCell,
} from "#/ui/index";
import { ListTab, NameHead, AssetRow, type TabFrame, TextCell, WIDE_ONLY } from "./list_kit";
import { SavedViewDriftSheet, SavedViewEditor } from "./SavedViewDialogs";
import { pinSummary, type UnitsNavigation } from "./units_model";

const OWNERS = [
  { value: "all", label: "全部视图" },
  { value: "self", label: "我创建的" },
  { value: "shared", label: "他人共享" },
] as const;
type Owner = (typeof OWNERS)[number]["value"];

function sharingOf(artifact: ArtifactView): string {
  if (artifact.owner === "shared") return "他人共享";
  return artifact.visibility === "shared" ? "团队共享" : "仅自己";
}

/** What a view shows, in its owner's words or by its metrics; nothing when its name says it already. */
function aboutOf(artifact: ArtifactView): string | undefined {
  const about = artifact.description || artifactMetricSummary(artifact);
  return about === artifact.title ? undefined : about;
}

export function SavedViewsTab({
  frame,
  navigation,
}: {
  frame: TabFrame;
  navigation: UnitsNavigation;
}): ReactElement {
  const artifacts = useQuery(artifactsQueryOptions);
  const change = useAssetMutation();
  const archive = useArchiveArtifactMutation();
  const [owner, setOwner] = useState<Owner>("all");
  const [opened, setOpened] = useState<{ id: string; as: "drift" | "editor" }>();
  const live = useMemo(() => filterArtifacts(artifacts.data ?? [], ""), [artifacts.data]);
  const rows = useMemo(
    () =>
      filterArtifacts(live, frame.keyword).filter(
        (artifact) => owner === "all" || artifact.owner === owner,
      ),
    [live, frame.keyword, owner],
  );
  const target = artifacts.data?.find((artifact) => artifact.id === opened?.id);
  const close = () => setOpened(undefined);

  const archiveView = (artifact: ArtifactView) =>
    archive.mutate(artifact.id, {
      onSuccess: () =>
        toastWithUndo({
          title: `已归档「${artifact.title}」`,
          undo: () => change.mutateAsync({ id: artifact.id, patch: { restore: true } }),
        }),
      onError: (reason) => toastMutationFailure("归档失败", reason),
    });

  return (
    <>
      <ListTab
        empty={{
          description: "在探索中打开一张卡片，点「存为视图」保存。",
          action: (
            <Button onClick={navigation.openStudio} variant="secondary">
              打开探索
            </Button>
          ),
        }}
        filter={
          <ListControlCategory
            aria-label="视图归属"
            onValueChange={setOwner}
            options={OWNERS}
            value={owner}
          />
        }
        frame={frame}
        narrowing={{ value: owner, active: owner !== "all", clear: () => setOwner("all") }}
        noun="已存视图"
        query={artifacts}
        shown={rows.length}
        total={live.length}
      >
        <ListTable stack>
          <TableHeader>
            <TableRow>
              <NameHead>视图</NameHead>
              <TableHead className={WIDE_ONLY}>更新方式</TableHead>
              <TableHead className={WIDE_ONLY}>谁能看</TableHead>
              <TableHead>更新时间</TableHead>
              <TableHead className="p-0" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((artifact) => (
              <AssetRow
                description={aboutOf(artifact)}
                key={artifact.id}
                mark={
                  artifactHasDrift(artifact) ? (
                    <Badge
                      render={
                        <button
                          aria-label={`查看更新：${artifact.title}`}
                          className="pa-focus"
                          onClick={(event) => {
                            event.stopPropagation();
                            setOpened({ id: artifact.id, as: "drift" });
                          }}
                          type="button"
                        />
                      }
                      variant="warning"
                    >
                      有更新
                    </Badge>
                  ) : null
                }
                onOpen={() => navigation.openArtifact(artifact.id)}
                title={artifact.title}
              >
                <TextCell className={WIDE_ONLY}>
                  <span title={pinSummary(artifact)}>{artifactModeBadge(artifact).label}</span>
                </TextCell>
                <TextCell className={WIDE_ONLY}>{sharingOf(artifact)}</TextCell>
                <TextCell>
                  <span className="hidden @max-md/list-table:inline">更新于 </span>
                  <TimeText value={artifact.updated_at} />
                </TextCell>
                <ControlCell>
                  <RowMenu label={`视图操作：${artifact.title}`}>
                    <MenuItem
                      onClick={() => navigation.openArtifact(artifact.id)}
                      icon={<PlayIcon />}
                    >
                      打开视图
                    </MenuItem>
                    {artifact.owner === "self" ? (
                      <>
                        <MenuItem
                          onClick={() => setOpened({ id: artifact.id, as: "editor" })}
                          icon={<PencilIcon />}
                        >
                          编辑
                        </MenuItem>
                        <MenuItem
                          disabled={archive.isPending}
                          onClick={() => archiveView(artifact)}
                          icon={<ArchiveIcon />}
                        >
                          归档
                        </MenuItem>
                      </>
                    ) : null}
                  </RowMenu>
                </ControlCell>
              </AssetRow>
            ))}
          </TableBody>
        </ListTable>
      </ListTab>
      {!target ? null : opened?.as === "drift" ? (
        <SavedViewDriftSheet artifact={target} close={close} />
      ) : (
        <SavedViewEditor artifact={target} close={close} />
      )}
    </>
  );
}
