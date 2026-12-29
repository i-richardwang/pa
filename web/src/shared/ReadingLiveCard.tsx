import { hasDrilldown } from "@pa/kernel/protocol";
import { ReadingCard, type ReadingCardHost, type ReadingCardProps } from "@pa/result-view";
import { type ReactElement, useState } from "react";
import { definitionHost } from "#/shared/definition_host";
import { toastManager, isolateWorkspace } from "#/ui/index";
import { type DrillTarget, RecordsSheet } from "./RecordsSheet";
import { useCardExportCsv } from "./use_card_export_csv";

export function useReadingExport() {
  return useCardExportCsv({
    onExported: (title) => toastManager.add({ type: "success", title }),
    onFailed: (description) =>
      toastManager.add({ type: "error", title: "导出 CSV 失败", description }),
  });
}

export function ReadingLiveCard({
  payload,
  allowDrilldown = true,
  onExplore,
  exportCsv,
  tools,
  pickerSlot,
  ...frame
}: Omit<ReadingCardProps, "host"> &
  Pick<ReadingCardHost, "onExplore" | "exportCsv"> & {
    allowDrilldown?: boolean;
  }): ReactElement {
  const [drill, setDrill] = useState<DrillTarget | null>(null);
  const enabled = allowDrilldown && hasDrilldown(payload);
  if (drill && (!enabled || drill.payload !== payload)) setDrill(null);
  return (
    <>
      <ReadingCard
        {...frame}
        tools={tools}
        pickerSlot={tools === null ? null : pickerSlot}
        payload={payload}
        host={{
          ...definitionHost(payload.run_id),
          isolatePreview: isolateWorkspace,
          exportCsv,
          onExplore,
          drilldown: enabled ? (cell) => setDrill({ payload, cell }) : undefined,
        }}
      />
      {enabled && <RecordsSheet onClose={() => setDrill(null)} target={drill} />}
    </>
  );
}
