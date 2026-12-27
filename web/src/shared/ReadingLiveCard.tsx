import { hasDrilldown } from "@pa/kernel/protocol";
import {
  CardSearchInput,
  ReadingCard,
  type ReadingCardHost,
  type ReadingCardProps,
} from "@pa/result-view";
import { type ReactElement, useState } from "react";
import { copyText } from "#/lib/clipboard";
import { fetchMetricRecipe } from "#/queries";
import { Magpie, toastManager } from "#/ui/index";
import { type DrillTarget, RecordsSheet } from "./RecordsSheet";
import { useCardExportCsv } from "./use_card_export_csv";

export function definitionHost(run_id: string): Pick<ReadingCardHost, "copyText" | "metricRecipe"> {
  return {
    copyText,
    metricRecipe: (measure, signal) => fetchMetricRecipe({ run_id, measure }, signal),
  };
}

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
      <CardSearchInput value={Magpie.SearchInput}>
        <ReadingCard
          {...frame}
          tools={tools}
          pickerSlot={tools === null ? null : pickerSlot}
          payload={payload}
          host={{
            ...definitionHost(payload.run_id),
            exportCsv,
            onExplore,
            drilldown: enabled ? (cell) => setDrill({ payload, cell }) : undefined,
          }}
        />
      </CardSearchInput>
      {enabled && drill && <RecordsSheet onClose={() => setDrill(null)} target={drill} />}
    </>
  );
}
