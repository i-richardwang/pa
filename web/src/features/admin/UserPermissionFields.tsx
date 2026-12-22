import type { KernelOrgDirectoryView, OrgScope } from "@pa/kernel/protocol";
import type { GrantableSensitivity } from "@pa/server/console-protocol";
import type { ReactElement } from "react";
import { ROLE_LABELS } from "#/shared/labels";
import {
  CheckboxField,
  Hint,
  OrgTree,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  SheetSection,
} from "#/ui/index";
import type { UserRole } from "./users_guard";
import {
  isDomainGrantableForRole,
  ORG_SCOPE_MODE_OPTIONS,
  resolveOrgScopeForMode,
  toggleSensitiveScope,
} from "./users_helpers";

export function OrgScopeFields({
  label,
  orgScope,
  onChange,
  directory,
  maxHeightClassName,
}: {
  label: string;
  orgScope: OrgScope;
  onChange: (next: OrgScope) => void;
  directory: KernelOrgDirectoryView | undefined;
  maxHeightClassName: string;
}): ReactElement {
  const isEmptyScope =
    orgScope.kind === "scoped" &&
    (orgScope.organizations?.length ?? 0) === 0 &&
    (orgScope.department_ids?.length ?? 0) === 0;
  return (
    <SheetSection title="组织与部门权限">
      <Select
        items={ORG_SCOPE_MODE_OPTIONS}
        onValueChange={(next) => {
          const resolved = resolveOrgScopeForMode(next);
          if (resolved) onChange(resolved);
        }}
        value={orgScope.kind}
      >
        <SelectTrigger label={label}>
          <SelectValue>{orgScope.kind === "all" ? "全部组织" : "指定组织或部门"}</SelectValue>
        </SelectTrigger>
        <SelectPopup>
          {ORG_SCOPE_MODE_OPTIONS.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>

      {orgScope.kind === "scoped" ? (
        <div className="pt-2">
          <OrgTree
            directory={directory}
            maxHeightClassName={maxHeightClassName}
            onChange={(selection) => onChange({ kind: "scoped", ...selection })}
            value={{
              organizations: orgScope.organizations,
              department_ids: orgScope.department_ids,
            }}
          />
          {isEmptyScope ? (
            <Hint className="mt-2">未勾选任何组织或部门的账号无法查询业务数据。</Hint>
          ) : null}
        </div>
      ) : null}
    </SheetSection>
  );
}

/** Sensitivity domains of the live governance; domains with `allowed_roles` lock out ineligible roles. */
export function SensitiveScopesEditor({
  domains,
  role,
  allowDrilldown,
  onDrilldownChange,
  selectedScopes,
  onChange,
  idPrefix,
}: {
  domains: readonly GrantableSensitivity[];
  role: UserRole;
  allowDrilldown: boolean;
  onDrilldownChange: (v: boolean) => void;
  selectedScopes: readonly string[];
  onChange: (next: string[]) => void;
  idPrefix: string;
}): ReactElement | null {
  if (role === "admin") return <Hint>管理员默认拥有全部敏感域和实名明细权限</Hint>;

  return (
    <div className="flex flex-col gap-2 text-xs">
      <CheckboxField
        checked={role === "analyst" && allowDrilldown}
        disabled={role !== "analyst"}
        id={`${idPrefix}-drilldown`}
        label="实名明细（仅分析师）"
        onCheckedChange={(v) => onDrilldownChange(Boolean(v))}
      />
      {domains.map((domain) => {
        const allowed = isDomainGrantableForRole(domain, role);
        return (
          <CheckboxField
            checked={allowed && selectedScopes.includes(domain.id)}
            disabled={!allowed}
            id={`${idPrefix}-scope-${domain.id}`}
            key={domain.id}
            label={
              <>
                {domain.title ?? domain.id}
                {domain.allowed_roles ? (
                  <span className="ml-1.5 text-2xs text-secondary">
                    仅限{domain.allowed_roles.map((r) => ROLE_LABELS[r]).join("、")}
                  </span>
                ) : null}
              </>
            }
            onCheckedChange={(next) =>
              onChange(toggleSensitiveScope(selectedScopes, domain.id, Boolean(next)))
            }
          />
        );
      })}
    </div>
  );
}
