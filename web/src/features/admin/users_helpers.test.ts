import { describe, expect, test } from "bun:test";
import {
  buildDepartmentNameMap,
  buildUsersQueryParams,
  DEFAULT_USER_SORT,
  emailProblem,
  findUnknownPackIds,
  isUserRole,
  NEW_USER_FORM,
  nextUserSort,
  passwordProblem,
  permittedGrant,
  resolveOrgScopeForMode,
  summarizeUserPacks,
  togglePackId,
  USERS_PAGE_SIZE,
  userAvatarName,
} from "./users_helpers";

describe("users_helpers", () => {
  test("isUserRole 仅接受 user 与 admin", () => {
    expect(isUserRole("user")).toBe(true);
    expect(isUserRole("admin")).toBe(true);
    expect(isUserRole("all")).toBe(false);
    expect(isUserRole(null)).toBe(false);
  });

  test("userAvatarName 优先取完整姓名，缺省回退邮箱或问号", () => {
    expect(userAvatarName({ name: " 张三", email: "zhang@example.com" })).toBe("张三");
    expect(userAvatarName({ name: "alice", email: "a@example.com" })).toBe("alice");
    expect(userAvatarName({ name: "   ", email: "bob@example.com" })).toBe("bob@example.com");
    expect(userAvatarName({ name: "", email: "" })).toBe("?");
  });

  test("nextUserSort 在同列翻转方向并在切换列时默认升序", () => {
    expect(nextUserSort(DEFAULT_USER_SORT, "created_at")).toEqual({
      key: "created_at",
      dir: "asc",
    });
    expect(nextUserSort({ key: "name", dir: "asc" }, "name")).toEqual({
      key: "name",
      dir: "desc",
    });
    expect(nextUserSort({ key: "name", dir: "desc" }, "email")).toEqual({
      key: "email",
      dir: "asc",
    });
    expect(nextUserSort(null, "role")).toEqual({ key: "role", dir: "asc" });
  });

  test("buildUsersQueryParams 按筛选、排序与分页构建查询参数", () => {
    expect(
      buildUsersQueryParams({
        search: "",
        roleFilter: "all",
        sort: null,
        page: 1,
      }),
    ).toEqual({
      sort: "created_at",
      order: "desc",
      page: 1,
      page_size: USERS_PAGE_SIZE,
    });

    expect(
      buildUsersQueryParams({
        search: "alice",
        roleFilter: "user",
        sort: { key: "name", dir: "asc" },
        page: 3,
      }),
    ).toEqual({
      search: "alice",
      role: "user",
      sort: "name",
      order: "asc",
      page: 3,
      page_size: USERS_PAGE_SIZE,
    });
  });

  test("togglePackId 与 resolveOrgScopeForMode 保持无重复状态转换", () => {
    expect(togglePackId(["a"], "b", true)).toEqual(["a", "b"]);
    expect(togglePackId(["a", "b"], "b", true)).toEqual(["a", "b"]);
    expect(togglePackId(["a", "b"], "a", false)).toEqual(["b"]);

    expect(resolveOrgScopeForMode("all")).toEqual({ kind: "all" });
    expect(resolveOrgScopeForMode("scoped")).toEqual({ kind: "scoped" });
    expect(resolveOrgScopeForMode("other")).toBeNull();
  });

  test("新建用户表单的初始值是最小权限：普通用户、空组织与空权限包", () => {
    expect(NEW_USER_FORM).toEqual({
      name: "",
      email: "",
      password: "",
      role: "user",
      orgScope: { kind: "scoped" },
      packIds: [],
    });
  });

  test("提交前说出邮箱和密码哪里不对", () => {
    expect(emailProblem(" ")).toBe("请填写邮箱");
    expect(emailProblem("someone@")).toBe("请填写有效的邮箱地址");
    expect(emailProblem(" a@b.com ")).toBeNull();
    expect(passwordProblem("")).toBe("请填写密码");
    expect(passwordProblem("short")).toBe("密码至少 8 位");
    expect(passwordProblem("12345678")).toBeNull();
  });

  test("目录名称映射", () => {
    const directory = {
      organizations: ["研发中心"],
      departments: [
        {
          department_id: "d_ai",
          department_name: "人工智能实验室",
          department_id_path: "d_rd/d_ai",
          organization: "研发中心",
          parent_id: null,
        },
      ],
    };

    expect(buildDepartmentNameMap(directory).get("d_ai")).toBe("人工智能实验室");
    expect(buildDepartmentNameMap(undefined).size).toBe(0);
  });

  test("permittedGrant 规范化 packIds 并按原样保留未知 ID，绝不静默丢弃", () => {
    expect(
      permittedGrant({
        role: "admin",
        orgScope: { kind: "all" },
        packIds: ["headcount_plan", "core_hr", "core_hr", "newly_created_by_other_admin"],
      }),
    ).toEqual({
      role: "admin",
      orgScope: { kind: "all" },
      packIds: ["core_hr", "headcount_plan", "newly_created_by_other_admin"],
    });

    expect(
      permittedGrant({
        role: "user",
        orgScope: { kind: "scoped", organizations: ["研发中心"] },
        packIds: ["b", "a", "b"],
      }),
    ).toEqual({
      role: "user",
      orgScope: { kind: "scoped", organizations: ["研发中心"] },
      packIds: ["a", "b"],
    });
  });

  test("findUnknownPackIds 识别本地权限包列表中尚未出现的去重排序 ID", () => {
    expect(
      findUnknownPackIds(
        ["pack_z", "core_hr", "pack_a", "pack_z"],
        [{ id: "core_hr" }, { id: "headcount_plan" }],
      ),
    ).toEqual(["pack_a", "pack_z"]);
    expect(findUnknownPackIds(["core_hr"], [{ id: "core_hr" }])).toEqual([]);
  });

  test("summarizeUserPacks 汇总成员绑定的配置包名称，未分配时返回空串", () => {
    const packsById = new Map([
      ["core_hr", { id: "core_hr", name: "基础人事" }],
      ["plan", { id: "plan", name: "编制计划" }],
    ]);
    expect(summarizeUserPacks(["core_hr", "plan", "unknown_pack"], packsById)).toBe(
      "基础人事、编制计划、unknown_pack",
    );
    expect(summarizeUserPacks([], packsById)).toBe("");
  });
});
