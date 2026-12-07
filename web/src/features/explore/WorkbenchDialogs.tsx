import { type CompiledView, type DrilldownTarget, ScopeBadge } from "@pa/result-view";
import type { CatalogDto, PrincipalDto, QueryRunResponseDto, ReportDto } from "@pa/semantic";
import type * as React from "react";
import { AddToBoardDialog } from "#/features/reports/AddToBoardDialog";
import { ReportVersionsSheet } from "#/features/reports/ReportVersionsSheet";
import { SaveReportDialog } from "#/features/reports/SaveReportDialog";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
  Badge,
  Button,
  Dialog,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "#/ui/index";
import type { WorkbenchDraft } from "./draft";
import { RecordSheet } from "./RecordSheet";

// 下钻绑定发起时的运行，之后返回的新结果不改变已打开的构成记录。
export type DrillRequest = { target: DrilldownTarget; run: QueryRunResponseDto };

export function WorkbenchDialogs({
  catalog,
  principal,
  draft,
  report,
  compiledView,
  blockerBlocked,
  drill,
  saveDialogMode,
  boardDialogOpen,
  versionsOpen,
  notesDialogOpen,
  onBlockerReset,
  onBlockerProceed,
  onCloseDrill,
  onCloseSaveDialog,
  onSavedReport,
  onBoardDialogOpenChange,
  onVersionsOpenChange,
  onRestoredReport,
  onReportPublished,
  onNotesDialogOpenChange,
}: {
  catalog: CatalogDto;
  principal: PrincipalDto;
  draft: WorkbenchDraft;
  report: ReportDto | undefined;
  compiledView: CompiledView | null;
  blockerBlocked: boolean;
  drill: DrillRequest | null;
  saveDialogMode: "save" | "save_as" | null;
  boardDialogOpen: boolean;
  versionsOpen: boolean;
  notesDialogOpen: boolean;
  onBlockerReset: () => void;
  onBlockerProceed: () => void;
  onCloseDrill: () => void;
  onCloseSaveDialog: () => void;
  onSavedReport: (created: ReportDto) => void;
  onBoardDialogOpenChange: (open: boolean) => void;
  onVersionsOpenChange: (open: boolean) => void;
  onRestoredReport: (restored: ReportDto) => void;
  onReportPublished: () => void;
  onNotesDialogOpenChange: (open: boolean) => void;
}): React.ReactElement {
  return (
    <>
      <AlertDialog
        onOpenChange={(open) => {
          if (!open && blockerBlocked) onBlockerReset();
        }}
        open={blockerBlocked}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>放弃未保存的改动？</AlertDialogTitle>
            <AlertDialogDescription>
              你对当前分析的修改尚未保存，离开后这些改动将会丢失。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose
              render={
                <Button
                  onClick={() => {
                    if (blockerBlocked) onBlockerReset();
                  }}
                  variant="tertiary"
                />
              }
            >
              继续编辑
            </AlertDialogClose>
            <Button
              onClick={() => {
                if (blockerBlocked) onBlockerProceed();
              }}
              variant="primary-destructive"
            >
              放弃改动
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>

      <RecordSheet
        catalog={catalog}
        onClose={onCloseDrill}
        result={drill?.run.result}
        runId={drill?.run.run_id}
        target={drill?.target ?? null}
      />

      <SaveReportDialog
        initialName={draft.name}
        initialOfficial={draft.is_official}
        initialVisibility={draft.visibility}
        isAdmin={principal.role === "admin"}
        mode={saveDialogMode ?? "save"}
        onOpenChange={(open) => {
          if (!open) onCloseSaveDialog();
        }}
        onSaved={onSavedReport}
        open={saveDialogMode !== null}
        presentation={draft.presentation}
        query={draft.query}
      />

      {report ? (
        <AddToBoardDialog
          onOpenChange={onBoardDialogOpenChange}
          onReportPublished={onReportPublished}
          open={boardDialogOpen}
          principal={principal}
          reportId={report.id}
          reportName={report.name}
        />
      ) : null}

      {report ? (
        <ReportVersionsSheet
          currentRevision={report.revision}
          onOpenChange={onVersionsOpenChange}
          onRestored={onRestoredReport}
          open={versionsOpen}
          reportId={report.id}
        />
      ) : null}

      {compiledView ? (
        <Dialog onOpenChange={onNotesDialogOpenChange} open={notesDialogOpen}>
          <DialogPopup className="max-w-lg">
            <DialogHeader>
              <DialogTitle>口径与数据范围</DialogTitle>
            </DialogHeader>
            <DialogPanel className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <ScopeBadge compiled={compiledView} />
                <Badge>数据截至 {compiledView.result.metadata.as_of_month}</Badge>
              </div>
              {compiledView.result.metadata.observation_scopes.length > 0 ? (
                <p className="text-secondary text-2xs">
                  观测范围：{compiledView.result.metadata.observation_scopes.join(" · ")}
                </p>
              ) : null}
              {compiledView.queryNotes.length > 0 ? (
                <ul className="flex flex-col gap-1 text-secondary text-xs">
                  {compiledView.queryNotes.map((note) => (
                    <li key={`${note.member}|${note.text}`}>
                      <span className="font-book text-primary">{note.title}</span>
                      {`：${note.text}`}
                    </li>
                  ))}
                </ul>
              ) : null}
            </DialogPanel>
          </DialogPopup>
        </Dialog>
      ) : null}
    </>
  );
}
