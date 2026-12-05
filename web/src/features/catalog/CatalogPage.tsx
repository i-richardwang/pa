import { dimensionTypeLabels, formatLabels, LoadingMark, valueBasisLabels } from "@pa/result-view";
import type { BusinessTermDto, CatalogDto } from "@pa/semantic";
import { useQuery } from "@tanstack/react-query";
import { MessageSquarePlusIcon, PlusIcon } from "lucide-react";
import { type ReactElement, useCallback, useMemo, useState } from "react";
import { cn } from "#/lib/cn";
import { errorText } from "#/lib/errors";
import {
  catalogQueryOptions,
  sessionQueryOptions,
  termsQueryOptions,
  useArchiveTermMutation,
  useRestoreTermMutation,
} from "#/queries";
import {
  Alert,
  AlertTitle,
  Badge,
  EmptyPanel,
  HeaderTextAction,
  ListCategoryPill,
  ListControlBar,
  ListControlCategory,
  ListControlSearch,
  ListPageBody,
  ListScrollBody,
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
  useSetStageAside,
  useSetTitlebarActions,
} from "#/ui/index";
import { type CatalogDetail, CatalogProfileAside, MemberTitleCell } from "./CatalogProfile";
import { DimensionValuesDialog, type DimensionValuesTarget } from "./DimensionValuesDialog";
import { FeedbackSubmitDialog } from "./FeedbackSubmitDialog";
import { TermEditorDialog } from "./TermEditorDialog";
import {
  ALL_FILTER,
  filterBusinessTerms,
  filterCatalogDimensions,
  filterCatalogMeasures,
  formatTermAliases,
  resolveTermMembers,
} from "./term_helpers";

export type CatalogTab = "metrics" | "dimensions" | "terms";

export type CatalogPageProps = {
  tab: CatalogTab;
  item?: string;
  onSearchChange: (next: { tab: CatalogTab; item?: string }) => void;
  onExploreMetric: (metricId: string) => void;
};

const TAB_ITEMS: ReadonlyArray<{ value: CatalogTab; label: string }> = [
  { value: "metrics", label: "指标" },
  { value: "dimensions", label: "维度" },
  { value: "terms", label: "业务术语" },
];

export function CatalogPage({
  tab,
  item,
  onSearchChange,
  onExploreMetric,
}: CatalogPageProps): ReactElement {
  const sessionQuery = useQuery(sessionQueryOptions);
  const isAdmin = sessionQuery.data?.principal?.role === "admin";

  const catalogQuery = useQuery(catalogQueryOptions);
  const termsQuery = useQuery(termsQueryOptions({ scope: "catalog" }));
  const archiveMutation = useArchiveTermMutation();
  const restoreMutation = useRestoreTermMutation();

  const catalog = catalogQuery.data ?? null;
  const terms = termsQuery.data ?? catalog?.business_terms ?? [];
  const error = errorText(catalogQuery.error) ?? errorText(termsQuery.error);

  const [domainFilter, setDomainFilter] = useState(ALL_FILTER);
  const [groupFilter, setGroupFilter] = useState(ALL_FILTER);
  const [keyword, setKeyword] = useState("");
  const [valuesTarget, setValuesTarget] = useState<DimensionValuesTarget | null>(null);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [termEditor, setTermEditor] = useState<{ open: boolean; term: BusinessTermDto | null }>({
    open: false,
    term: null,
  });

  const switchTab = useCallback(
    (nextTab: CatalogTab) => {
      onSearchChange({ tab: nextTab });
    },
    [onSearchChange],
  );

  const openMeasure = useCallback(
    (measureId: string) => {
      onSearchChange({ tab: "metrics", item: measureId });
    },
    [onSearchChange],
  );

  const openDimension = useCallback(
    (dimensionId: string) => {
      onSearchChange({ tab: "dimensions", item: dimensionId });
    },
    [onSearchChange],
  );

  const openDomain = useCallback(
    (domainId: string) => {
      onSearchChange({ tab: "metrics", item: domainId });
    },
    [onSearchChange],
  );

  const openTerm = useCallback(
    (termId: string) => {
      onSearchChange({ tab: "terms", item: termId });
    },
    [onSearchChange],
  );

  const clearItem = useCallback(() => {
    onSearchChange({ tab });
  }, [onSearchChange, tab]);

  const handleArchiveTerm = useCallback(
    (term: BusinessTermDto) => {
      archiveMutation.mutate(
        { id: term.id },
        {
          onSuccess: () => {
            if (item === term.id) clearItem();
            toastWithUndo({
              title: `已归档术语「${term.name}」`,
              undo: () => restoreMutation.mutateAsync({ id: term.id }),
            });
          },
          onError: (reason) => toastMutationFailure("归档术语失败", reason),
        },
      );
    },
    [archiveMutation, restoreMutation, item, clearItem],
  );

  const activeDetail = useMemo<CatalogDetail | null>(() => {
    if (!catalog || !item) return null;
    if (tab === "metrics") {
      const measure = catalog.measures.find((candidate) => candidate.id === item);
      if (measure) return { kind: "measure", measure };
      const domain = catalog.domains.find((candidate) => candidate.id === item);
      if (domain) return { kind: "domain", domain };
    }
    if (tab === "dimensions") {
      const dimension = catalog.dimensions.find((candidate) => candidate.id === item);
      if (dimension) return { kind: "dimension", dimension };
    }
    if (tab === "terms") {
      const term = terms.find((candidate) => candidate.id === item);
      if (term) return { kind: "term", term };
    }
    return null;
  }, [catalog, terms, tab, item]);

  useSetStageAside(
    () =>
      activeDetail && catalog ? (
        <CatalogProfileAside
          catalog={catalog}
          detail={activeDetail}
          isAdmin={isAdmin}
          onClose={clearItem}
          onEditTerm={isAdmin ? (target) => setTermEditor({ open: true, term: target }) : undefined}
          onExploreMetric={onExploreMetric}
          onOpenDimension={openDimension}
          onOpenDomain={openDomain}
          onOpenMeasure={openMeasure}
          onOpenTerm={openTerm}
          onOpenValues={setValuesTarget}
          terms={terms}
        />
      ) : null,
    [
      activeDetail,
      catalog,
      isAdmin,
      clearItem,
      onExploreMetric,
      openDimension,
      openDomain,
      openMeasure,
      openTerm,
      terms,
    ],
    clearItem,
    "detail",
    "数据字典详情",
  );

  useSetTitlebarActions(
    () => (
      <div className="flex items-center gap-1">
        <HeaderTextAction onClick={() => setFeedbackOpen(true)}>
          <MessageSquarePlusIcon aria-hidden="true" />
          提交指标/口径反馈
        </HeaderTextAction>
        {isAdmin && tab === "terms" ? (
          <HeaderTextAction onClick={() => setTermEditor({ open: true, term: null })}>
            <PlusIcon aria-hidden="true" />
            新建术语
          </HeaderTextAction>
        ) : null}
      </div>
    ),
    [isAdmin, tab],
  );

  const domainOptions = useMemo(
    () => [
      { value: ALL_FILTER, label: "全部指标域" },
      ...(catalog?.domains ?? []).map((domain) => ({ value: domain.id, label: domain.title })),
    ],
    [catalog],
  );

  const groupOptions = useMemo(
    () => [
      { value: ALL_FILTER, label: "全部维度组" },
      ...(catalog?.dimension_groups ?? []).map((group) => ({
        value: group.id,
        label: group.title,
      })),
    ],
    [catalog],
  );

  const filteredMeasures = useMemo(
    () => filterCatalogMeasures(catalog, domainFilter, keyword),
    [catalog, domainFilter, keyword],
  );
  const filteredDimensions = useMemo(
    () => filterCatalogDimensions(catalog, groupFilter, keyword),
    [catalog, groupFilter, keyword],
  );
  const filteredTerms = useMemo(
    () => filterBusinessTerms(terms, catalog, keyword),
    [terms, catalog, keyword],
  );

  const domainById = useMemo(
    () => new Map((catalog?.domains ?? []).map((domain) => [domain.id, domain])),
    [catalog],
  );
  const groupById = useMemo(
    () => new Map((catalog?.dimension_groups ?? []).map((group) => [group.id, group])),
    [catalog],
  );

  const feedbackDefaultAsk =
    activeDetail?.kind === "measure"
      ? activeDetail.measure.title
      : activeDetail?.kind === "dimension"
        ? activeDetail.dimension.title
        : activeDetail?.kind === "term"
          ? activeDetail.term.name
          : "";

  return (
    <>
      <ListPageBody>
        <ListControlBar
          left={
            <div className="flex flex-wrap items-center gap-2">
              <ListSegmentGroup label="数据字典分类">
                {TAB_ITEMS.map((entry) => (
                  <ListSegment
                    key={entry.value}
                    onClick={() => switchTab(entry.value)}
                    selected={tab === entry.value}
                  >
                    {entry.label}
                  </ListSegment>
                ))}
              </ListSegmentGroup>

              {tab === "metrics" && catalog ? (
                <ListControlCategory
                  aria-label="按指标域筛选"
                  onValueChange={setDomainFilter}
                  options={domainOptions}
                  value={domainFilter}
                />
              ) : null}

              {tab === "dimensions" && catalog ? (
                <ListControlCategory
                  aria-label="按维度组筛选"
                  onValueChange={setGroupFilter}
                  options={groupOptions}
                  value={groupFilter}
                />
              ) : null}
            </div>
          }
          right={
            <ListControlSearch
              aria-label="搜索数据字典"
              onValueChange={setKeyword}
              placeholder={
                tab === "metrics"
                  ? "搜索指标或口径"
                  : tab === "dimensions"
                    ? "搜索维度"
                    : "搜索术语或别名"
              }
              value={keyword}
            />
          }
        />

        <ListScrollBody>
          {error ? (
            <Alert className="mb-4" variant="error">
              <AlertTitle>{error}</AlertTitle>
            </Alert>
          ) : null}

          {catalogQuery.isPending ? (
            <LoadingMark className="py-16" />
          ) : !catalog ? null : tab === "metrics" ? (
            filteredMeasures.length > 0 ? (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-[56%]">指标名称</TableHead>
                    <TableHead className="w-[24%]">指标域</TableHead>
                    <TableHead className="w-[20%]">格式 / 口径</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredMeasures.map((measure) => {
                    const domain = domainById.get(measure.domain);
                    const selected = activeDetail?.kind === "measure" && item === measure.id;
                    return (
                      <TableRow
                        aria-selected={selected}
                        className={cn("cursor-pointer", selected && "bg-pa-surface")}
                        key={measure.id}
                        onClick={() => openMeasure(measure.id)}
                      >
                        <MemberTitleCell
                          description={measure.description}
                          fallback="暂无指标说明"
                          restricted={measure.sensitivity === "restricted"}
                          title={measure.title}
                        />
                        <TableCell className="px-2 py-3">
                          {domain ? (
                            <ListCategoryPill
                              onClick={(event) => {
                                event.stopPropagation();
                                openDomain(domain.id);
                              }}
                            >
                              {domain.title}
                            </ListCategoryPill>
                          ) : (
                            <span className="text-pa-muted">—</span>
                          )}
                        </TableCell>
                        <TableCell className="text-pa-muted text-xs">
                          {formatLabels[measure.format]} · {valueBasisLabels[measure.value_basis]}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            ) : (
              <EmptyPanel
                description={
                  keyword
                    ? "换一个中文名称、口径关键词或同义词后重试。"
                    : "目录仅显示当前账号获准使用的指标。"
                }
                text={keyword ? `没有匹配「${keyword}」的指标` : "当前目录暂无可见指标"}
              />
            )
          ) : tab === "dimensions" ? (
            filteredDimensions.length > 0 ? (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-[58%]">维度名称</TableHead>
                    <TableHead className="w-[24%]">维度组</TableHead>
                    <TableHead className="w-[18%]">类型</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredDimensions.map((dimension) => {
                    const group = groupById.get(dimension.dimension_group);
                    const selected = activeDetail?.kind === "dimension" && item === dimension.id;
                    return (
                      <TableRow
                        aria-selected={selected}
                        className={cn("cursor-pointer", selected && "bg-pa-surface")}
                        key={dimension.id}
                        onClick={() => openDimension(dimension.id)}
                      >
                        <MemberTitleCell
                          description={dimension.description}
                          fallback="暂无维度说明"
                          title={dimension.title}
                        />
                        <TableCell className="px-2 py-3">
                          <ListCategoryPill>{group?.title ?? "其他维度"}</ListCategoryPill>
                        </TableCell>
                        <TableCell className="text-pa-muted text-xs">
                          {dimensionTypeLabels[dimension.type]}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            ) : (
              <EmptyPanel
                description={
                  keyword
                    ? "换一个维度名称或说明关键词后重试。"
                    : "目录仅显示当前账号获准使用的维度。"
                }
                text={keyword ? `没有匹配「${keyword}」的维度` : "当前目录暂无可见维度"}
              />
            )
          ) : (
            <TermsTable
              catalog={catalog}
              filtered={Boolean(keyword.trim())}
              isAdmin={isAdmin}
              onArchive={handleArchiveTerm}
              onEdit={(target) => setTermEditor({ open: true, term: target })}
              onOpenDimension={openDimension}
              onOpenDomain={openDomain}
              onOpenMeasure={openMeasure}
              onSelectTerm={openTerm}
              selectedTermId={activeDetail?.kind === "term" ? item : undefined}
              terms={filteredTerms}
            />
          )}
        </ListScrollBody>
      </ListPageBody>

      <DimensionValuesDialog onClose={() => setValuesTarget(null)} target={valuesTarget} />

      <FeedbackSubmitDialog
        defaultAsk={feedbackDefaultAsk}
        onOpenChange={setFeedbackOpen}
        open={feedbackOpen}
      />

      {isAdmin ? (
        <TermEditorDialog
          catalog={catalog}
          onOpenChange={(open) => setTermEditor((prev) => ({ ...prev, open }))}
          open={termEditor.open}
          term={termEditor.term}
        />
      ) : null}
    </>
  );
}

function TermsTable({
  terms,
  catalog,
  filtered,
  isAdmin,
  selectedTermId,
  onSelectTerm,
  onOpenMeasure,
  onOpenDimension,
  onOpenDomain,
  onEdit,
  onArchive,
}: {
  terms: readonly BusinessTermDto[];
  catalog: CatalogDto;
  filtered: boolean;
  isAdmin: boolean;
  selectedTermId?: string;
  onSelectTerm: (termId: string) => void;
  onOpenMeasure: (measureId: string) => void;
  onOpenDimension: (dimensionId: string) => void;
  onOpenDomain: (domainId: string) => void;
  onEdit: (term: BusinessTermDto) => void;
  onArchive: (term: BusinessTermDto) => void;
}): ReactElement {
  if (terms.length === 0) {
    return filtered ? (
      <EmptyPanel description="清空搜索条件可查看全部业务术语。" text="没有匹配的业务术语" />
    ) : (
      <EmptyPanel
        description="可通过右上角提交口径反馈，或由管理员维护业务术语。"
        text="暂无业务术语"
      />
    );
  }

  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead className="w-[24%]">规范术语</TableHead>
          <TableHead className="w-[44%]">定义与语境</TableHead>
          <TableHead className="w-[27%]">关联成员</TableHead>
          {isAdmin ? <TableHead className="w-[5%]" /> : null}
        </TableRow>
      </TableHeader>
      <TableBody>
        {terms.map((term) => {
          const resolvedMembers = resolveTermMembers(term, catalog);
          const selected = selectedTermId === term.id;
          return (
            <TableRow
              aria-selected={selected}
              className={cn("cursor-pointer", selected && "bg-pa-surface")}
              key={term.id}
              onClick={() => onSelectTerm(term.id)}
            >
              <TableCell className="whitespace-normal align-top">
                <div className="flex min-w-0 flex-col gap-1">
                  <span className="font-medium text-pa-fg text-sm">{term.name}</span>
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
                          {member.title === "已下线成员" ? "已下线" : `${member.title} · 已下线`}
                        </Badge>
                      ) : member.kind === "measure" ? (
                        <ListCategoryPill
                          key={member.id}
                          onClick={(event) => {
                            event.stopPropagation();
                            onOpenMeasure(member.id);
                          }}
                        >
                          {member.title}
                        </ListCategoryPill>
                      ) : member.kind === "dimension" ? (
                        <ListCategoryPill
                          key={member.id}
                          onClick={(event) => {
                            event.stopPropagation();
                            onOpenDimension(member.id);
                          }}
                        >
                          {member.title}
                        </ListCategoryPill>
                      ) : member.kind === "domain" ? (
                        <ListCategoryPill
                          key={member.id}
                          onClick={(event) => {
                            event.stopPropagation();
                            onOpenDomain(member.id);
                          }}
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
              {isAdmin ? (
                <TableCell
                  className="px-1.5 align-top"
                  onClick={(event) => event.stopPropagation()}
                >
                  <RowMenu label={`术语操作：${term.name}`}>
                    <MenuItem onClick={() => onEdit(term)}>编辑术语</MenuItem>
                    <PopupSection>
                      <MenuItem onClick={() => onArchive(term)}>归档术语</MenuItem>
                    </PopupSection>
                  </RowMenu>
                </TableCell>
              ) : null}
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
