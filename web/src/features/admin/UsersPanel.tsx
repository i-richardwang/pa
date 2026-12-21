import { LoadingMark } from "@pa/result-view";
import type { AdminUser, KernelOrgDirectoryView, PrincipalView } from "@pa/kernel/protocol";
import { useQuery } from "@tanstack/react-query";
import { KeyRoundIcon, PlusIcon, ShieldIcon, UserCheckIcon, UserXIcon } from "lucide-react";
import { type ReactElement, useEffect, useMemo, useState } from "react";
import { formatSensitiveScope } from "#/features/auth";
import { errorText } from "#/lib/errors";
import { type GrantableSensitivity, usersQueryOptions } from "#/queries";
import {
  Alert,
  AlertTitle,
  Badge,
  EmptyPanel,
  HeaderTextAction,
  ListControlBar,
  ListControlSearch,
  ListSegment,
  ListSegmentGroup,
  MenuItem,
  PopupSection,
  RowBadge,
  RowMenu,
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
import { BanUserAlertDialog, ResetPasswordDialog } from "./UserActionDialogs";
import { CreateUserDialog, EditAuthorizationSheet } from "./UserEditorDialog";
import {
  clampPage,
  guardSelfBan,
  isSelfAccount,
  ROLE_FILTER_OPTIONS,
  type RoleFilterValue,
  SELF_BAN_HINT,
  summarizeUserOrgScope,
  USER_ROLE_LABELS,
} from "./users_guard";
import {
  buildDepartmentNameMap,
  buildUsersQueryParams,
  DEFAULT_USER_SORT,
  nextUserSort,
  USERS_PAGE_SIZE,
  USERS_SEARCH_DEBOUNCE_MS,
  type UserSortKey,
  userInitial,
} from "./users_helpers";

export function UsersPanel({
  authEnabled,
  directory,
  sensitivities,
  currentPrincipal,
}: {
  authEnabled: boolean;
  directory: KernelOrgDirectoryView | undefined;
  sensitivities: readonly GrantableSensitivity[];
  currentPrincipal: PrincipalView;
}): ReactElement {
  const [roleFilter, setRoleFilter] = useState<RoleFilterValue>("all");
  const [searchInput, setSearchInput] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [sort, setSort] = useState<SortState<UserSortKey>>(DEFAULT_USER_SORT);
  const [page, setPage] = useState(1);

  const [createOpen, setCreateOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<AdminUser | null>(null);
  const [resetTarget, setResetTarget] = useState<AdminUser | null>(null);
  const [banTarget, setBanTarget] = useState<AdminUser | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
      setPage(1);
    }, USERS_SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const queryParams = useMemo(
    () =>
      buildUsersQueryParams({
        search: debouncedSearch,
        roleFilter,
        sort,
        page,
        pageSize: USERS_PAGE_SIZE,
      }),
    [debouncedSearch, roleFilter, sort, page],
  );

  const usersQuery = useQuery({ ...usersQueryOptions(queryParams), enabled: authEnabled });
  const data = usersQuery.data;
  const error = errorText(usersQuery.error);

  useEffect(() => {
    if (!data) return;
    const clamped = clampPage(page, data.total, data.page_size);
    if (clamped !== page) setPage(clamped);
  }, [data, page]);

  useSetTitlebarActions(
    useMemo(
      () =>
        authEnabled ? (
          <HeaderTextAction onClick={() => setCreateOpen(true)}>
            <PlusIcon aria-hidden="true" />
            新建用户
          </HeaderTextAction>
        ) : null,
      [authEnabled],
    ),
  );

  const departmentNameById = useMemo(() => buildDepartmentNameMap(directory), [directory]);

  function toggleSort(key: UserSortKey): void {
    setPage(1);
    setSort((current) => nextUserSort(current, key));
  }

  if (!authEnabled) {
    return (
      <EmptyPanel
        description="服务正以本地开放模式运行。配置 PA_AUTH_SECRET 后即可管理成员账号、组织范围与敏感域权限。"
        icon={<ShieldIcon />}
        text="当前未启用账号认证模式"
      />
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <ListControlBar
        left={
          <ListSegmentGroup label="按角色筛选">
            {ROLE_FILTER_OPTIONS.map((option) => (
              <ListSegment
                key={option.value}
                onClick={() => {
                  setRoleFilter(option.value);
                  setPage(1);
                }}
                selected={roleFilter === option.value}
              >
                {option.label}
              </ListSegment>
            ))}
          </ListSegmentGroup>
        }
        right={
          <div className="flex items-center gap-2">
            {data ? (
              <span className="hidden text-secondary text-2xs tabular-nums sm:inline">
                共 {data.total} 位成员
              </span>
            ) : null}
            <ListControlSearch
              aria-label="搜索成员姓名或邮箱"
              onValueChange={setSearchInput}
              placeholder="搜索姓名或邮箱"
              value={searchInput}
            />
          </div>
        }
      />

      {error ? (
        <Alert variant="error">
          <AlertTitle>{error}</AlertTitle>
        </Alert>
      ) : null}

      {usersQuery.isPending && !data ? (
        <LoadingMark className="py-16" />
      ) : !data || data.users.length === 0 ? (
        <EmptyPanel
          text={debouncedSearch || roleFilter !== "all" ? "没有匹配的成员" : "暂无成员账号"}
        />
      ) : (
        <div className={usersQuery.isFetching ? "opacity-60 transition-opacity" : undefined}>
          <Table>
            <TableHeader>
              <TableRow>
                <SortableHead k="name" label="成员" onToggle={toggleSort} sort={sort} />
                <SortableHead k="email" label="邮箱" onToggle={toggleSort} sort={sort} />
                <SortableHead k="role" label="角色" onToggle={toggleSort} sort={sort} />
                <TableHead>组织范围</TableHead>
                <TableHead>敏感域</TableHead>
                <SortableHead k="banned" label="状态" onToggle={toggleSort} sort={sort} />
                <TableHead className="w-12" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.users.map((user) => {
                const isSelf = isSelfAccount(user.id, currentPrincipal.userId);
                const banGuard = guardSelfBan(user.id, currentPrincipal.userId);
                const orgSummary = summarizeUserOrgScope(user.orgScope, departmentNameById);
                const sensitiveLabels = user.implicit_all_sensitivities
                  ? ["管理员默认拥有全部敏感域和实名明细权限"]
                  : user.sensitiveScopes.map(
                      (id) =>
                        sensitivities.find((d) => d.id === id)?.title ?? formatSensitiveScope(id),
                    );
                if (user.allowDrilldown && !user.implicit_all_sensitivities)
                  sensitiveLabels.push("实名明细");

                return (
                  <TableRow key={user.id}>
                    <TableCell>
                      <div className="flex items-center gap-2.5">
                        <RowBadge>{userInitial(user)}</RowBadge>
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span className="max-w-44 truncate font-book text-primary">
                            {user.name}
                          </span>
                          {isSelf ? <Badge>当前账号</Badge> : null}
                        </div>
                      </div>
                    </TableCell>
                    <TableCell className="max-w-56 truncate text-secondary">{user.email}</TableCell>
                    <TableCell>
                      <Badge variant={user.role === "admin" ? "success" : "neutral"}>
                        {USER_ROLE_LABELS[user.role]}
                      </Badge>
                    </TableCell>
                    <TableCell className="max-w-60 whitespace-normal">
                      {orgSummary.kind === "empty" ? (
                        <Badge variant="warning">{orgSummary.text}</Badge>
                      ) : (
                        <span className="line-clamp-2 text-primary" title={orgSummary.text}>
                          {orgSummary.text}
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="max-w-48 whitespace-normal text-secondary">
                      {sensitiveLabels.length > 0 ? sensitiveLabels.join("、") : "—"}
                    </TableCell>
                    <TableCell>
                      <Badge variant={user.banned ? "error" : "success"}>
                        {user.banned ? "已封禁" : "正常"}
                      </Badge>
                    </TableCell>
                    <TableCell className="px-1.5">
                      <RowMenu label={`成员操作：${user.name}`}>
                        <MenuItem onClick={() => setEditTarget(user)}>
                          <ShieldIcon aria-hidden="true" />
                          编辑权限
                        </MenuItem>
                        <MenuItem onClick={() => setResetTarget(user)}>
                          <KeyRoundIcon aria-hidden="true" />
                          重置密码
                        </MenuItem>
                        <PopupSection>
                          <MenuItem
                            disabled={!banGuard.allowed}
                            onClick={() => {
                              if (banGuard.allowed) setBanTarget(user);
                            }}
                            title={banGuard.reason}
                          >
                            {user.banned ? (
                              <>
                                <UserCheckIcon aria-hidden="true" />
                                解除封禁
                              </>
                            ) : (
                              <>
                                <UserXIcon aria-hidden="true" />
                                {banGuard.allowed ? "封禁账号" : SELF_BAN_HINT}
                              </>
                            )}
                          </MenuItem>
                        </PopupSection>
                      </RowMenu>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>

          <TablePager
            offset={(clampPage(page, data.total, data.page_size) - 1) * data.page_size}
            onOffset={(nextOffset) => setPage(Math.floor(nextOffset / data.page_size) + 1)}
            pageSize={data.page_size}
            total={data.total}
          />
        </div>
      )}

      <CreateUserDialog
        directory={directory}
        onOpenChange={setCreateOpen}
        open={createOpen}
        sensitivities={sensitivities}
      />

      <EditAuthorizationSheet
        directory={directory}
        sensitivities={sensitivities}
        currentPrincipal={currentPrincipal}
        onClose={() => setEditTarget(null)}
        user={editTarget}
      />

      <ResetPasswordDialog onClose={() => setResetTarget(null)} user={resetTarget} />

      <BanUserAlertDialog
        currentPrincipal={currentPrincipal}
        onClose={() => setBanTarget(null)}
        user={banTarget}
      />
    </div>
  );
}
