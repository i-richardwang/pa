import type { KernelOrgDirectoryView } from "@pa/kernel/protocol";
import type { PrincipalView } from "@pa/server/console-protocol";
import type { ReactElement } from "react";
import { FieldGrants } from "#/shared/FieldGrants";
import { ROLE_LABELS } from "#/shared/labels";
import { Hint, Magpie, MetaList } from "#/ui/index";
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
  const scope = summarizeOrgScope(principal.orgScope, orgDirectory);
  const packNames = (principal.packs ?? []).map((pack) => pack.name);
  const drilldownCount =
    scope.kind === "empty"
      ? 0
      : (principal.fieldGrants?.filter((grant) => grant.records.length).length ??
        principal.drilldownSources?.length ??
        0);

  return (
    <Magpie.Dialog title="账户" size="lg" open={open} onOpenChange={onOpenChange}>
      <Magpie.DialogBody>
        <div className="flex items-center gap-3">
          <Magpie.Avatar
            name={principal.name.trim() || principal.email}
            className="[--cromma-avatar-size:40px]"
          />
          <div className="min-w-0">
            <div className="font-medium text-sm [overflow-wrap:anywhere]">{principal.name}</div>
            <div className="text-secondary text-xs [overflow-wrap:anywhere]">{principal.email}</div>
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
              label: "明细权限",
              value: principal.openMode
                ? "全部实体表"
                : drilldownCount > 0
                  ? `${drilldownCount} 张表可查明细`
                  : NOT_GRANTED,
            },
          ]}
        />
        {!principal.openMode &&
          (!principal.packIds.length || (scope.kind !== "empty" && principal.fieldGrants)) && (
            <div className="mt-5 border-t border-hairline pt-4">
              {!principal.packIds.length ? (
                <Hint>
                  {principal.role === "admin"
                    ? "管理员也需要数据权限包。请前往「成员与权限」，为自己的账号分配权限包。"
                    : "请联系管理员分配数据权限包后查看业务数据。"}
                </Hint>
              ) : (
                <FieldGrants grants={principal.fieldGrants ?? []} />
              )}
            </div>
          )}
      </Magpie.DialogBody>
    </Magpie.Dialog>
  );
}
