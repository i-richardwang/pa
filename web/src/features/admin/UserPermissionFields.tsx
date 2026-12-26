import type { KernelOrgDirectoryView } from "@pa/kernel/protocol";
import type {
  AccessPack,
  AdminCatalogSource,
  AuthorizationGrant,
} from "@pa/server/console-protocol";
import { type ReactElement, useId } from "react";
import { LoadFailure } from "#/shared/LoadFailure";
import { ROLE_LABELS } from "#/shared/labels";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  CheckboxField,
  Hint,
  Magpie,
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
import { summarizePackInline } from "./access_packs_helpers";
import { USER_ROLE_OPTIONS, type UserRole } from "./users_guard";
import {
  findUnknownPackIds,
  isUserRole,
  ORG_SCOPE_MODE_OPTIONS,
  resolveOrgScopeForMode,
  togglePackId,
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

export type PermissionPacks = {
  packs: readonly AccessPack[];
  packsLoaded?: boolean;
  packsError?: unknown;
  onRefreshPacks?: () => unknown;
  catalogSources?: readonly AdminCatalogSource[];
};

/** Org scope and data access packs assigned to a member, identical for `user` and `admin`. */
export function AccessFields({
  grant,
  onChange,
  directory,
  packs,
  packsLoaded = true,
  packsError,
  onRefreshPacks,
  initialPackIds,
  catalogSources,
}: PermissionPacks & {
  grant: AuthorizationGrant;
  onChange: (patch: Partial<AuthorizationGrant>) => void;
  directory: OrgDirectoryState;
  initialPackIds?: readonly string[];
}): ReactElement {
  const id = useId();
  const { role, orgScope, packIds } = grant;
  const nothingChosen =
    orgScope.kind === "scoped" &&
    !orgScope.organizations?.length &&
    !orgScope.department_ids?.length;
  const unknownPackIds = packsLoaded
    ? findUnknownPackIds([...(initialPackIds ?? []), ...packIds], packs)
    : [];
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
              directory={directory.data}
              error={directory.error}
              isLoading={directory.isLoading}
              layout="split"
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

      <SheetSection title="数据权限包">
        {packsError ? (
          <LoadFailure error={packsError} retry={() => void onRefreshPacks?.()} />
        ) : !packsLoaded ? (
          <Magpie.Spinner aria-label="正在读取数据权限包" />
        ) : null}
        {unknownPackIds.length > 0 ? (
          <Alert variant="warning">
            <AlertTitle>成员持有未在本地列表中的权限包 ID</AlertTitle>
            <AlertDescription>
              <p>
                这些权限包可能由其他管理员刚新建，或已被删除。未取消勾选时，保存会按原样保留，不会静默移除。
              </p>
              <div className="mt-2 flex flex-col gap-1.5">
                {unknownPackIds.map((packId) => (
                  <CheckboxField
                    checked={packIds.includes(packId)}
                    id={`${id}-unknown-pack-${packId}`}
                    key={packId}
                    label={
                      <span className="inline-flex flex-wrap items-baseline gap-x-2">
                        <span className="font-mono text-primary text-xs">{packId}</span>
                        <span className="text-secondary text-xs">未在当前列表中</span>
                      </span>
                    }
                    onCheckedChange={(next) =>
                      onChange({ packIds: togglePackId(packIds, packId, next) })
                    }
                  />
                ))}
              </div>
            </AlertDescription>
            {onRefreshPacks ? (
              <div className="-my-1 max-sm:col-start-2 max-sm:-ml-3" data-slot="alert-action">
                <Button
                  onClick={() => void onRefreshPacks()}
                  size="xs"
                  type="button"
                  variant="tertiary"
                >
                  刷新权限包列表
                </Button>
              </div>
            ) : null}
          </Alert>
        ) : null}
        {packsLoaded && packs.length === 0 && unknownPackIds.length === 0 ? (
          <Hint>暂无数据权限包，请先在「数据权限包」页签中创建。</Hint>
        ) : packs.length > 0 ? (
          <div className="flex flex-col divide-y divide-hairline text-sm">
            {packs.map((pack) => {
              const inline = summarizePackInline(pack, catalogSources);
              return (
                <CheckboxField
                  checked={packIds.includes(pack.id)}
                  className="items-start py-3 first:pt-0 last:pb-0"
                  id={`${id}-pack-${pack.id}`}
                  key={pack.id}
                  label={
                    <span className="flex flex-col gap-0.5 wrap-anywhere">
                      <span className="inline-flex flex-wrap items-baseline gap-x-2">
                        <span className="text-primary font-medium">{pack.name}</span>
                        <span className="text-secondary text-xs">{inline}</span>
                      </span>
                      {pack.description ? (
                        <span className="text-secondary text-xs leading-5">{pack.description}</span>
                      ) : null}
                    </span>
                  }
                  onCheckedChange={(next) =>
                    onChange({ packIds: togglePackId(packIds, pack.id, next) })
                  }
                />
              );
            })}
          </div>
        ) : null}
        {!packsLoaded && packIds.length > 0 ? (
          <Hint>已选 {packIds.length} 个权限包，保存时将保留这些选择。</Hint>
        ) : null}
        {packIds.length === 0 ? <Hint>未选择数据权限包，该成员将无法查看业务数据。</Hint> : null}
        {role === "admin" ? (
          <Hint>
            管理员仅拥有系统管理与官方指标认证权限，业务数据范围完全由上方组织范围与数据权限包决定。
          </Hint>
        ) : null}
      </SheetSection>
    </>
  );
}
