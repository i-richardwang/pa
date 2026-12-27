import type {
  AccessPack,
  AdminCatalogSource,
  AdminUser,
  PrincipalView,
} from "@pa/server/console-protocol";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  KeyRoundIcon,
  PencilIcon,
  PlusIcon,
  ShieldIcon,
  UserCheckIcon,
  UserXIcon,
} from "lucide-react";
import { type ReactElement, useEffect, useMemo, useState } from "react";
import { usersQueryOptions } from "#/queries";
import { ROLE_LABELS } from "#/shared/labels";
import { LoadFailure } from "#/shared/LoadFailure";
import {
  Badge,
  ControlCell,
  EmptyPanel,
  HeaderTextAction,
  ListControlBar,
  ListControlCategory,
  ListControlSearch,
  ListScrollBody,
  Magpie,
  MenuItem,
  OpenRow,
  PopupSection,
  RowMenu,
  RowOpener,
  RowTitle,
  SortableHead,
  type SortState,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TablePager,
  TableRow,
  useSetTitlebarActions,
} from "#/ui/index";
import { PanelProgress } from "./PanelProgress";
import { BanUserAlertDialog, ResetPasswordDialog } from "./UserActionDialogs";
import { CreateUserDialog, EditAuthorizationSheet } from "./UserEditorDialog";
import type { OrgDirectoryState } from "./UserPermissionFields";
import {
  clampPage,
  guardSelfBan,
  isSelfAccount,
  ROLE_FILTER_OPTIONS,
  type RoleFilterValue,
  summarizeUserOrgScope,
} from "./users_guard";
import {
  buildDepartmentNameMap,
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
  authEnabled,
  directory,
  packs,
  packsLoaded = true,
  catalogSources,
  currentPrincipal,
  packsQuery,
}: {
  authEnabled: boolean;
  directory: OrgDirectoryState;
  packs: readonly AccessPack[];
  packsLoaded?: boolean;
  catalogSources?: readonly AdminCatalogSource[];
  currentPrincipal: PrincipalView;
  packsQuery: { error: unknown; refetch: () => unknown };
}): ReactElement {
  const [roleFilter, setRoleFilter] = useState<RoleFilterValue>("all");
  const [searchInput, setSearchInput] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [sort, setSort] = useState<NonNullable<SortState<UserSortKey>>>(DEFAULT_USER_SORT);
  const [page, setPage] = useState(1);

  const [createOpen, setCreateOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<AdminUser | null>(null);
  const [resetTarget, setResetTarget] = useState<AdminUser | null>(null);
  const [banTarget, setBanTarget] = useState<AdminUser | null>(null);

  useEffect(() => {
    if (debouncedSearch === searchInput.trim()) return;
    const timer = setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
      setPage(1);
    }, USERS_SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [debouncedSearch, searchInput]);

  const queryParams = useMemo(
    () => buildUsersQueryParams({ search: debouncedSearch, roleFilter, sort, page }),
    [debouncedSearch, roleFilter, sort, page],
  );

  const usersQuery = useQuery({
    ...usersQueryOptions(queryParams),
    enabled: authEnabled,
    placeholderData: keepPreviousData,
  });
  const data = usersQuery.data;
  const failed = [usersQuery, packsQuery].find((query) => query.error);
  const updating = usersQuery.isPlaceholderData || searchInput.trim() !== debouncedSearch;

  useEffect(() => {
    if (!data || updating) return;
    const clamped = clampPage(page, data.total, data.page_size);
    if (clamped !== page) setPage(clamped);
  }, [data, page, updating]);

  useSetTitlebarActions(
    useMemo(
      () =>
        authEnabled ? (
          <HeaderTextAction onClick={() => setCreateOpen(true)}>
            <PlusIcon aria-hidden="true" />
            新建成员
          </HeaderTextAction>
        ) : null,
      [authEnabled],
    ),
  );

  const departmentNameById = useMemo(
    () => buildDepartmentNameMap(directory.data),
    [directory.data],
  );
  const packsById = useMemo(() => new Map(packs.map((pack) => [pack.id, pack])), [packs]);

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
                const option = USER_SORT_OPTIONS.find(({ key }) => key === next);
                if (!option) return;
                setSort({ key: option.key, dir: option.dir });
                setPage(1);
              }}
              options={USER_SORT_OPTIONS.map(({ key, label }) => ({ value: key, label }))}
              value={sort.key}
            />
          </>
        }
        right={
          <ListControlSearch
            aria-label="搜索成员姓名或邮箱"
            onValueChange={setSearchInput}
            placeholder="搜索姓名或邮箱"
            value={searchInput}
          />
        }
      />

      <ListScrollBody>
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
            <EmptyPanel text="没有符合条件的成员" />
          )
        ) : (
          <div aria-busy={updating}>
            <Table className="table-fixed">
              <TableHeader>
                <TableRow>
                  <SortableHead
                    className="@xl/admin:w-1/2 @3xl/admin:w-[34%]"
                    k="name"
                    label="成员"
                    onToggle={toggleSort}
                    sort={sort}
                  />
                  <SortableHead
                    className="w-23 @xl/admin:w-28"
                    k="role"
                    label="角色"
                    onToggle={toggleSort}
                    sort={sort}
                  />
                  <TableHead className="@max-xl/admin:hidden">组织范围</TableHead>
                  <TableHead className="@max-3xl/admin:hidden">数据权限包</TableHead>
                  <TableHead className="w-12" />
                </TableRow>
              </TableHeader>
              <TableBody
                inert={updating}
                className="inert:opacity-50 transition-opacity motion-reduce:transition-none"
              >
                {data.users.map((user) => (
                  <UserRow
                    currentUserId={currentPrincipal.userId}
                    departmentNameById={departmentNameById}
                    key={user.id}
                    onBan={() => setBanTarget(user)}
                    onEdit={() => setEditTarget(user)}
                    onReset={() => setResetTarget(user)}
                    packsById={packsById}
                    user={user}
                  />
                ))}
              </TableBody>
            </Table>

            <TablePager
              offset={(data.page - 1) * data.page_size}
              onOffset={(nextOffset) => setPage(Math.floor(nextOffset / data.page_size) + 1)}
              pageSize={data.page_size}
              total={data.total}
            />
          </div>
        )}
      </ListScrollBody>

      <CreateUserDialog
        {...permissions}
        directory={directory}
        onOpenChange={setCreateOpen}
        open={createOpen}
      />
      <EditAuthorizationSheet
        {...permissions}
        currentPrincipal={currentPrincipal}
        directory={directory}
        onClose={() => setEditTarget(null)}
        user={editTarget}
      />
      <ResetPasswordDialog onClose={() => setResetTarget(null)} user={resetTarget} />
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
  onEdit,
  onReset,
  onBan,
}: {
  user: AdminUser;
  currentUserId: string;
  departmentNameById: ReadonlyMap<string, string>;
  packsById: ReadonlyMap<string, AccessPack>;
  onEdit: () => void;
  onReset: () => void;
  onBan: () => void;
}): ReactElement {
  const isSelf = isSelfAccount(user.id, currentUserId);
  const banGuard = guardSelfBan(user.id, currentUserId);
  const orgSummary = summarizeUserOrgScope(user.orgScope, departmentNameById);
  const packSummary = summarizeUserPacks(user.packIds, packsById);
  return (
    <OpenRow onOpen={onEdit}>
      <TableCell>
        <div className="flex min-w-0 items-center gap-2.5">
          <Magpie.Avatar
            name={userAvatarName(user)}
            className="[--cromma-avatar-size:28px] @max-xs/admin:hidden"
          />
          <RowTitle
            description={user.email}
            title={
              <span className="flex min-w-0 items-center gap-2">
                <RowOpener>{user.name}</RowOpener>
                {isSelf ? (
                  <span className="shrink-0 text-secondary text-xs font-normal">当前账号</span>
                ) : null}
                {user.banned ? <Badge className="shrink-0">已停用</Badge> : null}
              </span>
            }
          />
        </div>
      </TableCell>
      <TableCell className="text-secondary text-caption">{ROLE_LABELS[user.role]}</TableCell>
      <TableCell className="truncate text-secondary @max-xl/admin:hidden">
        {orgSummary.kind === "empty" ? (
          <Badge variant="warning">未授权</Badge>
        ) : (
          <span title={orgSummary.text}>{orgSummary.text}</span>
        )}
      </TableCell>
      <TableCell className="truncate text-secondary @max-3xl/admin:hidden">
        {packSummary ? (
          <span title={packSummary}>{packSummary}</span>
        ) : (
          <Badge variant="warning">未分配</Badge>
        )}
      </TableCell>
      <ControlCell className="w-12 px-1.5">
        <RowMenu label={`成员操作：${user.name}`}>
          <MenuItem onClick={onEdit}>
            <PencilIcon aria-hidden="true" />
            编辑权限
          </MenuItem>
          <MenuItem onClick={onReset}>
            <KeyRoundIcon aria-hidden="true" />
            重置密码
          </MenuItem>
          <PopupSection>
            <MenuItem disabled={!banGuard.allowed} onClick={banGuard.allowed ? onBan : undefined}>
              {user.banned ? (
                <UserCheckIcon aria-hidden="true" />
              ) : (
                <UserXIcon aria-hidden="true" />
              )}
              {user.banned ? "恢复账号" : (banGuard.reason ?? "停用账号")}
            </MenuItem>
          </PopupSection>
        </RowMenu>
      </ControlCell>
    </OpenRow>
  );
}
