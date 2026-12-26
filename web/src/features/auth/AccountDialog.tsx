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

const NOT_ASSIGNED = <span className="text-secondary">未分配</span>;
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
  const scope = summarizeOrgScope(principal.orgScope, orgDirectory);
  const packNames = (principal.packs ?? []).map((pack) => pack.name);
  const drilldownCount = principal.drilldownSources?.length ?? 0;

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
              {
                label: "数据权限包",
                value: principal.openMode
                  ? "全部数据（开放模式）"
                  : packNames.length > 0
                    ? packNames.join("、")
                    : NOT_ASSIGNED,
              },
              {
                label: "实名明细下钻",
                value: principal.openMode
                  ? "全部实体表"
                  : drilldownCount > 0
                    ? `可下钻 ${drilldownCount} 张表`
                    : NOT_GRANTED,
              },
            ]}
          />
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
