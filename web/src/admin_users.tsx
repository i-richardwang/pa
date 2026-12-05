import { useMemo, useState } from "react";
import { type Catalog, type Principal, api, useResource } from "./api.ts";
import { OrgTree } from "./org_tree.tsx";
import { ErrorText, Modal } from "./ui.tsx";

type Account = Pick<Principal, "email" | "name" | "role" | "orgScope" | "sensitiveScopes"> & {
  id: string;
  banned: boolean;
};
function AccountForm({
  account,
  cat,
  close,
  saved,
}: {
  account?: Account;
  cat: Catalog;
  close: () => void;
  saved: () => Promise<void>;
}) {
  const [role, setRole] = useState<Principal["role"]>(account?.role ?? "viewer");
  const [scope, setScope] = useState<Principal["orgScope"]>(
    account?.orgScope ?? { kind: "scoped" },
  );
  const [scopes, setScopes] = useState(account?.sensitiveScopes ?? []);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState<unknown>();
  return (
    <Modal title={account ? "编辑权限" : "新建用户"} onClose={close}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const form = new FormData(e.currentTarget);
          setBusy(true);
          setError(undefined);
          try {
            const authorization = { role, orgScope: scope, sensitiveScopes: scopes };
            if (account)
              await api(`/api/admin/users/${account.id}/authorization`, authorization, "PATCH");
            else
              await api("/api/admin/users", {
                name: form.get("name"),
                email: form.get("email"),
                password: form.get("password"),
                ...authorization,
              });
            await saved();
            close();
          } catch (e) {
            setError(e);
          } finally {
            setBusy(false);
          }
        }}
      >
        {account ? (
          <p>
            {account.name} · {account.email}
          </p>
        ) : (
          <>
            <label>
              姓名
              <input name="name" required maxLength={300} />
            </label>
            <label>
              邮箱
              <input name="email" type="email" required />
            </label>
            <label>
              密码
              <input
                name="password"
                autoComplete="new-password"
                type="password"
                required
                minLength={8}
                maxLength={128}
              />
            </label>
          </>
        )}
        <label>
          角色
          <select value={role} onChange={(e) => setRole(e.target.value as Principal["role"])}>
            {["viewer", "analyst", "admin"].map((r) => (
              <option key={r}>{r}</option>
            ))}
          </select>
        </label>
        <label>
          组织范围
          <select
            value={scope.kind}
            onChange={(e) =>
              setScope(e.target.value === "all" ? { kind: "all" } : { kind: "scoped" })
            }
          >
            <option value="all">全部组织</option>
            <option value="scoped">指定组织/部门</option>
          </select>
        </label>
        {scope.kind === "scoped" && (
          <OrgTree
            value={scope}
            onChange={(selection) => setScope({ kind: "scoped", ...selection })}
          />
        )}
        <fieldset>
          <legend>敏感域授权</legend>
          {cat.sensitive_domains?.map((s) => (
            <label key={s.id} className="check">
              <input
                type="checkbox"
                checked={scopes.includes(s.id)}
                onChange={(e) =>
                  setScopes(
                    e.target.checked ? [...scopes, s.id] : scopes.filter((id) => id !== s.id),
                  )
                }
              />
              {s.title}
              <small>
                {[s.description, s.allowed_roles?.join(" / ")].filter(Boolean).join(" · ")}
              </small>
            </label>
          ))}
        </fieldset>
        <ErrorText error={error} />
        <button className="primary" type="submit" disabled={busy}>
          保存用户
        </button>
      </form>
    </Modal>
  );
}
function ResetPassword({ account, close }: { account: Account; close: () => void }) {
  const [error, setError] = useState<unknown>(),
    [busy, setBusy] = useState(false);
  return (
    <Modal title="重置密码" onClose={close}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const password = new FormData(e.currentTarget).get("password");
          setBusy(true);
          try {
            await api(`/api/admin/users/${account.id}/reset-password`, { password });
            close();
          } catch (e) {
            setError(e);
          } finally {
            setBusy(false);
          }
        }}
      >
        <p>{account.email}</p>
        <label>
          新密码
          <input
            type="password"
            name="password"
            autoComplete="new-password"
            minLength={8}
            maxLength={128}
            required
          />
        </label>
        <ErrorText error={error} />
        <button type="submit" disabled={busy}>
          确认重置
        </button>
      </form>
    </Modal>
  );
}
export function Users({ principal, cat }: { principal: Principal; cat: Catalog }) {
  const [offset, setOffset] = useState(0),
    [editor, setEditor] = useState<Account | "new">(),
    [reset, setReset] = useState<Account>();
  const [error, setError] = useState<unknown>(),
    [pending, setPending] = useState<string>();
  const users = useResource<Account[]>(`/api/admin/users?limit=25&offset=${offset}`);
  const departments = cat.org_directory.departments;
  const departmentNames = useMemo(
    () => new Map(departments.map((d) => [d.department_id, d.department_name])),
    [departments],
  );
  return (
    <section className="governance-section">
      <header className="row">
        <h2>成员与权限</h2>
        <button type="button" className="primary" onClick={() => setEditor("new")}>
          新建用户
        </button>
      </header>
      <ErrorText error={error ?? users.error} />
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              {["成员", "角色", "组织范围", "敏感域", "状态", "操作"].map((h) => (
                <th key={h}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {users.data?.map((u) => (
              <tr key={u.id}>
                <td>
                  <strong>{u.name}</strong>
                  <small>{u.email}</small>
                </td>
                <td>{u.role}</td>
                <td>
                  {u.orgScope.kind === "all"
                    ? "全部组织"
                    : [
                        ...(u.orgScope.organizations ?? []),
                        ...(u.orgScope.department_ids ?? []).map(
                          (id) => departmentNames.get(id) ?? id,
                        ),
                      ].join("、") || "未授权"}
                </td>
                <td>
                  {u.sensitiveScopes
                    .map((id) => cat.sensitive_domains?.find((d) => d.id === id)?.title ?? id)
                    .join("、") || "—"}
                </td>
                <td>{u.banned ? "已封禁" : "正常"}</td>
                <td>
                  <div className="actions">
                    <button type="button" onClick={() => setEditor(u)}>
                      编辑权限
                    </button>
                    <button type="button" onClick={() => setReset(u)}>
                      重置密码
                    </button>
                    <button
                      type="button"
                      disabled={u.id === principal.userId || pending === u.id}
                      onClick={async () => {
                        setPending(u.id);
                        try {
                          await api(`/api/admin/users/${u.id}/ban`, { banned: !u.banned });
                          await users.refetch();
                        } catch (e) {
                          setError(e);
                        } finally {
                          setPending(undefined);
                        }
                      }}
                    >
                      {u.banned ? "解封" : "封禁"}
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="actions">
        <button type="button" disabled={!offset} onClick={() => setOffset(offset - 25)}>
          上一页
        </button>
        <span>第 {offset / 25 + 1} 页</span>
        <button
          type="button"
          disabled={users.data?.length !== 25}
          onClick={() => setOffset(offset + 25)}
        >
          下一页
        </button>
      </div>
      {editor && (
        <AccountForm
          account={editor === "new" ? undefined : editor}
          cat={cat}
          close={() => setEditor(undefined)}
          saved={async () => {
            if (editor !== "new" && editor.id === principal.userId) {
              location.reload();
              return;
            }
            if (editor === "new" && offset) setOffset(0);
            await users.refetch();
          }}
        />
      )}
      {reset && <ResetPassword account={reset} close={() => setReset(undefined)} />}
    </section>
  );
}
