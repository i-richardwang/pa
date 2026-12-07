import { columnDisplayTitle, dimensionDisplayTitle } from "#/lib/query_history";
import { formatTimestamp } from "#/lib/timestamp";
import type { CompiledView } from "@pa/result-view";
import type { CatalogDto, ReportDto } from "@pa/semantic";
import { Link } from "@tanstack/react-router";
import { BookOpenTextIcon, HistoryIcon, ScanLineIcon } from "lucide-react";
import type * as React from "react";
import {
  Button,
  Hint,
  InspectorBody,
  InspectorRow,
  InspectorSection,
  Tooltip,
  TooltipPopup,
  TooltipTrigger,
} from "#/ui/index";
import { VISIBILITY_LABELS, type WorkbenchDraft } from "./draft";

function AboutHint({ children }: { children: React.ReactNode }): React.ReactElement {
  return (
    <div className="px-2 py-1">
      <Hint>{children}</Hint>
    </div>
  );
}

function DefinitionSection({
  catalog,
  draft,
  compiled,
  onOpenNotes,
}: {
  catalog: CatalogDto;
  draft: WorkbenchDraft;
  compiled: CompiledView | null;
  onOpenNotes: () => void;
}): React.ReactElement {
  const dims = draft.query.dimensions ?? [];
  const notesReason = compiled ? undefined : "结果返回后可查看";
  const catalogLink = (tab: "metrics" | "dimensions", item: string, label: string) => (
    <Button
      aria-label={`在数据字典中查看 ${label}`}
      render={<Link search={{ tab, item }} to="/catalog" />}
      size="xs"
      variant="tertiary-subtle"
    >
      数据字典
    </Button>
  );
  return (
    <InspectorSection
      actions={
        <Tooltip disabled={!notesReason}>
          <TooltipTrigger
            render={
              <Button
                aria-description={notesReason}
                onClick={onOpenNotes}
                size="xs"
                unavailable={Boolean(notesReason)}
                variant="tertiary-subtle"
              />
            }
          >
            查看口径
          </TooltipTrigger>
          <TooltipPopup>{notesReason}</TooltipPopup>
        </Tooltip>
      }
      icon={<BookOpenTextIcon />}
      title="口径"
    >
      {draft.query.columns.length + dims.length > 0 ? (
        <>
          {draft.query.columns.map((col) => {
            const title = columnDisplayTitle(col, catalog);
            return (
              <InspectorRow key={col.key} label={title}>
                {col.kind === "calc" ? "计算列" : catalogLink("metrics", col.metric, title)}
              </InspectorRow>
            );
          })}
          {dims.map((dim) => {
            const title = dimensionDisplayTitle(catalog, dim);
            return (
              <InspectorRow key={dim} label={title}>
                {catalogLink("dimensions", dim, title)}
              </InspectorRow>
            );
          })}
        </>
      ) : (
        <AboutHint>添加指标后显示口径。</AboutHint>
      )}
    </InspectorSection>
  );
}

function ScopeSection({
  catalog,
  compiled,
}: {
  catalog: CatalogDto;
  compiled: CompiledView | null;
}): React.ReactElement {
  if (!compiled) {
    return (
      <InspectorSection icon={<ScanLineIcon />} title="数据范围">
        <InspectorRow label="截至月份">{catalog.as_of_month}</InspectorRow>
        <AboutHint>结果返回后显示可见组织与保护情况。</AboutHint>
      </InspectorSection>
    );
  }
  const { result, block, noticeModel } = compiled;
  const meta = result.metadata;
  const scope = meta.org_scope_summary;
  const visible =
    scope.kind === "all"
      ? "全部组织"
      : [...(scope.organizations ?? []), ...(scope.department_ids ?? [])].join("、") ||
        "无可见组织";
  const protectedRules = result.columns.filter(
    (col) =>
      col.role === "measure" && typeof col.minimum_support === "number" && col.minimum_support > 0,
  );
  const tabular = result.rows.length > 0 && block.type !== "kpi";
  return (
    <InspectorSection icon={<ScanLineIcon />} title="数据范围">
      <InspectorRow label="截至月份">{meta.as_of_month}</InspectorRow>
      <InspectorRow label="可见组织">{visible}</InspectorRow>
      {meta.observation_scopes.length > 0 ? (
        <InspectorRow label="观测范围">{meta.observation_scopes.join("、")}</InspectorRow>
      ) : null}
      {tabular ? (
        <InspectorRow label="结果行数">
          {noticeModel.truncated
            ? `超出上限，展示前 ${noticeModel.rows.length} 行`
            : `共 ${block.type === "table" ? block.table.rows.length : result.rows.length} 行`}
        </InspectorRow>
      ) : null}
      {meta.suppressed_count > 0 ? (
        <InspectorRow label="保护单元格">{`${meta.suppressed_count} 项`}</InspectorRow>
      ) : null}
      {protectedRules.map((col) => (
        <InspectorRow key={col.key} label={`${col.title} 最小样本`}>
          {`少于 ${col.minimum_support} 人时隐藏`}
        </InspectorRow>
      ))}
    </InspectorSection>
  );
}

function VersionSection({
  draft,
  report,
  canEdit,
  onOpenVersions,
}: {
  draft: WorkbenchDraft;
  report: ReportDto | undefined;
  canEdit: boolean;
  onOpenVersions: () => void;
}): React.ReactElement {
  return (
    <InspectorSection
      actions={
        report && canEdit ? (
          <Button onClick={onOpenVersions} size="xs" variant="tertiary-subtle">
            版本历史
          </Button>
        ) : undefined
      }
      icon={<HistoryIcon />}
      title="版本"
    >
      {report ? (
        <>
          <InspectorRow label="当前版本">{`v${report.revision}`}</InspectorRow>
          <InspectorRow label="最近保存">{formatTimestamp(report.updated_at)}</InspectorRow>
          <InspectorRow label="可见范围">{VISIBILITY_LABELS[draft.visibility]}</InspectorRow>
          {draft.is_official ? <InspectorRow label="官方推荐">已设为官方推荐</InspectorRow> : null}
          {report.archived_at ? (
            <InspectorRow label="归档">{formatTimestamp(report.archived_at)}</InspectorRow>
          ) : null}
        </>
      ) : (
        <AboutHint>保存为报告后记录版本。</AboutHint>
      )}
    </InspectorSection>
  );
}

// 关于页签：口径入口、数据范围与报告版本。
export function AboutPanel({
  catalog,
  draft,
  report,
  compiled,
  canEdit,
  onOpenNotes,
  onOpenVersions,
}: {
  catalog: CatalogDto;
  draft: WorkbenchDraft;
  report: ReportDto | undefined;
  compiled: CompiledView | null;
  canEdit: boolean;
  onOpenNotes: () => void;
  onOpenVersions: () => void;
}): React.ReactElement {
  return (
    <InspectorBody face="settings">
      <DefinitionSection
        catalog={catalog}
        compiled={compiled}
        draft={draft}
        onOpenNotes={onOpenNotes}
      />
      <ScopeSection catalog={catalog} compiled={compiled} />
      <VersionSection
        canEdit={canEdit}
        draft={draft}
        onOpenVersions={onOpenVersions}
        report={report}
      />
    </InspectorBody>
  );
}
