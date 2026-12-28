import type { KernelOrgDirectoryView } from "@pa/kernel/protocol";
import {
  effectiveFieldGrants,
  type AccessPack,
  type AdminCatalogSource,
  type AuthorizationGrant,
} from "@pa/server/console-protocol";
import { InfoIcon } from "lucide-react";
import { type ReactElement, useId, useMemo, useState } from "react";
import { FieldGrants } from "#/shared/FieldGrants";
import { matches, matchedDescription } from "#/shared/catalog";
import { summarizeUserOrgScope } from "#/shared/labels";
import { LoadFailure } from "#/shared/LoadFailure";
import {
  Button,
  CheckboxField,
  Hint,
  Magpie,
  MetaList,
  SearchInput,
  OrgTree,
  SheetSection,
} from "#/ui/index";
import { type AccessPackDisplaySummary, summarizeAccessPack } from "./access_packs_helpers";
import { USER_ROLE_OPTIONS, type UserRole } from "./users_guard";
import {
  buildDepartmentNameMap,
  findUnknownPackIds,
  isUserRole,
  ORG_SCOPE_MODE_OPTIONS,
  resolveOrgScopeForMode,
  togglePackId,
} from "./users_helpers";

/** The organizations to choose from, which load apart from the member being edited. */
export type OrgDirectoryState = {
  data: KernelOrgDirectoryView | undefined;
  departmentLabels?: Readonly<Record<string, string>>;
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

function packAccess(summary: AccessPackDisplaySummary | undefined) {
  if (!summary) return "范围待核对";
  if (!summary.sourceCount) return "未授权任何表";
  if (summary.hasPersonalDetails) return "含实名明细";
  return summary.drilldownCount ? "可看明细" : null;
}

/** Keep the consequence beside the choice, with the full scope available before granting it. */
function PackInfo({
  pack,
  summary,
}: {
  pack: AccessPack;
  summary: AccessPackDisplaySummary | undefined;
}) {
  const label = `「${pack.name}」的说明`;
  const allDetails = summary && summary.drilldownCount === summary.sourceCount;
  return (
    <Magpie.Popover
      align="end"
      aria-label={label}
      trigger={<Magpie.IconButton icon={<InfoIcon />} label={label} />}
    >
      <div className="grid gap-2">
        <p className="font-medium wrap-anywhere">{pack.name}</p>
        {pack.description && pack.description !== pack.name ? (
          <p className="whitespace-pre-wrap text-ink-2 wrap-anywhere">{pack.description}</p>
        ) : null}
        {summary?.sourceCount ? (
          <MetaList
            className="gap-x-3 wrap-anywhere"
            items={[
              {
                label: summary.drilldownCount ? "覆盖表" : "仅汇总",
                value: allDetails ? null : summary.sourceTitles.join("、"),
              },
              { label: "可看明细", value: summary.drilldownTitles.join("、") },
            ]}
          />
        ) : (
          <Hint>{summary ? "未授权任何表" : "数据表范围待核对"}</Hint>
        )}
      </div>
    </Magpie.Popover>
  );
}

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
  const grants = useMemo(
    () =>
      catalogSources
        ? effectiveFieldGrants(
            packs.filter((pack) => packIds.includes(pack.id)),
            catalogSources,
          )
        : undefined,
    [packs, packIds, catalogSources],
  );
  const visible = options.filter(({ pack, summary }) =>
    matches(search, pack.name, pack.description, ...(catalogSources ? summary.sourceTitles : [])),
  );
  const departmentNames = useMemo(
    () => buildDepartmentNameMap(directory.data, directory.departmentLabels),
    [directory.data, directory.departmentLabels],
  );
  const scope = summarizeUserOrgScope(orgScope, departmentNames);
  const nothingChosen = scope.kind === "empty";
  const unsupportedSources =
    orgScope.kind === "scoped" && orgScope.department_ids?.length && !orgScope.organizations?.length
      ? catalogSources?.filter(
          (source) =>
            source.org_scope_level === "organization" && grants?.some((g) => g.id === source.id),
        )
      : undefined;
  const unknownPackIds = packsLoaded
    ? findUnknownPackIds([...(initialPackIds ?? []), ...packIds], packs)
    : [];
  return (
    <>
      <SheetSection title="组织范围">
        {role === "admin" ? (
          <Hint>管理员仅拥有系统管理与官方指标认证权限。查看业务数据仍需组织范围和权限包。</Hint>
        ) : null}
        <Magpie.Segmented
          block
          aria-label="组织范围"
          options={ORG_SCOPE_MODE_OPTIONS}
          onValueChange={(next) => {
            const resolved = resolveOrgScopeForMode(next);
            if (!resolved || resolved.kind === orgScope.kind) return;
            if (orgScope.kind === "scoped") setPreviousScope(orgScope);
            onChange({
              orgScope: resolved.kind === "scoped" && previousScope ? previousScope : resolved,
            });
          }}
          value={orgScope.kind}
        />
        {orgScope.kind === "scoped" ? (
          <OrgTree
            departmentLabels={directory.departmentLabels}
            directory={directory.data}
            error={directory.error}
            isLoading={directory.isLoading}
            emptySelection={
              <Hint className="flex min-h-7 items-center pointer-coarse:min-h-10">
                未选组织或部门，无法查看业务数据。
              </Hint>
            }
            maxHeightClassName="max-h-56"
            onChange={(selection) => onChange({ orgScope: { kind: "scoped", ...selection } })}
            onRetry={directory.retry}
            value={{
              organizations: orgScope.organizations,
              department_ids: orgScope.department_ids,
            }}
          />
        ) : null}
      </SheetSection>

      <SheetSection
        title="数据权限包"
        action={
          packsLoaded && (packIds.length > 0 || !nothingChosen) ? (
            <span className="text-secondary text-xs tabular-nums" aria-live="polite">
              {packIds.length ? `已选 ${packIds.length} 个` : "未选择，无法查看业务数据"}
            </span>
          ) : null
        }
      >
        {packsError ? (
          <LoadFailure error={packsError} retry={() => void onRefreshPacks?.()} />
        ) : !packsLoaded ? (
          <Magpie.Spinner aria-label="正在读取数据权限包" />
        ) : null}
        {unknownPackIds.length > 0 ? (
          <Magpie.Alert
            tone="warning"
            title="有权限包不在当前列表中"
            description={
              <div className="flex flex-col gap-1">
                <p>保存时保留勾选的权限包。取消勾选会移除对应授权。</p>
                <div className="flex flex-col gap-1.5">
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
              </div>
            }
          >
            {onRefreshPacks ? (
              <Button
                onClick={() => void onRefreshPacks()}
                size="xs"
                type="button"
                variant="tertiary"
              >
                刷新权限包列表
              </Button>
            ) : null}
          </Magpie.Alert>
        ) : null}
        {packsLoaded && packs.length === 0 && unknownPackIds.length === 0 ? (
          <Hint>暂无数据权限包，请先在「数据权限包」中创建。</Hint>
        ) : packs.length > 0 ? (
          <>
            {packs.length > 5 || search ? (
              <SearchInput
                aria-label="搜索可分配的权限包"
                placeholder={catalogSources ? "搜索权限包或数据表" : "搜索权限包"}
                value={search}
                onValueChange={setSearch}
              />
            ) : null}
            {visible.length === 0 ? <Hint>没有匹配的权限包</Hint> : null}
            <div className="flex flex-col text-sm">
              {visible.map(({ pack, summary }) => {
                const scope = catalogSources ? summary : undefined;
                const access = packAccess(scope);
                const hit = matches(search, pack.name)
                  ? undefined
                  : (scope?.sourceTitles.find((title) => matches(search, title)) ??
                    matchedDescription(search, pack.description));
                return (
                  <div key={pack.id} className="flex items-center gap-2">
                    <CheckboxField
                      checked={packIds.includes(pack.id)}
                      className="min-w-0 flex-1 [&>label]:flex-1 [&>label]:pb-0"
                      id={`${id}-pack-${pack.id}`}
                      label={
                        <span className="flex min-h-10 items-center justify-between gap-2 pointer-coarse:min-h-11">
                          <span className="min-w-0 font-medium wrap-anywhere">
                            {pack.name}
                            {hit && (
                              <span className="block text-secondary text-xs font-normal">
                                {hit}
                              </span>
                            )}
                          </span>
                          {access && (
                            <span className="shrink-0 text-caption text-ink-soft">{access}</span>
                          )}
                        </span>
                      }
                      onCheckedChange={(next) =>
                        onChange({ packIds: togglePackId(packIds, pack.id, next) })
                      }
                    />
                    <PackInfo pack={pack} summary={scope} />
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
      {packIds.length > 0 && !nothingChosen && packsLoaded && !packsError && (
        <SheetSection title="生效权限预览">
          {!grants || unknownPackIds.some((id) => packIds.includes(id)) ? (
            <Hint>权限包或数据表信息不完整，暂时无法核对合并后的权限。</Hint>
          ) : (
            <>
              <Hint className="wrap-anywhere">
                适用范围为{scope.text}。{packIds.length > 1 && "同一字段取各权限包中最高的权限。"}
              </Hint>
              {unsupportedSources?.length ? (
                <Magpie.Alert
                  tone="warning"
                  title="部分数据表仅支持按组织授权"
                  description={
                    <>
                      当前仅选择了部门，该成员无法查看「
                      {unsupportedSources.map((source) => source.title).join("」、「")}」的数据。
                    </>
                  }
                />
              ) : null}
              <FieldGrants grants={grants} />
            </>
          )}
        </SheetSection>
      )}
    </>
  );
}
