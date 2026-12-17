import type {
  BaselineComparison,
  CrystalAgentHandoff,
  CrystalBoxPayload,
} from "@pa/kernel/protocol";
import { CrystalBoxCard } from "@pa/result-view";
import { type ReactElement, type ReactNode, useState } from "react";
import { downloadText } from "#/lib/download";
import { errorText } from "#/lib/errors";
import { useCompareBaselineMutation, useExportCsvMutation, useRerunCardMutation } from "#/queries";
import { type DrillTarget, RecordsSheet } from "./RecordsSheet";

const NOTICE_MS = 4000;

/**
 * One CrystalBox card with its console actions: re-run on a new clock or parameter, the certified
 * baseline, CSV export and per-cell records. Every action re-checks the caller's live grant.
 */
export function LiveCard({
  payload,
  onPayloadChange,
  onAskAgent,
  footer,
}: {
  payload: CrystalBoxPayload;
  onPayloadChange: (payload: CrystalBoxPayload) => void;
  onAskAgent?: (handoff: CrystalAgentHandoff) => void;
  footer?: ReactNode;
}): ReactElement {
  const rerun = useRerunCardMutation();
  const compare = useCompareBaselineMutation();
  const exportCsv = useExportCsvMutation();
  const [fullscreen, setFullscreen] = useState(false);
  const [drill, setDrill] = useState<DrillTarget | null>(null);
  const [baseline, setBaseline] = useState<{ runId: string; data: BaselineComparison } | null>(
    null,
  );
  const [baselineOpen, setBaselineOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  function flash(message: string): void {
    setNotice(message);
    setTimeout(() => setNotice((current) => (current === message ? null : current)), NOTICE_MS);
  }

  function runEdit(edit: { clock: unknown } | { params: Record<string, unknown> }): void {
    setActionError(null);
    rerun.mutate(
      { run_id: payload.run_id, ...edit },
      {
        onSuccess: (next) => {
          setBaselineOpen(false);
          onPayloadChange(next);
        },
        onError: (error) => setActionError(errorText(error) ?? "重算失败，请稍后重试"),
      },
    );
  }

  function toggleBaseline(): void {
    if (baselineOpen) {
      setBaselineOpen(false);
      return;
    }
    setBaselineOpen(true);
    if (baseline?.runId === payload.run_id) return;
    compare.mutate(payload.run_id, {
      onSuccess: (data) => setBaseline({ runId: payload.run_id, data }),
    });
  }

  function handleExport(): void {
    setActionError(null);
    exportCsv.mutate(payload.run_id, {
      onSuccess: (csv) => {
        downloadText(csv.filename, csv.content, csv.mime_type);
        flash(`已导出 ${csv.filename}`);
      },
      onError: (error) => setActionError(errorText(error) ?? "导出 CSV 失败"),
    });
  }

  const currentBaseline = baseline?.runId === payload.run_id ? baseline.data : null;

  return (
    <div className="flex flex-col gap-2">
      <CrystalBoxCard
        actionError={actionError}
        actionNotice={notice}
        baseline={baselineOpen ? currentBaseline : null}
        baselineError={baselineOpen ? errorText(compare.error) : null}
        baselineLoading={baselineOpen && compare.isPending}
        busy={rerun.isPending || exportCsv.isPending}
        fullscreen={fullscreen}
        onAskAgent={onAskAgent}
        onCompareBaseline={payload.trust_badge === "certified" ? undefined : toggleBaseline}
        onDismissActionError={() => setActionError(null)}
        onDrilldown={payload.can_drilldown ? (cell) => setDrill({ payload, cell }) : undefined}
        onEditClock={(clock) => runEdit({ clock })}
        onEditParam={(name, value) => runEdit({ params: { ...payload.params, [name]: value } })}
        onExportCsv={handleExport}
        onToggleFullscreen={() => setFullscreen((value) => !value)}
        payload={payload}
      />
      {footer}
      <RecordsSheet onClose={() => setDrill(null)} target={drill} />
    </div>
  );
}
