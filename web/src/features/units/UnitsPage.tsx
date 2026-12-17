import { LoadingMark } from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import { ArchiveIcon, GitForkIcon, PlayIcon } from "lucide-react";
import { type ReactElement, useCallback, useMemo, useState } from "react";
import { errorText } from "#/lib/errors";
import {
  artifactsQueryOptions,
  certifiedUnitsQueryOptions,
  studioContextQueryOptions,
  useArchiveArtifactMutation,
  workspaceQueryOptions,
} from "#/queries";
import {
  Alert,
  AlertTitle,
  Badge,
  Button,
  EmptyPanel,
  ListControlBar,
  ListControlSearch,
  ListPageBody,
  ListScrollBody,
  MenuItem,
  RowMenu,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TextTab,
  TextTabs,
  TextTabsList,
  toastManager,
  useDetachedTabs,
  useSetTitlebarTabs,
} from "#/ui/index";
import {
  artifactHasDrift,
  filterArtifacts,
  filterCertified,
  filterSources,
  pinSummary,
  UNITS_TABS,
  type UnitsTab,
} from "./units_model";

export type UnitsNavigation = {
  runUnit: (unitId: string) => void;
  forkUnit: (unitId: string) => void;
  openArtifact: (artifactId: string) => void;
};

/** 积木库: certified units, the caller's saved cards and the governed data sources they read. */
export function UnitsPage({
  tab,
  onTabChange,
  navigation,
}: {
  tab: UnitsTab;
  onTabChange: (tab: UnitsTab) => void;
  navigation: UnitsNavigation;
}): ReactElement {
  const [keyword, setKeyword] = useState("");
  const { tabProps, panelProps } = useDetachedTabs(tab);
  const revealTab = useCallback((node: HTMLButtonElement | null) => {
    node?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, []);

  useSetTitlebarTabs(
    useMemo(
      () => (
        <TextTabs
          onValueChange={(next) => {
            const entry = UNITS_TABS.find((item) => item.value === next);
            if (entry) onTabChange(entry.value);
          }}
          value={tab}
        >
          <TextTabsList aria-label="积木库" placement="titlebar">
            {UNITS_TABS.map((entry) => (
              <TextTab
                key={entry.value}
                ref={entry.value === tab ? revealTab : undefined}
                value={entry.value}
                {...tabProps(entry.value)}
              >
                {entry.label}
              </TextTab>
            ))}
          </TextTabsList>
        </TextTabs>
      ),
      [onTabChange, revealTab, tab, tabProps],
    ),
  );

  return (
    <ListPageBody>
      <ListControlBar
        right={
          <ListControlSearch
            aria-label="搜索积木库"
            onValueChange={setKeyword}
            placeholder="搜索名称或说明"
            value={keyword}
          />
        }
      />
      <ListScrollBody>
        <div className="outline-none" {...panelProps}>
          {tab === "certified" ? (
            <CertifiedTab keyword={keyword} navigation={navigation} />
          ) : tab === "artifacts" ? (
            <ArtifactsTab keyword={keyword} navigation={navigation} />
          ) : (
            <SourcesTab keyword={keyword} />
          )}
        </div>
      </ListScrollBody>
    </ListPageBody>
  );
}

function QueryState({ error, pending }: { error: unknown; pending: boolean }): ReactElement | null {
  const message = errorText(error);
  if (message) {
    return (
      <Alert variant="error">
        <AlertTitle>{message}</AlertTitle>
      </Alert>
    );
  }
  return pending ? <LoadingMark className="py-16" /> : null;
}

function CertifiedTab({
  keyword,
  navigation,
}: {
  keyword: string;
  navigation: UnitsNavigation;
}): ReactElement {
  const units = useQuery(certifiedUnitsQueryOptions);
  const context = useQuery(studioContextQueryOptions);
  const rows = useMemo(() => filterCertified(units.data ?? [], keyword), [units.data, keyword]);
  if (!units.data) return <QueryState error={units.error} pending={units.isPending} />;
  if (rows.length === 0)
    return <EmptyPanel text={keyword ? "没有匹配的官方积木" : "暂无官方积木"} />;
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>官方积木</TableHead>
          <TableHead>数据源</TableHead>
          <TableHead className="text-right">参数</TableHead>
          <TableHead className="text-right">回归断言</TableHead>
          <TableHead className="w-40" />
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((unit) => (
          <TableRow key={unit.id}>
            <TableCell className="max-w-96 whitespace-normal">
              <div className="flex flex-col gap-0.5">
                <span className="font-book text-primary">{unit.title}</span>
                <span className="font-mono text-secondary text-2xs">
                  {unit.id}@{unit.version}
                </span>
                {unit.description ? (
                  <span className="line-clamp-2 text-secondary text-2xs leading-5">
                    {unit.description}
                  </span>
                ) : null}
              </div>
            </TableCell>
            <TableCell className="max-w-56 whitespace-normal">
              <div className="flex flex-wrap gap-1">
                {unit.sources.map((source) => (
                  <Badge key={source}>{source}</Badge>
                ))}
              </div>
            </TableCell>
            <TableCell className="text-right tabular-nums">{unit.params.length}</TableCell>
            <TableCell className="text-right tabular-nums">{unit.assertion_count}</TableCell>
            <TableCell className="text-right">
              <div className="flex justify-end gap-1">
                <Button onClick={() => navigation.runUnit(unit.id)} size="xs" variant="secondary">
                  <PlayIcon aria-hidden="true" />
                  运行
                </Button>
                {context.data?.agent_enabled ? (
                  <Button onClick={() => navigation.forkUnit(unit.id)} size="xs" variant="tertiary">
                    <GitForkIcon aria-hidden="true" />
                    派生
                  </Button>
                ) : null}
              </div>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function ArtifactsTab({
  keyword,
  navigation,
}: {
  keyword: string;
  navigation: UnitsNavigation;
}): ReactElement {
  const artifacts = useQuery(artifactsQueryOptions);
  const archive = useArchiveArtifactMutation();
  const rows = useMemo(
    () => filterArtifacts(artifacts.data ?? [], keyword),
    [artifacts.data, keyword],
  );
  if (!artifacts.data) return <QueryState error={artifacts.error} pending={artifacts.isPending} />;
  if (rows.length === 0) {
    return (
      <EmptyPanel
        description="在工作台运行分析后，点击「存为卡片」即可保存。"
        text={keyword ? "没有匹配的已存卡片" : "还没有已存卡片"}
      />
    );
  }
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>卡片</TableHead>
          <TableHead>锁定</TableHead>
          <TableHead>可见性</TableHead>
          <TableHead className="w-12" />
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((artifact) => (
          <TableRow key={artifact.id}>
            <TableCell className="max-w-80 whitespace-normal">
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  className="h-auto px-0 py-0 text-left"
                  onClick={() => navigation.openArtifact(artifact.id)}
                  size="xs"
                  variant="tertiary"
                >
                  {artifact.title}
                </Button>
                {artifactHasDrift(artifact) ? <Badge variant="warning">可升级</Badge> : null}
                {artifact.owner === "shared" ? <Badge>他人共享</Badge> : null}
              </div>
            </TableCell>
            <TableCell className="max-w-96 truncate font-mono text-secondary text-2xs">
              {pinSummary(artifact)}
            </TableCell>
            <TableCell className="text-secondary">
              {artifact.visibility === "shared" ? "团队共享" : "仅自己"}
            </TableCell>
            <TableCell className="p-2 text-right">
              <RowMenu label={`卡片操作：${artifact.title}`}>
                <MenuItem onClick={() => navigation.openArtifact(artifact.id)}>
                  <PlayIcon aria-hidden="true" />
                  在工作台打开
                </MenuItem>
                {artifact.owner === "self" ? (
                  <MenuItem
                    disabled={archive.isPending}
                    onClick={() =>
                      archive.mutate(artifact.id, {
                        onSuccess: () =>
                          toastManager.add({
                            type: "success",
                            title: `已归档卡片「${artifact.title}」`,
                          }),
                        onError: (error) =>
                          toastManager.add({
                            type: "error",
                            title: errorText(error) ?? "归档卡片失败",
                          }),
                      })
                    }
                  >
                    <ArchiveIcon aria-hidden="true" />
                    归档卡片
                  </MenuItem>
                ) : null}
              </RowMenu>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function SourcesTab({ keyword }: { keyword: string }): ReactElement {
  const workspace = useQuery(workspaceQueryOptions);
  const rows = useMemo(
    () => filterSources(workspace.data?.sources ?? [], keyword),
    [workspace.data, keyword],
  );
  if (!workspace.data) return <QueryState error={workspace.error} pending={workspace.isPending} />;
  if (rows.length === 0)
    return <EmptyPanel text={keyword ? "没有匹配的数据源" : "暂无可见数据源"} />;
  return (
    <div className="flex flex-col gap-2">
      <p className="text-secondary text-2xs">
        当前发布 <span className="font-mono">{workspace.data.publication_version}</span>
        ；受限字段按你的权限隐藏。
      </p>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>数据源</TableHead>
            <TableHead>时间粒度</TableHead>
            <TableHead>水位</TableHead>
            <TableHead>字段</TableHead>
            <TableHead>受限字段</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((source) => (
            <TableRow key={source.id}>
              <TableCell className="max-w-72 whitespace-normal">
                <div className="flex flex-col gap-0.5">
                  <span className="font-book text-primary">{source.title}</span>
                  <span className="font-mono text-secondary text-2xs">{source.id}</span>
                </div>
              </TableCell>
              <TableCell className="text-secondary">{source.time_grain}</TableCell>
              <TableCell className="font-mono text-secondary tabular-nums">
                {source.watermark ?? "—"}
              </TableCell>
              <TableCell className="max-w-96 whitespace-normal text-secondary text-2xs leading-5">
                {source.columns.map((column) => column.title).join("、")}
              </TableCell>
              <TableCell className="tabular-nums">
                {source.withheld_columns.length > 0 ? (
                  <Badge variant="warning">{source.withheld_columns.length}</Badge>
                ) : (
                  "—"
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
