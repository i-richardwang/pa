import type { KernelOrgDirectoryView } from "@pa/kernel/protocol";
import type { AuthorizationGrant, GrantableSensitivity } from "@pa/server/console-protocol";
import { type ReactElement, useId } from "react";
import { ROLE_LABELS } from "#/shared/labels";
import {
  CheckboxField,
  Hint,
  OrgTree,
  RadioField,
  RadioGroup,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  SheetSection,
} from "#/ui/index";
import { USER_ROLE_OPTIONS, type UserRole } from "./users_guard";
import {
  isDomainGrantableForRole,
  isUserRole,
  ORG_SCOPE_MODE_OPTIONS,
  resolveOrgScopeForMode,
  toggleSensitiveScope,
} from "./users_helpers";

/** The organizations to choose from, which load apart from the member being edited. */
export type OrgDirectoryState = {
  data: KernelOrgDirectoryView | undefined;
  isLoading: boolean;
  error: unknown;
  retry: () => void;
};

export function RoleSelect({
  role,
  onChange,
  disabled = false,
}: {
  role: UserRole;
  onChange: (next: UserRole) => void;
  disabled?: boolean;
}): ReactElement {
  return (
    <Select
      disabled={disabled}
      items={USER_ROLE_OPTIONS}
      onValueChange={(next) => {
        if (isUserRole(next)) onChange(next);
      }}
      value={role}
    >
      <SelectTrigger label="角色">
        <SelectValue>{ROLE_LABELS[role]}</SelectValue>
      </SelectTrigger>
      <SelectPopup>
        {USER_ROLE_OPTIONS.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

/** Which people an account sees and how much about them, for creating a member and for editing one. */
export function AccessFields({
  grant,
  onChange,
  directory,
  domains,
}: {
  grant: AuthorizationGrant;
  onChange: (patch: Partial<AuthorizationGrant>) => void;
  directory: OrgDirectoryState;
  domains: readonly GrantableSensitivity[];
}): ReactElement {
  const id = useId();
  const { role, orgScope, sensitiveScopes, allowDrilldown } = grant;
  const nothingChosen =
    orgScope.kind === "scoped" &&
    !orgScope.organizations?.length &&
    !orgScope.department_ids?.length;
  return (
    <>
      <SheetSection title="组织范围">
        <RadioGroup
          aria-label="组织范围"
          layout="wrap"
          onValueChange={(next) => {
            const resolved = resolveOrgScopeForMode(next);
            if (resolved) onChange({ orgScope: resolved });
          }}
          value={orgScope.kind}
        >
          {ORG_SCOPE_MODE_OPTIONS.map((option) => (
            <RadioField
              className="text-sm"
              key={option.value}
              label={option.label}
              value={option.value}
            />
          ))}
        </RadioGroup>
        {orgScope.kind === "scoped" ? (
          <>
            <OrgTree
              className="items-start gap-x-6 sm:grid sm:grid-cols-[2fr_3fr] [&>[data-slot=org-tree-selected]]:col-span-full [&>div]:col-span-full [&>div]:w-full"
              directory={directory.data}
              error={directory.error}
              isLoading={directory.isLoading}
              maxHeightClassName="max-h-56"
              onChange={(selection) => onChange({ orgScope: { kind: "scoped", ...selection } })}
              onRetry={directory.retry}
              value={{
                organizations: orgScope.organizations,
                department_ids: orgScope.department_ids,
              }}
            />
            {nothingChosen ? <Hint>至少选一项，否则该成员查不到任何业务数据。</Hint> : null}
          </>
        ) : null}
      </SheetSection>

      <SheetSection title="敏感域">
        {role === "admin" ? (
          <Hint>管理员可查看全部敏感域和实名明细。</Hint>
        ) : (
          <div className="flex flex-col gap-2.5 text-sm">
            {domains.map((domain) => {
              const allowed = isDomainGrantableForRole(domain, role);
              return (
                <CheckboxField
                  checked={allowed && sensitiveScopes.includes(domain.id)}
                  disabled={!allowed}
                  id={`${id}-scope-${domain.id}`}
                  key={domain.id}
                  label={
                    <RestrictedLabel roles={domain.allowed_roles}>
                      {domain.title ?? domain.id}
                    </RestrictedLabel>
                  }
                  onCheckedChange={(next) =>
                    onChange({
                      sensitiveScopes: toggleSensitiveScope(sensitiveScopes, domain.id, next),
                    })
                  }
                />
              );
            })}
            <CheckboxField
              checked={role === "analyst" && allowDrilldown}
              disabled={role !== "analyst"}
              id={`${id}-drilldown`}
              label={<RestrictedLabel roles={["analyst"]}>实名明细</RestrictedLabel>}
              onCheckedChange={(next) => onChange({ allowDrilldown: next })}
            />
          </div>
        )}
      </SheetSection>
    </>
  );
}

function RestrictedLabel({
  roles,
  children,
}: {
  roles: readonly UserRole[] | undefined;
  children: string;
}): ReactElement {
  return (
    <>
      {children}
      {roles ? (
        <span className="ml-1.5 text-secondary text-xs">
          仅限{roles.map((role) => ROLE_LABELS[role]).join("、")}
        </span>
      ) : null}
    </>
  );
}
