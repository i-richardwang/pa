import type { KernelOrgDirectoryView } from "@pa/kernel/protocol";
import type { PrincipalView } from "@pa/server/console-protocol";
import type { ReactElement } from "react";
import { ROLE_LABELS } from "#/shared/labels";
import {
  Avatar,
  Dialog,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  MetaList,
} from "#/ui/index";
import { summarizeOrgScope } from "./auth_format";

type AccountDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  principal: PrincipalView;
  orgDirectory?: KernelOrgDirectoryView;
};

const NOT_GRANTED = <span className="text-secondary">未开通</span>;

export function AccountDialog({
  open,
  onOpenChange,
  principal,
  orgDirectory,
}: AccountDialogProps): ReactElement {
  const initial = (
    principal.name.trim().charAt(0) ||
    principal.email.charAt(0) ||
    "?"
  ).toUpperCase();
  const isAdmin = principal.role === "admin";
  const scope = summarizeOrgScope(principal.orgScope, orgDirectory);
  const domains = principal.sensitiveScopes.map(
    (id) => principal.sensitivity_domain_meta?.[id]?.title ?? id,
  );

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>账户</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="flex items-center gap-3">
            <Avatar aria-hidden="true" className="size-10 text-sm" shape="square" tone="accent">
              {initial}
            </Avatar>
            <div className="min-w-0">
              <div className="font-medium text-sm [overflow-wrap:anywhere]">{principal.name}</div>
              <div className="text-secondary text-xs [overflow-wrap:anywhere]">
                {principal.email}
              </div>
            </div>
          </div>
          <MetaList
            className="mt-5 leading-5"
            items={[
              { label: "角色", value: ROLE_LABELS[principal.role] },
              {
                label: "组织范围",
                value:
                  scope.kind === "scoped"
                    ? [...scope.organizations, ...scope.departments].join("、")
                    : scope.label,
              },
              { label: "敏感域", value: isAdmin ? "全部" : domains.join("、") || NOT_GRANTED },
              {
                label: "实名明细",
                value:
                  isAdmin || (principal.role === "analyst" && principal.allowDrilldown)
                    ? "可查看"
                    : NOT_GRANTED,
              },
            ]}
          />
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
