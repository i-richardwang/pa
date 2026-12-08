import type { CatalogDto, OrgScope } from "@pa/semantic";
import type { ReactElement } from "react";
import {
  Badge,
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
import {
  formatAllowedRolesHint,
  isSensitiveDomainAllowedForRole,
  type SensitiveDomainDef,
  type UserRole,
} from "./users_guard";
import {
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
  directory: CatalogDto["org_directory"] | undefined;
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

export function SensitiveScopesEditor({
  domains,
  role,
  selectedScopes,
  onChange,
  idPrefix,
}: {
  domains: readonly SensitiveDomainDef[];
  role: UserRole;
  selectedScopes: readonly string[];
  onChange: (next: string[]) => void;
  idPrefix: string;
}): ReactElement | null {
  if (domains.length === 0) return null;

  return (
    <div className="flex flex-col gap-2">
      {domains.map((domain) => {
        const allowed = isSensitiveDomainAllowedForRole(domain, role);
        const roleHint = formatAllowedRolesHint(domain);
        const checked = allowed && selectedScopes.includes(domain.id);
        const inputId = `${idPrefix}-scope-${domain.id}`;

        return (
          <label
            className={
              allowed
                ? "flex cursor-pointer items-start gap-2.5 rounded-md border border-trans-10 px-3 py-2.5 transition-colors hover:bg-trans-5"
                : "flex cursor-not-allowed items-start gap-2.5 rounded-md border border-trans-10 bg-surface-tertiary px-3 py-2.5 opacity-60"
            }
            htmlFor={inputId}
            key={domain.id}
          >
            <Checkbox
              checked={checked}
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
                <span className="font-book text-primary text-xs">{domain.title}</span>
                {roleHint ? <Badge>{roleHint}</Badge> : null}
              </div>
              {domain.description ? (
                <span className="text-secondary text-2xs leading-5">{domain.description}</span>
              ) : null}
            </div>
          </label>
        );
      })}
    </div>
  );
}
