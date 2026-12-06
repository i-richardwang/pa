import { dimensionTypeLabels, formatLabels, valueBasisLabels } from "@pa/result-view";
import type { BusinessTermDto, CatalogDto, HierarchyDto } from "@pa/semantic";
import {
  ArrowUpRightIcon,
  BookOpenIcon,
  CompassIcon,
  LayersIcon,
  LockIcon,
  SigmaIcon,
  TagIcon,
} from "lucide-react";
import type { ReactElement } from "react";
import {
  Badge,
  Button,
  InspectorProfileCard,
  InspectorRow,
  InspectorSection,
  ListCategoryPill,
  Popover,
  PopoverListPanel,
  PopoverPopup,
  PopoverTrigger,
  ProfileAside,
  TableCell,
} from "#/ui/index";
import type { DimensionValuesTarget } from "./DimensionValuesDialog";
import {
  type CatalogDimension,
  type CatalogDomain,
  type CatalogMeasure,
  formatTermAliases,
  parseFormulaTokens,
  resolveTermMembers,
} from "./term_helpers";

export type CatalogDetail =
  | { kind: "measure"; measure: CatalogMeasure }
  | { kind: "dimension"; dimension: CatalogDimension }
  | { kind: "domain"; domain: CatalogDomain }
  | { kind: "term"; term: BusinessTermDto };

type DimensionGroupRow = {
  groupId: string;
  groupTitle: string;
  dimensions: Array<{ id: string; title: string }>;
};

function groupCompatibleDimensions(
  catalog: CatalogDto,
  dimensionIds: readonly string[],
): DimensionGroupRow[] {
  const wanted = new Set(dimensionIds);
  const groupTitleById = new Map(catalog.dimension_groups.map((group) => [group.id, group.title]));
  const rows: DimensionGroupRow[] = [];
  const byGroup = new Map<string, DimensionGroupRow>();

  for (const dimension of catalog.dimensions) {
    if (!wanted.has(dimension.id)) continue;
    const groupId = dimension.dimension_group;
    let row = byGroup.get(groupId);
    if (!row) {
      row = {
        groupId,
        groupTitle: groupTitleById.get(groupId) ?? "其他维度",
        dimensions: [],
      };
      byGroup.set(groupId, row);
      rows.push(row);
    }
    row.dimensions.push({ id: dimension.id, title: dimension.title });
  }
  return rows;
}

function resolveTimeContractSummary(measure: CatalogMeasure, catalog: CatalogDto): string {
  const parts: string[] = [];
  if (measure.feasibility.monthly) parts.push("支持按月分析");
  if (measure.feasibility.year_scoped) parts.push("限同一年度内聚合");
  if (measure.feasibility.explicit) parts.push("需显式指定比较期间");
  const observationId = measure.time_constraints?.observation_dimension;
  if (observationId) {
    const observationTitle = catalog.dimensions.find((dim) => dim.id === observationId)?.title;
    if (observationTitle) parts.push(`按「${observationTitle}」期次观察`);
  } else if (measure.feasibility.calendar && parts.length === 0) {
    parts.push("按日历月统计");
  }
  return parts.length > 0 ? parts.join("、") : "标准期间口径";
}

function resolveTimeSourceContext(
  domain: CatalogDomain | undefined,
  catalog: CatalogDto,
): string | null {
  if (!domain) return null;
  const ctx = catalog.time_context[domain.time_source];
  if (!ctx) return null;
  if (ctx.actualThrough && ctx.availableThrough && ctx.actualThrough !== ctx.availableThrough) {
    return `实际截至 ${ctx.actualThrough}（可用至 ${ctx.availableThrough}）`;
  }
  if (ctx.actualThrough) return `数据截至 ${ctx.actualThrough}`;
  if (ctx.availableThrough) return `数据可用至 ${ctx.availableThrough}`;
  return null;
}

function resolveHierarchyLabel(hierarchy: HierarchyDto, catalog: CatalogDto): string {
  const dimensionById = new Map(catalog.dimensions.map((dim) => [dim.id, dim.title]));
  const levels = hierarchy.levels
    .map((levelId) => dimensionById.get(levelId))
    .filter((title): title is string => Boolean(title));
  const chain = levels.join(" → ");
  if (hierarchy.title && chain) return `${hierarchy.title}（${chain}）`;
  return hierarchy.title || chain || "多级层级";
}

export function MemberTitleCell({
  title,
  description,
  fallback,
  restricted = false,
}: {
  title: string;
  description?: string;
  fallback: string;
  restricted?: boolean;
}): ReactElement {
  return (
    <TableCell className="whitespace-normal">
      <div className="flex min-w-0 flex-col gap-0.5">
        <div className="flex min-w-0 items-center gap-1.5 font-medium text-pa-fg text-sm">
          <span className="truncate">{title}</span>
          {restricted ? (
            <LockIcon
              aria-label="受限指标"
              className="size-3.5 shrink-0 text-pa-muted"
              role="img"
            />
          ) : null}
        </div>
        <p className="line-clamp-2 text-pa-muted text-sm">{description || fallback}</p>
      </div>
    </TableCell>
  );
}

function FormulaRow({
  measure,
  catalog,
  onOpenMeasure,
}: {
  measure: CatalogMeasure;
  catalog: CatalogDto;
  onOpenMeasure: (measureId: string) => void;
}): ReactElement | null {
  const tokens = parseFormulaTokens(measure, catalog.measures);
  if (!tokens) return null;

  return (
    <section
      aria-label="指标计算公式"
      className="flex flex-wrap items-center gap-1.5 px-2 pt-1 pb-2"
      data-slot="formula-row"
    >
      {tokens.map((token) => {
        if (token.kind === "member") {
          return (
            <ListCategoryPill key={token.key} onClick={() => onOpenMeasure(token.measureId)}>
              {token.title}
            </ListCategoryPill>
          );
        }
        if (token.kind === "internal") {
          return (
            <ListCategoryPill absent key={token.key}>
              {token.title}
            </ListCategoryPill>
          );
        }
        return (
          <span className="text-pa-muted text-sm" key={token.key}>
            {token.text}
          </span>
        );
      })}
    </section>
  );
}

function DimensionsRow({
  groups,
  onOpenDimension,
}: {
  groups: DimensionGroupRow[];
  onOpenDimension: (dimensionId: string) => void;
}): ReactElement | null {
  const count = groups.reduce((total, row) => total + row.dimensions.length, 0);
  if (count === 0) return null;

  return (
    <InspectorRow label="可用维度">
      <Popover>
        <PopoverTrigger render={<ListCategoryPill />}>{count} 个</PopoverTrigger>
        <PopoverPopup align="end" width="list">
          <PopoverListPanel>
            <ul className="flex flex-col gap-2 px-1 py-1 text-sm leading-5">
              {groups.map((row) => (
                <li className="flex flex-col gap-1" key={row.groupId}>
                  <span className="font-medium text-pa-muted text-xs">{row.groupTitle}</span>
                  <div className="flex flex-wrap gap-1">
                    {row.dimensions.map((dimension) => (
                      <ListCategoryPill
                        key={dimension.id}
                        onClick={() => onOpenDimension(dimension.id)}
                      >
                        {dimension.title}
                      </ListCategoryPill>
                    ))}
                  </div>
                </li>
              ))}
            </ul>
          </PopoverListPanel>
        </PopoverPopup>
      </Popover>
    </InspectorRow>
  );
}

export function CatalogProfileAside({
  detail,
  catalog,
  terms,
  isAdmin,
  onClose,
  onOpenMeasure,
  onOpenDimension,
  onOpenDomain,
  onOpenTerm,
  onOpenValues,
  onExploreMetric,
  onEditTerm,
}: {
  detail: CatalogDetail;
  catalog: CatalogDto;
  terms: readonly BusinessTermDto[];
  isAdmin: boolean;
  onClose: () => void;
  onOpenMeasure: (measureId: string) => void;
  onOpenDimension: (dimensionId: string) => void;
  onOpenDomain: (domainId: string) => void;
  onOpenTerm: (termId: string) => void;
  onOpenValues: (target: DimensionValuesTarget) => void;
  onExploreMetric: (metricId: string) => void;
  onEditTerm?: (term: BusinessTermDto) => void;
}): ReactElement {
  return (
    <ProfileAside closeLabel="关闭详情" label="数据字典详情" onClose={onClose}>
      {detail.kind === "measure" ? (
        <MeasureProfileBody
          catalog={catalog}
          measure={detail.measure}
          onExploreMetric={onExploreMetric}
          onOpenDimension={onOpenDimension}
          onOpenDomain={onOpenDomain}
          onOpenMeasure={onOpenMeasure}
          onOpenTerm={onOpenTerm}
          terms={terms}
        />
      ) : detail.kind === "dimension" ? (
        <DimensionProfileBody
          catalog={catalog}
          dimension={detail.dimension}
          onOpenTerm={onOpenTerm}
          onOpenValues={onOpenValues}
          terms={terms}
        />
      ) : detail.kind === "domain" ? (
        <DomainProfileBody
          catalog={catalog}
          domain={detail.domain}
          onOpenDimension={onOpenDimension}
          onOpenMeasure={onOpenMeasure}
        />
      ) : (
        <TermProfileBody
          catalog={catalog}
          isAdmin={isAdmin}
          onEditTerm={onEditTerm}
          onOpenDimension={onOpenDimension}
          onOpenDomain={onOpenDomain}
          onOpenMeasure={onOpenMeasure}
          term={detail.term}
        />
      )}
    </ProfileAside>
  );
}

function RelatedTermsSection({
  terms,
  onOpenTerm,
}: {
  terms: readonly BusinessTermDto[];
  onOpenTerm: (termId: string) => void;
}): ReactElement | null {
  if (terms.length === 0) return null;
  return (
    <InspectorSection title="相关业务术语">
      <ul className="flex flex-col gap-2 text-sm leading-5">
        {terms.map((term) => (
          <li className="rounded-lg bg-pa-canvas px-3 py-2" key={term.id}>
            <button
              className="pa-focus cursor-pointer text-left font-medium text-pa-fg hover:underline"
              onClick={() => onOpenTerm(term.id)}
              type="button"
            >
              {term.name}
            </button>
            <p className="mt-0.5 text-pa-muted text-xs leading-5">{term.definition}</p>
          </li>
        ))}
      </ul>
    </InspectorSection>
  );
}

function MeasureProfileBody({
  measure,
  catalog,
  terms,
  onOpenMeasure,
  onOpenDimension,
  onOpenDomain,
  onOpenTerm,
  onExploreMetric,
}: {
  measure: CatalogMeasure;
  catalog: CatalogDto;
  terms: readonly BusinessTermDto[];
  onOpenMeasure: (measureId: string) => void;
  onOpenDimension: (dimensionId: string) => void;
  onOpenDomain: (domainId: string) => void;
  onOpenTerm: (termId: string) => void;
  onExploreMetric: (metricId: string) => void;
}): ReactElement {
  const domain = catalog.domains.find((candidate) => candidate.id === measure.domain);
  const compatibleGroups = groupCompatibleDimensions(catalog, measure.feasibility.dimensions);
  const dimensionTitleById = new Map(catalog.dimensions.map((dim) => [dim.id, dim.title]));
  const measureTitleById = new Map(catalog.measures.map((item) => [item.id, item.title]));
  const incompatible = measure.feasibility.incompatible_dimensions;
  const timeContextText = resolveTimeSourceContext(domain, catalog);
  const relatedTerms = terms.filter(
    (term) => !term.archived_at && term.members.includes(measure.id),
  );

  return (
    <>
      <InspectorProfileCard
        action={
          <Button onClick={() => onExploreMetric(measure.id)} size="compact" variant="filled">
            <CompassIcon aria-hidden="true" />
            用此指标新建探索
          </Button>
        }
        description={measure.description}
        icon={<SigmaIcon />}
        title={measure.title}
      >
        <FormulaRow catalog={catalog} measure={measure} onOpenMeasure={onOpenMeasure} />
        {domain ? (
          <InspectorRow label="指标域">
            <ListCategoryPill onClick={() => onOpenDomain(domain.id)}>
              {domain.title}
            </ListCategoryPill>
          </InspectorRow>
        ) : null}
        <DimensionsRow groups={compatibleGroups} onOpenDimension={onOpenDimension} />
        <InspectorRow label="数值格式">
          {`${formatLabels[measure.format]} · ${measure.decimals} 位小数`}
        </InspectorRow>
        <InspectorRow label="取值口径">{valueBasisLabels[measure.value_basis]}</InspectorRow>
        <InspectorRow label="时间约定">{resolveTimeContractSummary(measure, catalog)}</InspectorRow>
        {timeContextText ? <InspectorRow label="数据时效">{timeContextText}</InspectorRow> : null}
        <InspectorRow label="敏感级别">
          <Badge variant={measure.sensitivity === "restricted" ? "warning" : "default"}>
            {measure.sensitivity === "restricted" ? "受限" : "公开"}
          </Badge>
        </InspectorRow>
        <InspectorRow label="结构占比">
          {measure.capabilities.percent_of_total ? "支持" : "不支持"}
        </InspectorRow>
        <InspectorRow label="构成记录下钻">
          {measure.drilldown_available ? "支持（需实名权限）" : "不支持"}
        </InspectorRow>
      </InspectorProfileCard>

      {measure.guards.length > 0 ? (
        <InspectorSection title="最小样本与隐私保护">
          <ul className="flex flex-col gap-1.5 px-2 text-pa-fg text-sm leading-5">
            {measure.guards.map((guard) => {
              const supportTitle = guard.support_metric
                ? (measureTitleById.get(guard.support_metric) ?? "关联样本指标")
                : "对应样本量";
              return (
                <li
                  className="rounded-lg bg-pa-canvas px-3 py-2 text-xs leading-5"
                  key={`${guard.kind}:${guard.support_metric ?? "sample"}:${guard.threshold}`}
                >
                  当「{supportTitle}」低于{" "}
                  <strong className="font-medium">{guard.threshold}</strong>{" "}
                  时，结果单元将触发隐私保护并隐藏数值与明细。
                </li>
              );
            })}
          </ul>
        </InspectorSection>
      ) : null}

      {incompatible.length > 0 ? (
        <InspectorSection collapsible title={`不兼容维度（${incompatible.length}）`}>
          <ul className="flex flex-col gap-1.5 px-2 text-sm leading-5">
            {incompatible.map((item) => {
              const title = dimensionTitleById.get(item.dimension);
              if (!title) return null;
              return (
                <li className="rounded-lg bg-pa-canvas px-3 py-2" key={item.dimension}>
                  <button
                    className="pa-focus cursor-pointer font-medium text-pa-fg text-xs hover:underline"
                    onClick={() => onOpenDimension(item.dimension)}
                    type="button"
                  >
                    {title}
                  </button>
                  <p className="mt-0.5 text-pa-muted text-xs leading-5">{item.reason}</p>
                </li>
              );
            })}
          </ul>
        </InspectorSection>
      ) : null}

      {measure.ai_context ? (
        <InspectorSection title="口径补充说明">
          <p className="px-2 text-pa-muted text-sm leading-6">{measure.ai_context}</p>
        </InspectorSection>
      ) : null}

      <RelatedTermsSection onOpenTerm={onOpenTerm} terms={relatedTerms} />
    </>
  );
}

function DimensionProfileBody({
  dimension,
  catalog,
  terms,
  onOpenValues,
  onOpenTerm,
}: {
  dimension: CatalogDimension;
  catalog: CatalogDto;
  terms: readonly BusinessTermDto[];
  onOpenValues: (target: DimensionValuesTarget) => void;
  onOpenTerm: (termId: string) => void;
}): ReactElement {
  const group = catalog.dimension_groups.find((item) => item.id === dimension.dimension_group);
  const labelDimension = dimension.entity_label
    ? catalog.dimensions.find((item) => item.id === dimension.entity_label)
    : undefined;
  const hierarchies = dimension.hierarchies
    .map((hierarchyId) => catalog.hierarchies.find((item) => item.id === hierarchyId))
    .filter((item): item is HierarchyDto => Boolean(item));
  const relatedTerms = terms.filter(
    (term) => !term.archived_at && term.members.includes(dimension.id),
  );

  return (
    <>
      <InspectorProfileCard
        action={
          <Button
            onClick={() =>
              onOpenValues({
                dimension: dimension.id,
                title: dimension.title,
                valueOrder: dimension.value_order,
              })
            }
            size="compact"
            variant="default"
          >
            查看可选值
          </Button>
        }
        description={dimension.description}
        icon={<TagIcon />}
        title={dimension.title}
      >
        {group ? <InspectorRow label="维度组">{group.title}</InspectorRow> : null}
        <InspectorRow label="类型">{dimensionTypeLabels[dimension.type]}</InspectorRow>
        {labelDimension ? (
          <InspectorRow label="配套展示维度">{labelDimension.title}</InspectorRow>
        ) : null}
        <InspectorRow label="数值区间筛选">
          {dimension.numeric_filterable ? "支持" : "不支持"}
        </InspectorRow>
        {hierarchies.length > 0 ? (
          <InspectorRow label="所属层级">
            {hierarchies.map((item) => resolveHierarchyLabel(item, catalog)).join("；")}
          </InspectorRow>
        ) : null}
        {dimension.value_order?.length ? (
          <InspectorRow label="预设排序">
            {dimension.value_order.map(String).join("、")}
          </InspectorRow>
        ) : null}
      </InspectorProfileCard>

      {dimension.user_note || dimension.ai_context || dimension.dimension_kind === "overlapping" ? (
        <InspectorSection title="使用说明">
          <div className="flex flex-col gap-2 px-2 text-pa-muted text-sm leading-6">
            {dimension.dimension_kind === "overlapping" ? (
              <p>
                <Badge>多值重叠维度，不可直接求和占比</Badge>
              </p>
            ) : null}
            {dimension.user_note ? <p>{dimension.user_note}</p> : null}
            {dimension.ai_context && dimension.ai_context !== dimension.user_note ? (
              <p>{dimension.ai_context}</p>
            ) : null}
          </div>
        </InspectorSection>
      ) : null}

      <RelatedTermsSection onOpenTerm={onOpenTerm} terms={relatedTerms} />
    </>
  );
}

function DomainProfileBody({
  domain,
  catalog,
  onOpenMeasure,
  onOpenDimension,
}: {
  domain: CatalogDomain;
  catalog: CatalogDto;
  onOpenMeasure: (measureId: string) => void;
  onOpenDimension: (dimensionId: string) => void;
}): ReactElement {
  const domainMeasures = catalog.measures.filter((measure) => measure.domain === domain.id);
  const dimensionIds = [
    ...new Set(domainMeasures.flatMap((measure) => measure.feasibility.dimensions)),
  ];
  const compatibleGroups = groupCompatibleDimensions(catalog, dimensionIds);
  const timeContextText = resolveTimeSourceContext(domain, catalog);

  return (
    <>
      <InspectorProfileCard
        description={domain.description}
        icon={<LayersIcon />}
        title={domain.title}
      >
        <DimensionsRow groups={compatibleGroups} onOpenDimension={onOpenDimension} />
        {timeContextText ? <InspectorRow label="数据时效">{timeContextText}</InspectorRow> : null}
        {domain.synonyms?.length ? (
          <InspectorRow label="常用别称">{domain.synonyms.join("、")}</InspectorRow>
        ) : null}
      </InspectorProfileCard>

      {domainMeasures.length > 0 ? (
        <InspectorSection collapsible title={`包含指标（${domainMeasures.length}）`}>
          {domainMeasures.map((measure) => (
            <InspectorRow
              icon={<SigmaIcon />}
              key={measure.id}
              label={measure.title}
              onClick={() => onOpenMeasure(measure.id)}
            />
          ))}
        </InspectorSection>
      ) : null}
    </>
  );
}

function TermProfileBody({
  term,
  catalog,
  isAdmin,
  onOpenMeasure,
  onOpenDimension,
  onOpenDomain,
  onEditTerm,
}: {
  term: BusinessTermDto;
  catalog: CatalogDto;
  isAdmin: boolean;
  onOpenMeasure: (measureId: string) => void;
  onOpenDimension: (dimensionId: string) => void;
  onOpenDomain: (domainId: string) => void;
  onEditTerm?: (term: BusinessTermDto) => void;
}): ReactElement {
  const resolvedMembers = resolveTermMembers(term, catalog);

  return (
    <>
      <InspectorProfileCard
        action={
          isAdmin && onEditTerm ? (
            <Button onClick={() => onEditTerm(term)} size="compact" variant="default">
              编辑术语
            </Button>
          ) : undefined
        }
        description={term.definition}
        icon={<BookOpenIcon />}
        title={term.name}
      >
        {term.aliases.length > 0 ? (
          <InspectorRow label="其他叫法">{formatTermAliases(term.aliases)}</InspectorRow>
        ) : null}
        {term.context ? <InspectorRow label="适用语境">{term.context}</InspectorRow> : null}
      </InspectorProfileCard>

      <InspectorSection title="关联指标与维度">
        {resolvedMembers.length === 0 ? (
          <p className="px-2 text-pa-muted text-sm">无需绑定具体指标或维度</p>
        ) : (
          <div className="flex flex-wrap gap-1.5 px-2">
            {resolvedMembers.map((member) =>
              member.status === "offline" ? (
                <Badge key={member.id} variant="warning">
                  {member.title === "已下线成员" ? "已下线" : `${member.title} · 已下线`}
                </Badge>
              ) : member.kind === "measure" ? (
                <ListCategoryPill key={member.id} onClick={() => onOpenMeasure(member.id)}>
                  {member.title}
                  <ArrowUpRightIcon aria-hidden="true" className="size-3 text-pa-faint" />
                </ListCategoryPill>
              ) : member.kind === "dimension" ? (
                <ListCategoryPill key={member.id} onClick={() => onOpenDimension(member.id)}>
                  {member.title}
                  <ArrowUpRightIcon aria-hidden="true" className="size-3 text-pa-faint" />
                </ListCategoryPill>
              ) : member.kind === "domain" ? (
                <ListCategoryPill key={member.id} onClick={() => onOpenDomain(member.id)}>
                  {member.title}
                  <ArrowUpRightIcon aria-hidden="true" className="size-3 text-pa-faint" />
                </ListCategoryPill>
              ) : (
                <Badge key={member.id}>{member.title}</Badge>
              ),
            )}
          </div>
        )}
      </InspectorSection>
    </>
  );
}
