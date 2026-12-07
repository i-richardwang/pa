import type { CompiledView } from "@pa/result-view";
import type { CatalogDto, Diagnostic, ReportDto } from "@pa/semantic";
import { PanelRightIcon } from "lucide-react";
import type * as React from "react";
import {
  HeaderIconButton,
  InspectorHeader,
  TextTab,
  TextTabs,
  TextTabsList,
  TextTabsPanel,
} from "#/ui/index";
import { AboutPanel } from "./AboutPanel";
import type { WorkbenchDraft } from "./draft";
import { ExplorePanel } from "./ExplorePanel";

export type InspectorTab = "explore" | "about";

const PANEL_CLASS = "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden";

// 探索右栏：顶部「探索 / 关于」文字页签与收起按钮，下方为对应页签内容。
export function WorkbenchInspector({
  catalog,
  draft,
  report,
  compiled,
  tab,
  diagnostics,
  canEdit,
  onChangeDraft,
  onChangeTab,
  onClose,
  onOpenNotes,
  onOpenVersions,
}: {
  catalog: CatalogDto;
  draft: WorkbenchDraft;
  report: ReportDto | undefined;
  compiled: CompiledView | null;
  tab: InspectorTab;
  diagnostics: readonly Diagnostic[];
  canEdit: boolean;
  onChangeDraft: (next: WorkbenchDraft) => void;
  onChangeTab: (tab: InspectorTab) => void;
  onClose: () => void;
  onOpenNotes: () => void;
  onOpenVersions: () => void;
}): React.ReactElement {
  return (
    <aside
      aria-label="报告配置"
      className="relative flex h-full min-h-0 w-full min-w-0 flex-col bg-surface-primary"
      data-slot="workbench-inspector"
    >
      <TextTabs
        className="flex min-h-0 flex-1 flex-col"
        onValueChange={(next) => {
          if (next === "explore" || next === "about") onChangeTab(next);
        }}
        value={tab}
      >
        <InspectorHeader
          actions={
            <HeaderIconButton label="收起配置栏" onClick={onClose}>
              <PanelRightIcon aria-hidden="true" />
            </HeaderIconButton>
          }
        >
          <TextTabsList aria-label="配置栏页签">
            <TextTab value="explore">探索</TextTab>
            <TextTab value="about">关于</TextTab>
          </TextTabsList>
        </InspectorHeader>
        <TextTabsPanel className={PANEL_CLASS} value="explore">
          <ExplorePanel
            catalog={catalog}
            compiled={compiled}
            diagnostics={diagnostics}
            draft={draft}
            onChange={onChangeDraft}
          />
        </TextTabsPanel>
        <TextTabsPanel className={PANEL_CLASS} value="about">
          <AboutPanel
            canEdit={canEdit}
            catalog={catalog}
            compiled={compiled}
            draft={draft}
            onOpenNotes={onOpenNotes}
            onOpenVersions={onOpenVersions}
            report={report}
          />
        </TextTabsPanel>
      </TextTabs>
    </aside>
  );
}
