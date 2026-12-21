import type { KernelOrgDirectoryView, OrgScope } from "@pa/kernel/protocol";
import type { ReactElement } from "react";
import { formatSensitiveScope, ROLE_LABELS } from "#/features/auth";
import type { GrantableSensitivity } from "#/queries";
import {
  Checkbox,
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
    <div className="flex flex-col gap-2">
      <label htmlFor={`${idPrefix}-drilldown`} className="flex items-center gap-2">
        <Checkbox
          id={`${idPrefix}-drilldown`}
          disabled={role !== "analyst"}
          checked={role === "analyst" && allowDrilldown}
          onCheckedChange={(v) => onDrilldownChange(Boolean(v))}
        />
        实名明细（仅分析师）
      </label>
      {domains.map((domain) => {
        const inputId = `${idPrefix}-scope-${domain.id}`;
        const allowed = isDomainGrantableForRole(domain, role);
        const roleHint = domain.allowed_roles
          ? `仅限${domain.allowed_roles.map((r) => ROLE_LABELS[r]).join("、")}`
          : null;
        return (
          <label
            className={`flex items-start gap-2.5 rounded-md border border-trans-10 px-3 py-2.5 transition-colors ${
              allowed ? "cursor-pointer hover:bg-trans-5" : "cursor-not-allowed opacity-50"
            }`}
            htmlFor={inputId}
            key={domain.id}
            title={!allowed && roleHint ? roleHint : undefined}
          >
            <Checkbox
              checked={allowed && selectedScopes.includes(domain.id)}
              className="mt-0.5"
              disabled={!allowed}
              id={inputId}
              onCheckedChange={(next) => {
                if (!allowed) return;
                onChange(toggleSensitiveScope(selectedScopes, domain.id, Boolean(next)));
              }}
            />
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-book text-primary text-xs">
                  {domain.title ?? formatSensitiveScope(domain.id)}
                </span>
                {roleHint ? <span className="text-secondary text-2xs">{roleHint}</span> : null}
              </div>
              <span className="font-mono text-secondary text-2xs">{domain.id}</span>
            </div>
          </label>
        );
      })}
    </div>
  );
}
