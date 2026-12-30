import type { RecordCell } from "@pa/kernel/protocol";
import { ReadingCard, type ReadingCardHost, type ReadingCardProps } from "@pa/result-view";
import type { ReactElement } from "react";
import { definitionHost } from "#/shared/definition_host";
import { toastManager, isolateWorkspace } from "#/ui/index";
import { useRecordAccess } from "./RecordAnswer";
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
  records,
  onExplore,
  exportCsv,
  tools,
  pickerSlot,
  ...frame
}: Omit<ReadingCardProps, "host"> &
  Pick<ReadingCardHost, "onExplore" | "exportCsv"> & {
    allowDrilldown?: boolean;
    records?: RecordCell[];
  }): ReactElement {
  const access = useRecordAccess(payload, records, allowDrilldown);
  return (
    <>
      <ReadingCard
        {...frame}
        supplement={access.supplement}
        tools={tools}
        pickerSlot={tools === null ? null : pickerSlot}
        payload={payload}
        host={{
          ...definitionHost(payload.run_id),
          isolatePreview: isolateWorkspace,
          exportCsv,
          onExplore,
          drilldown: access.drilldown,
        }}
      />
      {access.sheet}
    </>
  );
}
