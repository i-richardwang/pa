import type { ReportPublicationConsent } from "@pa/semantic";
import { createContext, type ReactNode, useCallback, useContext, useState } from "react";
import { getPrivateReportsConflict, type PrivateReportPublication } from "#/lib/errors";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "#/ui/primitives/alert-dialog";
import { Button } from "#/ui/primitives/button";

const copy = {
  save: ["共享报告并保存看板？", "一并设为团队共享并保存"],
  restore: ["共享报告并恢复看板？", "一并设为团队共享并恢复"],
  add: ["共享报告并添加到看板？", "一并设为团队共享并添加"],
} as const;

type PublicationAction = keyof typeof copy;
type RunWithConsent = (
  action: PublicationAction,
  run: (consent?: ReportPublicationConsent[]) => Promise<void>,
  onError: (error: unknown) => void | Promise<void>,
) => Promise<void>;
type PendingConsent = {
  action: PublicationAction;
  reports: PrivateReportPublication[];
  confirm: () => Promise<void>;
};

const PublicationConsentContext = createContext<RunWithConsent | null>(null);

export function usePublicationConsent(): RunWithConsent {
  const runWithConsent = useContext(PublicationConsentContext);
  if (!runWithConsent) throw new Error("Publication consent provider is missing");
  return runWithConsent;
}

export function PublicationConsentProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<PendingConsent | null>(null);
  const runWithConsent = useCallback<RunWithConsent>(async (action, run, onError) => {
    async function attempt(consent?: ReportPublicationConsent[]) {
      try {
        await run(consent);
      } catch (error) {
        const reports = getPrivateReportsConflict(error);
        if (!reports?.length) {
          await onError(error);
          return;
        }
        setPending({
          action,
          reports,
          confirm: () =>
            attempt(reports.map(({ id, revision }) => ({ id, if_revision: revision }))),
        });
      }
    }
    await attempt();
  }, []);

  return (
    <PublicationConsentContext.Provider value={runWithConsent}>
      {children}
      <AlertDialog open={pending !== null} onOpenChange={(open) => !open && setPending(null)}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{pending && copy[pending.action][0]}</AlertDialogTitle>
            <AlertDialogDescription>
              团队共享看板中的以下报告需一并设为团队共享。
            </AlertDialogDescription>
            <ul className="max-h-48 list-disc space-y-1 overflow-y-auto break-words pl-5 text-primary text-xs">
              {pending?.reports.map(({ id, name }) => (
                <li key={id}>{name}</li>
              ))}
            </ul>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="tertiary" />}>取消</AlertDialogClose>
            <Button
              onClick={() => {
                setPending(null);
                void pending?.confirm();
              }}
              variant="primary"
            >
              {pending && copy[pending.action][1]}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </PublicationConsentContext.Provider>
  );
}
