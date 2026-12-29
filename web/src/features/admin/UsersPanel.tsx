import { useVisitState, useVisitBookmark } from "#/shared/visit_history";
import type {
  AccessPack,
  AdminCatalogSource,
  AdminUser,
  PrincipalView,
  SessionInfo,
} from "@pa/server/console-protocol";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  KeyRoundIcon,
  LogOutIcon,
  PencilIcon,
  PlusIcon,
  ShieldIcon,
  UserCheckIcon,
  UserXIcon,
} from "lucide-react";
import { type ReactElement, useEffect, useMemo, useState } from "react";
import { usersQueryOptions } from "#/queries";
import { ROLE_LABELS, summarizeUserOrgScope } from "#/shared/labels";
import { LoadFailure } from "#/shared/LoadFailure";
import {
  ControlCell,
  EmptyPanel,
  HeaderTextAction,
  ListControlBar,
  ListToolGroup,
  ListControlCategory,
  ListControlSearch,
  ListCount,
  ListReset,
  ListScrollBody,
  MenuItem,
  OpenRow,
  PopupSection,
  RowMenu,
  RowOpener,
  RowTitle,
  SortableHead,
  type SortState,
  ListTable,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TablePager,
  TableRow,
  useSetTitlebarActions,
  Avatar,
  Tag,
} from "#/ui/index";
import { summarizeAccessPack } from "./access_packs_helpers";
import { PanelProgress } from "./PanelProgress";
import {
  BanUserAlertDialog,
  ResetPasswordDialog,
  RevokeCredentialsDialog,
} from "./UserActionDialogs";
import { CreateUserDialog, EditAuthorizationSheet } from "./UserEditorDialog";
import type { OrgDirectoryState } from "./UserPermissionFields";
import {
  clampPage,
  guardSelfBan,
  isSelfAccount,
  ROLE_FILTER_OPTIONS,
  type RoleFilterValue,
} from "./users_guard";
import {
  buildUsersQueryParams,
  DEFAULT_USER_SORT,
  nextUserSort,
  summarizeUserPacks,
  userAvatarName,
  USER_SORT_OPTIONS,
  USERS_SEARCH_DEBOUNCE_MS,
  type UserSortKey,
} from "./users_helpers";

export function UsersPanel({
  authMode,
  directory,
  packs,
  packsLoaded = true,
  catalogSources,
  currentPrincipal,
  packsQuery,
}: {
  authMode: SessionInfo["authMode"];
  directory: OrgDirectoryState;
  packs: readonly AccessPack[];
  packsLoaded?: boolean;
  catalogSources?: readonly AdminCatalogSource[];
  currentPrincipal: PrincipalView;
  packsQuery: { error: unknown; refetch: () => unknown };
}): ReactElement {
  const authEnabled = authMode !== null;
  const bookmark = useVisitBookmark("UsersPanel");
  const [roleFilter, setRoleFilter] = useVisitState<RoleFilterValue>(
    "UsersPanel.roleFilter",
    "all",
  );
  const [searchInput, setSearchInput] = useVisitState("UsersPanel.searchInput", "");
  const [debouncedSearch, setDebouncedSearch] = useVisitState("UsersPanel.appliedSearch", "");
  const [sort, setSort] = useVisitState<NonNullable<SortState<UserSortKey>>>(
    "UsersPanel.sort",
    DEFAULT_USER_SORT,
  );
  const [page, setPage] = useVisitState("UsersPanel.page", 1);

  const [createOpen, setCreateOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<AdminUser | null>(null);
  const [resetTarget, setResetTarget] = useState<AdminUser | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<AdminUser | null>(null);
  const [banTarget, setBanTarget] = useState<AdminUser | null>(null);

  useEffect(() => {
    if (debouncedSearch === searchInput.trim()) return;
    const timer = setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
      setPage(1);
    }, USERS_SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [debouncedSearch, searchInput, setDebouncedSearch, setPage]);

  const queryParams = useMemo(
    () => buildUsersQueryParams({ search: debouncedSearch, roleFilter, sort, page }),
    [debouncedSearch, roleFilter, sort, page],
  );

  const usersQuery = useQuery({
    ...usersQueryOptions(queryParams),
    enabled: authEnabled,
    placeholderData: keepPreviousData,
  });
  const data = usersQuery.error ? undefined : usersQuery.data;
  const failed = [usersQuery, packsQuery].find((query) => query.error);
  const updating = usersQuery.isPlaceholderData || searchInput.trim() !== debouncedSearch;

  useEffect(() => {
    if (!data || updating) return;
    const clamped = clampPage(page, data.total, data.page_size);
    if (clamped !== page) setPage(clamped);
  }, [data, page, updating, setPage]);

  useSetTitlebarActions(
    useMemo(
      () =>
        authEnabled ? (
          <HeaderTextAction
            icon={<PlusIcon />}
            variant="primary"
            onClick={() => setCreateOpen(true)}
          >
            新建成员
          </HeaderTextAction>
        ) : null,
      [authEnabled],
    ),
  );

  const departmentNameById = useMemo(
    () => new Map(Object.entries(data?.departmentLabels ?? {})),
    [data?.departmentLabels],
  );
  const packsById = useMemo(() => new Map(packs.map((pack) => [pack.id, pack])), [packs]);

  const summaries = useMemo(
    () => new Map(packs.map((pack) => [pack.id, summarizeAccessPack(pack, catalogSources)])),
    [packs, catalogSources],
  );

  function toggleSort(key: UserSortKey): void {
    setPage(1);
    setSort((current) => nextUserSort(current, key));
  }

  if (!authEnabled) {
    return (
      <EmptyPanel
        description="所有人共用同一身份，没有成员可管理。启用登录的方法见部署说明。"
        icon={<ShieldIcon />}
        text="当前为免登录模式"
      />
    );
  }

  const permissions = {
    packs,
    packsLoaded,
    catalogSources,
    packsError: packsQuery.error,
    onRefreshPacks: () => void packsQuery.refetch(),
  };

  return (
    <>
      <ListControlBar
        left={
          <>
            <ListToolGroup variant="quiet" label="成员筛选与排序">
              <ListControlCategory
                aria-label="角色"
                onValueChange={(next) => {
                  setRoleFilter(next);
                  setPage(1);
                }}
                options={ROLE_FILTER_OPTIONS}
                value={roleFilter}
              />
              <ListControlCategory
                aria-label="排序"
                onValueChange={(next) => {
                  const option = USER_SORT_OPTIONS.find(({ key, dir }) => `${key}-${dir}` === next);
                  if (!option) return;
                  setSort({ key: option.key, dir: option.dir });
                  setPage(1);
                }}
                options={USER_SORT_OPTIONS.map(({ key, dir, label }) => ({
                  value: `${key}-${dir}`,
                  label,
                }))}
                value={`${sort.key}-${sort.dir}`}
              />
            </ListToolGroup>
            {data && !updating && <ListCount shown={data.total} unit="人" />}
          </>
        }
        right={
          <ListControlSearch
            searching={updating || usersQuery.isPending}
            aria-label="搜索成员姓名或邮箱"
            onValueChange={setSearchInput}
            placeholder="搜索姓名或邮箱"
            value={searchInput}
          />
        }
      />

      <ListScrollBody
        bookmark={bookmark}
        resetKey={updating ? undefined : JSON.stringify(queryParams)}
      >
        {data?.users.length && updating ? <PanelProgress updating /> : null}
        {failed ? (
          <div className="mb-4">
            <LoadFailure error={failed.error} retry={() => void failed.refetch()} />
          </div>
        ) : null}

        {!data ? (
          usersQuery.isPending ? (
            <PanelProgress />
          ) : null
        ) : data.users.length === 0 ? (
          updating ? (
            <PanelProgress />
          ) : (
            <EmptyPanel
              text="没有符合条件的成员"
              action={
                <ListReset
                  searched={Boolean(debouncedSearch)}
                  filtered={roleFilter !== "all"}
                  onReset={() => {
                    setSearchInput("");
                    setDebouncedSearch("");
                    setRoleFilter("all");
                    setPage(1);
                  }}
                />
              }
            />
          )
        ) : (
          <div aria-busy={updating}>
            <ListTable stack className="table-fixed">
              <TableHeader>
                <TableRow>
                  <SortableHead
                    className="w-[46%] @lg/admin:w-[34%]"
                    k="name"
                    label="成员"
                    onToggle={toggleSort}
                    sort={sort}
                  />
                  <SortableHead
                    className="w-18 @max-lg/admin:hidden @xl/admin:w-24"
                    k="role"
                    label="角色"
                    onToggle={toggleSort}
                    sort={sort}
                  />
                  <TableHead className="@max-lg/admin:hidden">组织范围</TableHead>
                  <TableHead>数据权限包</TableHead>
                  <TableHead className="w-12" />
                </TableRow>
              </TableHeader>
              <TableBody inert={updating} className={updating ? "pa-refreshing" : undefined}>
                {data.users.map((user) => (
                  <UserRow
                    currentUserId={currentPrincipal.userId}
                    departmentNameById={departmentNameById}
                    key={user.id}
                    onBan={() => setBanTarget(user)}
                    onEdit={() => setEditTarget(user)}
                    onReset={authMode === "password" ? () => setResetTarget(user) : undefined}
                    onRevoke={() => setRevokeTarget(user)}
                    packsById={packsById}
                    access={
                      user.packIds.some((id) => summaries.get(id)?.hasPersonalDetails)
                        ? "含实名明细"
                        : !catalogSources || user.packIds.some((id) => !summaries.has(id))
                          ? "范围待核对"
                          : user.packIds.some((id) => summaries.get(id)?.drilldownCount)
                            ? "可看明细"
                            : undefined
                    }
                    user={user}
                  />
                ))}
              </TableBody>
            </ListTable>

            <div inert={updating} className={updating ? "pa-refreshing" : undefined}>
              <TablePager
                offset={(data.page - 1) * data.page_size}
                onOffset={(nextOffset) => setPage(Math.floor(nextOffset / data.page_size) + 1)}
                pageSize={data.page_size}
                total={data.total}
              />
            </div>
          </div>
        )}
      </ListScrollBody>

      <CreateUserDialog
        {...permissions}
        passwordRequired={authMode === "password"}
        directory={directory}
        onOpenChange={setCreateOpen}
        open={createOpen}
      />
      <EditAuthorizationSheet
        {...permissions}
        currentPrincipal={currentPrincipal}
        directory={{ ...directory, departmentLabels: data?.departmentLabels }}
        onClose={() => setEditTarget(null)}
        user={editTarget}
      />
      {authMode === "password" && (
        <ResetPasswordDialog onClose={() => setResetTarget(null)} user={resetTarget} />
      )}
      <RevokeCredentialsDialog
        currentPrincipal={currentPrincipal}
        onClose={() => setRevokeTarget(null)}
        user={revokeTarget}
      />
      <BanUserAlertDialog
        currentPrincipal={currentPrincipal}
        onClose={() => setBanTarget(null)}
        user={banTarget}
      />
    </>
  );
}

function UserRow({
  user,
  currentUserId,
  departmentNameById,
  packsById,
  access,
  onEdit,
  onReset,
  onRevoke,
  onBan,
}: {
  user: AdminUser;
  currentUserId: string;
  departmentNameById: ReadonlyMap<string, string>;
  access?: string;
  packsById: ReadonlyMap<string, AccessPack>;
  onEdit: () => void;
  onReset?: () => void;
  onRevoke: () => void;
  onBan: () => void;
}): ReactElement {
  const isSelf = isSelfAccount(user.id, currentUserId);
  const banGuard = guardSelfBan(user.id, currentUserId);
  const orgSummary = summarizeUserOrgScope(user.orgScope, departmentNameById);
  const known = user.packIds.filter((id) => packsById.has(id));
  const packSummary = [
    summarizeUserPacks(known, packsById),
    known.length < user.packIds.length ? `${user.packIds.length - known.length} 个待核对` : "",
  ]
    .filter(Boolean)
    .join("、");
  return (
    <OpenRow onOpen={onEdit}>
      <TableCell>
        <div className="flex min-w-0 items-center gap-2.5">
          <Avatar
            name={userAvatarName(user)}
            className="[--cromma-avatar-size:28px] @max-lg/admin:hidden"
          />
          <RowTitle
            description={
              <>
                <span className="block truncate" title={user.email}>
                  {user.email}
                </span>
                <span className="block truncate @lg/admin:hidden" title={orgSummary.text}>
                  {ROLE_LABELS[user.role]} ·{" "}
                  {user.orgScope.kind === "all"
                    ? "全部组织"
                    : orgSummary.kind === "empty"
                      ? "未授权组织"
                      : `指定范围（${(user.orgScope.organizations?.length ?? 0) + (user.orgScope.department_ids?.length ?? 0)} 项）`}
                </span>
              </>
            }
            title={
              <span className="flex min-w-0 items-center gap-x-2 gap-y-0.5 @max-sm/admin:flex-wrap">
                <RowOpener>{user.name}</RowOpener>
                {isSelf ? (
                  <span className="shrink-0 text-secondary text-xs font-normal">当前账号</span>
                ) : null}
                {user.banned ? <Tag className="shrink-0">已停用</Tag> : null}
              </span>
            }
          />
        </div>
      </TableCell>
      <TableCell className="text-secondary text-caption @max-lg/admin:hidden">
        {ROLE_LABELS[user.role]}
      </TableCell>
      <TableCell className="truncate text-secondary @max-lg/admin:hidden">
        {orgSummary.kind === "empty" ? (
          <span>未授权</span>
        ) : (
          <span title={orgSummary.text}>{orgSummary.text}</span>
        )}
      </TableCell>
      <TableCell className="truncate text-secondary">
        {packSummary ? (
          <span className="block truncate" title={packSummary}>
            {packSummary}
          </span>
        ) : null}
        {!user.packIds.length || orgSummary.kind === "empty" ? (
          <span className="block whitespace-normal text-xs">
            {user.packIds.length ? "未授权组织范围" : "无业务数据权限"}
          </span>
        ) : access ? (
          <span className="block whitespace-normal text-xs font-medium text-primary">{access}</span>
        ) : null}
      </TableCell>
      <ControlCell className="w-12 px-1.5">
        <RowMenu label={`成员操作：${user.name}`}>
          <MenuItem onClick={onEdit} icon={<PencilIcon />}>
            编辑权限
          </MenuItem>
          {onReset && (
            <MenuItem onClick={onReset} icon={<KeyRoundIcon />}>
              重置密码
            </MenuItem>
          )}
          <PopupSection>
            <MenuItem onClick={onRevoke} icon={<LogOutIcon />} variant="danger">
              撤销全部访问凭据
            </MenuItem>
            <MenuItem
              disabled={!banGuard.allowed}
              onClick={banGuard.allowed ? onBan : undefined}
              icon={user.banned ? <UserCheckIcon /> : <UserXIcon />}
              variant={user.banned ? "action" : "danger"}
            >
              {user.banned ? "恢复账号" : (banGuard.reason ?? "停用账号")}
            </MenuItem>
          </PopupSection>
        </RowMenu>
      </ControlCell>
    </OpenRow>
  );
}
