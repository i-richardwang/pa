import type { CompiledView } from "@pa/result-view";
import type { CatalogDto, Diagnostic } from "@pa/semantic";
import { PanelRightIcon, PlayIcon } from "lucide-react";
import type * as React from "react";
import { Button, HeaderIconButton, Titlebar, ToggleGroup, ToggleGroupItem } from "#/ui/index";
import { DataPanel } from "./DataPanel";
import type { WorkbenchDraft } from "./draft";
import { StylePanel } from "./StylePanel";

export function WorkbenchInspector({
  catalog,
  draft,
  compiled,
  inspectorTab,
  isRunning,
  hasDiagnostics,
  firstDiagnostic,
  diagnostics,
  onChangeDraft,
  onChangeTab,
  onClose,
  onRunQuery,
}: {
  catalog: CatalogDto;
  draft: WorkbenchDraft;
  compiled: CompiledView | null;
  inspectorTab: "data" | "style";
  isRunning: boolean;
  hasDiagnostics: boolean;
  firstDiagnostic: string | undefined;
  diagnostics: readonly Diagnostic[];
  onChangeDraft: (next: WorkbenchDraft) => void;
  onChangeTab: (tab: "data" | "style") => void;
  onClose: () => void;
  onRunQuery: () => void;
}): React.ReactElement {
  return (
    <aside
      aria-label="报告配置"
      className="relative flex h-full min-h-0 w-full min-w-0 flex-col bg-surface-primary"
      data-slot="workbench-inspector"
    >
      <Titlebar align="between" className="gap-2 border-trans-10 border-b">
        <ToggleGroup
          aria-label="配置面板切换"
          bordered
          className="flex-1"
          columns={2}
          onValueChange={(vals) => {
            const picked = vals[0];
            if (picked === "data" || picked === "style") onChangeTab(picked);
          }}
          value={[inspectorTab]}
        >
          <ToggleGroupItem className="h-7 text-2xs" value="data">
            数据
          </ToggleGroupItem>
          <ToggleGroupItem className="h-7 text-2xs" value="style">
            样式
          </ToggleGroupItem>
        </ToggleGroup>
        <HeaderIconButton label="收起配置栏" onClick={onClose}>
          <PanelRightIcon aria-hidden="true" />
        </HeaderIconButton>
      </Titlebar>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {inspectorTab === "data" ? (
          <DataPanel
            catalog={catalog}
            draft={draft}
            onChange={onChangeDraft}
            diagnostics={diagnostics}
          />
        ) : (
          <StylePanel
            catalog={catalog}
            draft={draft}
            onChange={onChangeDraft}
            result={compiled?.result}
            rankLayout={compiled?.block.type === "bar" && compiled.block.chart.layout === "rank"}
          />
        )}
      </div>

      <div className="shrink-0 border-trans-10 border-t p-3">
        <Button
          className="w-full"
          disabled={isRunning || hasDiagnostics}
          loading={isRunning}
          onClick={onRunQuery}
          variant="filled"
        >
          <PlayIcon aria-hidden="true" />
          运行查询
        </Button>
        {firstDiagnostic ? (
          <p className="mt-1.5 text-center text-secondary text-2xs">{firstDiagnostic}</p>
        ) : null}
      </div>
    </aside>
  );
}
