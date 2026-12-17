import type { KernelOrgDirectoryView, OrgScope } from "@pa/kernel/protocol";
import type { ReactElement } from "react";
import { formatSensitiveScope } from "#/features/auth";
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

/** Every sensitivity domain of the live governance is grantable to any role; the server re-validates. */
export function SensitiveScopesEditor({
  domains,
  selectedScopes,
  onChange,
  idPrefix,
}: {
  domains: readonly string[];
  selectedScopes: readonly string[];
  onChange: (next: string[]) => void;
  idPrefix: string;
}): ReactElement | null {
  if (domains.length === 0) return null;

  return (
    <div className="flex flex-col gap-2">
      {domains.map((domain) => {
        const inputId = `${idPrefix}-scope-${domain}`;
        return (
          <label
            className="flex cursor-pointer items-start gap-2.5 rounded-md border border-trans-10 px-3 py-2.5 transition-colors hover:bg-trans-5"
            htmlFor={inputId}
            key={domain}
          >
            <Checkbox
              checked={selectedScopes.includes(domain)}
              className="mt-0.5"
              id={inputId}
              onCheckedChange={(next) =>
                onChange(toggleSensitiveScope(selectedScopes, domain, Boolean(next)))
              }
            />
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="font-book text-primary text-xs">{formatSensitiveScope(domain)}</span>
              <span className="font-mono text-secondary text-2xs">{domain}</span>
            </div>
          </label>
        );
      })}
    </div>
  );
}
