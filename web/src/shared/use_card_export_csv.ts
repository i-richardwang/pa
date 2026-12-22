import { downloadText } from "#/lib/download";
import { errorText } from "#/lib/errors";
import { useExportCsvMutation } from "#/queries";

/** Exports a card as a CSV download; each surface shows the outcome in its own place. */
export function useCardExportCsv({
  onExported,
  onFailed,
}: {
  onExported: (notice: string) => void;
  onFailed: (message: string) => void;
}): { exporting: boolean; exportCsv: (runId: string) => void } {
  const { isPending, mutate } = useExportCsvMutation();
  return {
    exporting: isPending,
    exportCsv: (runId) => {
      if (isPending) return;
      mutate(runId, {
        onSuccess: (csv) => {
          downloadText(csv.filename, csv.content, csv.mime_type);
          onExported(`已导出 ${csv.filename}`);
        },
        onError: (error) => onFailed(errorText(error) ?? "导出 CSV 失败"),
      });
    },
  };
}
