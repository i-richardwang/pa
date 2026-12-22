import type { KernelOrgDirectoryView } from "@pa/kernel/protocol";
import type { PrincipalView, Role } from "@pa/server/console-protocol";
import { CheckIcon } from "lucide-react";
import type { ReactElement } from "react";
import { ROLE_LABELS } from "#/shared/labels";
import {
  Avatar,
  Badge,
  Button,
  Dialog,
  DialogClose,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  InspectorRow,
} from "#/ui/index";
import { summarizeOrgScope } from "./auth_format";

type AccountDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  principal: PrincipalView;
  orgDirectory?: KernelOrgDirectoryView;
};

function capabilitiesForRole(role: Role): string[] {
  const viewerCapabilities = [
    "在授权组织与敏感域范围内查看官方指标、看板与指标字典",
    "在探索页或 AI 客户端（MCP / 个人 API 密钥）按本人权限发起分析",
    "定义个人指标、保存视图，创建、冻结和归档本人看板，管理个人 API 密钥",
  ];
  if (role === "viewer") return viewerCapabilities;
  const analystCapabilities = [
    ...viewerCapabilities,
    "查询已获授权的敏感域指标，经授权后可在控制台查看实名明细",
  ];
  if (role === "analyst") return analystCapabilities;
  return [
    ...analystCapabilities,
    "将分析沉淀为官方指标，管理用户账号、角色与数据权限范围",
    "维护业务术语并查看审计用量",
  ];
}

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
  const orgSummary = summarizeOrgScope(principal.orgScope, orgDirectory);
  const roleLabel = ROLE_LABELS[principal.role];

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>账户信息</DialogTitle>
        </DialogHeader>
        <DialogPanel className="flex flex-col gap-5">
          <div className="flex items-center gap-3.5 rounded-xl bg-surface-tertiary p-4">
            <Avatar shape="square" size="default" tone="accent">
              {initial}
            </Avatar>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="truncate font-book text-base text-primary">{principal.name}</span>
                <Badge variant={principal.role === "admin" ? "success" : "neutral"}>
                  {roleLabel}
                </Badge>
              </div>
              <div className="truncate text-secondary text-2xs">{principal.email}</div>
            </div>
          </div>

          <div className="rounded-xl bg-surface-tertiary p-2.5">
            <InspectorRow label="姓名">{principal.name}</InspectorRow>
            <InspectorRow label="邮箱">{principal.email}</InspectorRow>
            <InspectorRow label="角色">
              <Badge variant={principal.role === "admin" ? "success" : "neutral"}>
                {roleLabel}
              </Badge>
            </InspectorRow>
            <InspectorRow label="组织范围">
              {orgSummary.kind === "all" ? (
                <Badge variant="success">{orgSummary.label}</Badge>
              ) : orgSummary.kind === "empty" ? (
                <span className="text-right text-secondary text-2xs">{orgSummary.label}</span>
              ) : (
                <div className="flex flex-wrap justify-end gap-1">
                  {orgSummary.organizations.map((org) => (
                    <Badge key={`org:${org}`}>{org}</Badge>
                  ))}
                  {orgSummary.departments.map((dept) => (
                    <Badge key={`dept:${dept}`}>{dept}</Badge>
                  ))}
                </div>
              )}
            </InspectorRow>
            <InspectorRow label="实名明细">
              {principal.role === "admin" ||
              (principal.role === "analyst" && principal.allowDrilldown)
                ? "已授权"
                : "未授权"}
            </InspectorRow>
            <InspectorRow label="敏感域权限">
              {principal.role === "admin" ? (
                "管理员默认拥有全部敏感域"
              ) : principal.sensitiveScopes.length === 0 ? (
                <span className="text-secondary text-2xs">未获授权</span>
              ) : (
                <div className="flex flex-wrap justify-end gap-1">
                  {principal.sensitiveScopes.map((scope) => (
                    <Badge key={scope}>
                      {principal.sensitivity_domain_meta?.[scope]?.title ?? scope}
                    </Badge>
                  ))}
                </div>
              )}
            </InspectorRow>
          </div>

          <section className="flex flex-col gap-2">
            <h3 className="px-1 font-book text-secondary text-2xs">当前角色能力</h3>
            <div className="rounded-xl bg-surface-tertiary p-3.5">
              <ul className="space-y-2 text-xs text-primary">
                {capabilitiesForRole(principal.role).map((capability) => (
                  <li className="flex items-start gap-2" key={capability}>
                    <CheckIcon
                      aria-hidden="true"
                      className="mt-0.5 size-3.5 shrink-0 text-secondary"
                    />
                    <span>{capability}</span>
                  </li>
                ))}
              </ul>
            </div>
          </section>
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button variant="tertiary" />}>关闭</DialogClose>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
