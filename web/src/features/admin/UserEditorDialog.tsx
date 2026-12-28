import type { AdminUser, AuthorizationGrant, PrincipalView } from "@pa/server/console-protocol";
import { type FormEvent, type ReactElement, useEffect, useId, useState } from "react";
import { errorText } from "#/lib/errors";
import { useCreateUserMutation, useUpdateUserAuthMutation } from "#/queries";
import {
  Magpie,
  useOverlaySession,
  DialogClose,
  Form,
  FormError,
  Hint,
  Input,
  PasswordInput,
  SheetSection,
  toastManager,
} from "#/ui/index";
import {
  AccessFields,
  type OrgDirectoryState,
  type PermissionPacks,
  RoleSelect,
} from "./UserPermissionFields";
import {
  guardSelfRoleChange,
  isSelfAccount,
  SELF_ROLE_DEMOTION_HINT,
  type UserRole,
} from "./users_guard";
import {
  type CreateUserForm,
  emailProblem,
  NEW_USER_FORM,
  passwordProblem,
  permittedGrant,
} from "./users_helpers";

export function CreateUserDialog({
  open,
  onOpenChange,
  directory,
  ...permissions
}: PermissionPacks & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  directory: OrgDirectoryState;
}): ReactElement {
  const createMutation = useCreateUserMutation();
  const { reset } = createMutation;

  const [form, setForm] = useState(NEW_USER_FORM);
  const { name, email, password, ...grant } = form;
  const change = (patch: Partial<CreateUserForm>) => {
    reset();
    setForm((current) => ({ ...current, ...patch }));
  };

  useEffect(() => {
    if (!open) return;
    reset();
    setForm(NEW_USER_FORM);
  }, [open, reset]);

  async function handleSubmit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (createMutation.isPending) return;
    try {
      const created = await createMutation.mutateAsync({
        name: name.trim(),
        email: email.trim(),
        password,
        ...permittedGrant(grant),
      });
      toastManager.add({ type: "success", title: `已创建成员「${created.name}」` });
      onOpenChange(false);
    } catch {
      // The form shows why it was turned down.
    }
  }

  const error = errorText(createMutation.error);

  return (
    <Magpie.Dialog
      busy={createMutation.isPending}
      title="新建成员"
      size="lg"
      description={<span className="sr-only">创建账号并设置可查看的数据</span>}
      onOpenChange={onOpenChange}
      open={open}
    >
      <Magpie.DialogForm onSubmit={(event) => void handleSubmit(event)}>
        <Magpie.DialogBody>
          <div data-expandable-form="" inert={createMutation.isPending}>
            <SheetSection>
              <div className="grid gap-3 sm:grid-cols-2">
                <Magpie.Field
                  validate={(value) => (String(value).trim() ? null : "请填写姓名")}
                  label="姓名"
                >
                  <Input
                    maxLength={300}
                    onChange={(event) => change({ name: event.target.value })}
                    value={name}
                  />
                </Magpie.Field>
                <Magpie.Field validate={(value) => emailProblem(String(value))} label="邮箱">
                  <Input
                    autoCapitalize="none"
                    autoComplete="off"
                    inputMode="email"
                    onChange={(event) => change({ email: event.target.value })}
                    value={email}
                  />
                </Magpie.Field>
                <Magpie.Field
                  className="relative"
                  validate={(value) => passwordProblem(String(value))}
                  label="初始密码（至少 8 位）"
                >
                  <PasswordInput
                    autoComplete="new-password"
                    maxLength={128}
                    onChange={(event) => change({ password: event.target.value })}
                    value={password}
                  />
                </Magpie.Field>
                <RoleSelect onChange={(next) => change({ role: next })} role={grant.role} />
              </div>
            </SheetSection>
            <AccessFields {...permissions} directory={directory} grant={grant} onChange={change} />
          </div>
        </Magpie.DialogBody>
        <FormError>{error}</FormError>
        <Magpie.DialogFooter>
          <DialogClose
            disabled={createMutation.isPending}
            render={<Magpie.Button variant="ghost" />}
          >
            取消
          </DialogClose>
          <Magpie.Button loading={createMutation.isPending} type="submit" variant="primary">
            创建成员
          </Magpie.Button>
        </Magpie.DialogFooter>
      </Magpie.DialogForm>
    </Magpie.Dialog>
  );
}

type EditAuthorizationSheetProps = PermissionPacks & {
  user: AdminUser | null;
  directory: OrgDirectoryState;
  currentPrincipal: PrincipalView;
  onClose: () => void;
};

export function EditAuthorizationSheet({
  user,
  directory,
  currentPrincipal,
  onClose,
  ...permissions
}: EditAuthorizationSheetProps): ReactElement | null {
  return user ? (
    <EditAuthorizationSession
      {...permissions}
      currentPrincipal={currentPrincipal}
      directory={directory}
      key={`${user.id}@${user.revision}`}
      onClose={onClose}
      user={user}
    />
  ) : null;
}

/** A set can be checked in a different order without changing anyone's access. */
function sameMembers(before: readonly string[] = [], after: readonly string[] = []): boolean {
  const old = new Set(before);
  return old.size === new Set(after).size && after.every((id) => old.has(id));
}

function changedGrant(before: AuthorizationGrant, after: AuthorizationGrant): string[] {
  const previous = before.orgScope;
  const next = after.orgScope;
  const changes: string[] = [];
  if (before.role !== after.role)
    changes.push(after.role === "admin" ? "设为管理员" : "设为普通用户");
  if (
    previous.kind !== next.kind ||
    (previous.kind === "scoped" &&
      next.kind === "scoped" &&
      (!sameMembers(previous.organizations, next.organizations) ||
        !sameMembers(previous.department_ids, next.department_ids)))
  ) {
    changes.push(
      next.kind === "all"
        ? "改为全部组织"
        : next.organizations?.length || next.department_ids?.length
          ? "调整组织范围"
          : "移除组织范围",
    );
  }
  const added = after.packIds.filter((id) => !before.packIds.includes(id)).length;
  const removed = before.packIds.filter((id) => !after.packIds.includes(id)).length;
  if (added || removed)
    changes.push(
      ["权限包", added && `+${added}`, removed && `−${removed}`].filter(Boolean).join(" "),
    );
  return changes;
}

function EditAuthorizationSession({
  user,
  directory,
  currentPrincipal,
  onClose,
  ...permissions
}: Omit<EditAuthorizationSheetProps, "user"> & {
  user: AdminUser;
}): ReactElement {
  const session = useOverlaySession(onClose);
  const formId = useId();
  const updateMutation = useUpdateUserAuthMutation();
  const { reset } = updateMutation;
  const [grant, setGrant] = useState<AuthorizationGrant>(() => ({
    role: user.role,
    orgScope: user.orgScope,
    packIds: user.packIds,
  }));
  const change = (patch: Partial<AuthorizationGrant>) => {
    reset();
    setGrant((current) => ({ ...current, ...patch }));
  };

  const changes = changedGrant(user, grant);
  const selfId = currentPrincipal.userId;
  const isSelf = isSelfAccount(user.id, selfId);

  function changeRole(next: UserRole): void {
    if (!guardSelfRoleChange(user.id, selfId, next).allowed) return;
    change({ role: next });
  }

  async function handleSubmit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (updateMutation.isPending || !changes.length) return;
    if (!guardSelfRoleChange(user.id, selfId, grant.role).allowed) return;
    try {
      await updateMutation.mutateAsync({
        id: user.id,
        revision: user.revision,
        ...permittedGrant(grant),
      });
      toastManager.add({ type: "success", title: `已更新「${user.name}」的权限` });
      session.onOpenChange(false);
    } catch {
      // The form shows why it was turned down.
    }
  }

  const error = errorText(updateMutation.error);

  return (
    <Magpie.Sheet
      {...session}
      busy={updateMutation.isPending}
      title={user.name}
      description={user.banned ? `${user.email} · 已停用，恢复后权限生效` : user.email}
    >
      <Magpie.SheetBody>
        <Form id={formId} onSubmit={(event) => void handleSubmit(event)}>
          <div inert={updateMutation.isPending}>
            <SheetSection>
              <RoleSelect disabled={isSelf} onChange={changeRole} role={grant.role} />
              {isSelf ? <Hint>{SELF_ROLE_DEMOTION_HINT}</Hint> : null}
            </SheetSection>
            <AccessFields
              {...permissions}
              directory={directory}
              grant={grant}
              initialPackIds={user.packIds}
              onChange={change}
            />
          </div>
        </Form>
      </Magpie.SheetBody>
      <FormError>{error}</FormError>
      <Magpie.SheetFooter>
        <span
          aria-live="polite"
          className="mr-auto min-w-0 text-pretty text-caption text-secondary tabular-nums"
        >
          {changes.join(" · ")}
        </span>
        <Magpie.Button
          disabled={updateMutation.isPending}
          onClick={() => session.onOpenChange(false)}
          type="button"
          variant="ghost"
        >
          取消
        </Magpie.Button>
        <Magpie.Button
          form={formId}
          disabled={!changes.length}
          loading={updateMutation.isPending}
          type="submit"
          variant="primary"
        >
          保存权限
        </Magpie.Button>
      </Magpie.SheetFooter>
    </Magpie.Sheet>
  );
}
