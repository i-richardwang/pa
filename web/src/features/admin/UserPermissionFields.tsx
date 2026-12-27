import type { KernelOrgDirectoryView } from "@pa/kernel/protocol";
import type {
  AccessPack,
  AdminCatalogSource,
  AuthorizationGrant,
} from "@pa/server/console-protocol";
import { InfoIcon } from "lucide-react";
import { type ReactElement, useId, useMemo, useState } from "react";
import { matches } from "#/shared/catalog";
import { LoadFailure } from "#/shared/LoadFailure";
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
  SheetSection,
} from "#/ui/index";
import { summarizeAccessPack } from "./access_packs_helpers";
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
    <Magpie.Field label="角色">
      <Magpie.Select
        disabled={disabled}
        options={USER_ROLE_OPTIONS}
        onValueChange={(next) => {
          if (isUserRole(next)) onChange(next);
        }}
        value={role}
      />
    </Magpie.Field>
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
  // Only the active mode is submitted. Switching back in this edit restores its draft.
  const [previousScope, setPreviousScope] = useState<AuthorizationGrant["orgScope"]>();
  const [search, setSearch] = useState("");
  const options = useMemo(
    () =>
      packs.map((pack) => ({
        pack,
        summary: summarizeAccessPack(pack, catalogSources),
      })),
    [packs, catalogSources],
  );
  const visible = options.filter(({ pack, summary }) =>
    matches(search, pack.name, pack.description, ...(catalogSources ? summary.sourceTitles : [])),
  );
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
        {role === "admin" ? (
          <Hint>管理员仅拥有系统管理与官方指标认证权限。查看业务数据仍需组织范围和权限包。</Hint>
        ) : null}
        <RadioGroup
          aria-label="组织范围"
          layout="wrap"
          onValueChange={(next) => {
            const resolved = resolveOrgScopeForMode(next);
            if (!resolved || resolved.kind === orgScope.kind) return;
            if (orgScope.kind === "scoped") setPreviousScope(orgScope);
            onChange({
              orgScope: resolved.kind === "scoped" && previousScope ? previousScope : resolved,
            });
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
              layout="stack"
              maxHeightClassName="max-h-56"
              onChange={(selection) => onChange({ orgScope: { kind: "scoped", ...selection } })}
              onRetry={directory.retry}
              value={{
                organizations: orgScope.organizations,
                department_ids: orgScope.department_ids,
              }}
            />
            {nothingChosen ? <Hint>未选组织或部门，无法查看业务数据。</Hint> : null}
          </>
        ) : null}
      </SheetSection>

      <SheetSection
        title="数据权限包"
        action={
          packsLoaded && packIds.length ? (
            <span className="text-secondary text-xs tabular-nums" aria-live="polite">
              已选 {packIds.length} 个
            </span>
          ) : null
        }
      >
        {packIds.length === 0 && !nothingChosen ? (
          <Hint>未选择数据权限包，该成员将无法查看业务数据。</Hint>
        ) : null}
        {packsError ? (
          <LoadFailure error={packsError} retry={() => void onRefreshPacks?.()} />
        ) : !packsLoaded ? (
          <Magpie.Spinner aria-label="正在读取数据权限包" />
        ) : null}
        {unknownPackIds.length > 0 ? (
          <Alert variant="warning">
            <AlertTitle>有权限包不在当前列表中</AlertTitle>
            <AlertDescription>
              <p>保存时保留勾选的权限包。取消勾选会移除对应授权。</p>
              <div className="mt-2 flex flex-col gap-1.5">
                {unknownPackIds.map((packId) => (
                  <CheckboxField
                    checked={packIds.includes(packId)}
                    id={`${id}-unknown-pack-${packId}`}
                    key={packId}
                    label={
                      <span className="inline-flex flex-wrap items-baseline gap-x-2">
                        <span className="font-mono text-primary text-xs wrap-anywhere">
                          {packId}
                        </span>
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
          <Hint>暂无数据权限包，请先在「数据权限包」中创建。</Hint>
        ) : packs.length > 0 ? (
          <>
            {packs.length > 5 || search ? (
              <Magpie.SearchInput
                aria-label="搜索可分配的权限包"
                placeholder={catalogSources ? "搜索权限包或数据表" : "搜索权限包"}
                value={search}
                onValueChange={setSearch}
              />
            ) : null}
            {visible.length === 0 ? <Hint>没有匹配的权限包</Hint> : null}
            <div className="flex flex-col divide-y divide-hairline text-sm">
              {visible.map(({ pack, summary }) => {
                const allDrillable =
                  summary.drilldownCount > 0 && summary.drilldownCount === summary.sourceCount;
                const description = `「${pack.name}」的说明`;
                return (
                  <div key={pack.id} className="flex items-start gap-2 py-3 first:pt-0 last:pb-0">
                    <CheckboxField
                      checked={packIds.includes(pack.id)}
                      className="min-w-0 flex-1 items-start"
                      id={`${id}-pack-${pack.id}`}
                      label={
                        <span className="flex flex-col gap-1 wrap-anywhere">
                          <span className="inline-flex flex-wrap items-baseline gap-x-2">
                            <span className="text-primary font-medium">{pack.name}</span>
                            {summary.drilldownCount && !catalogSources ? (
                              <span className="text-xs font-medium">含实名下钻</span>
                            ) : null}
                          </span>
                          {(!catalogSources || !allDrillable) && (
                            <span className="text-secondary text-xs leading-5">
                              {catalogSources
                                ? summary.sourceTitles.join("、") || "未授权任何表"
                                : "数据表范围待核对"}
                            </span>
                          )}
                          {summary.drilldownCount && catalogSources ? (
                            <span className="text-xs leading-5">
                              允许实名下钻 · {summary.drilldownTitles.join("、")}
                            </span>
                          ) : null}
                        </span>
                      }
                      onCheckedChange={(next) =>
                        onChange({ packIds: togglePackId(packIds, pack.id, next) })
                      }
                    />
                    {pack.description && (
                      <Magpie.Popover
                        align="end"
                        aria-label={description}
                        trigger={<Magpie.IconButton icon={<InfoIcon />} label={description} />}
                      >
                        <p className="max-w-64 text-caption whitespace-pre-wrap wrap-anywhere">
                          {pack.description}
                        </p>
                      </Magpie.Popover>
                    )}
                  </div>
                );
              })}
            </div>
          </>
        ) : null}
        {!packsLoaded && packIds.length > 0 ? (
          <Hint>已选 {packIds.length} 个权限包，保存时将保留这些选择。</Hint>
        ) : null}
      </SheetSection>
    </>
  );
}
