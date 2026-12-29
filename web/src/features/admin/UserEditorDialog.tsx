import type { AdminUser, AuthorizationGrant, PrincipalView } from "@pa/server/console-protocol";
import { type FormEvent, type ReactElement, useLayoutEffect, useId, useState } from "react";
import { usePageDraft } from "#/shared/page_draft";
import { errorText } from "#/lib/errors";
import { useCreateUserMutation, useUpdateUserAuthMutation } from "#/queries";
import {
  CopyButton,
  useOverlayTarget,
  DialogClose,
  Form,
  FormError,
  Hint,
  Input,
  PasswordInput,
  SheetSection,
  toastManager,
  Button,
  Dialog,
  DialogBody,
  DialogFooter,
  DialogForm,
  Field,
  Sheet,
  SheetBody,
  SheetFooter,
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

type NewUserFields = PermissionPacks & {
  passwordRequired: boolean;
  directory: OrgDirectoryState;
};

export function CreateUserDialog({
  open,
  onOpenChange,
  ...fields
}: NewUserFields & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}): ReactElement {
  const createMutation = useCreateUserMutation();
  const { reset } = createMutation;
  useLayoutEffect(() => {
    if (open) reset();
  }, [open, reset]);

  return (
    <Dialog
      busy={createMutation.isPending}
      title="新建成员"
      size="lg"
      description={<span className="sr-only">创建账号并设置可查看的数据</span>}
      onOpenChange={onOpenChange}
      open={open}
    >
      <NewUserForm {...fields} createMutation={createMutation} close={() => onOpenChange(false)} />
    </Dialog>
  );
}

function NewUserForm({
  createMutation,
  close,
  passwordRequired,
  directory,
  ...permissions
}: NewUserFields & {
  createMutation: ReturnType<typeof useCreateUserMutation>;
  close: () => void;
}) {
  const { reset } = createMutation;
  const [form, setForm] = useState(NEW_USER_FORM);
  const { name, email, password, ...grant } = form;
  usePageDraft(Boolean(name || email || password || changedGrant(NEW_USER_FORM, grant).length));
  const change = (patch: Partial<CreateUserForm>) => {
    reset();
    setForm((current) => ({ ...current, ...patch }));
  };

  async function handleSubmit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (createMutation.isPending) return;
    try {
      const created = await createMutation.mutateAsync({
        name: name.trim(),
        email: email.trim(),
        ...(passwordRequired && { password }),
        ...permittedGrant(grant),
      });
      toastManager.add({ type: "success", title: `已创建成员「${created.name}」` });
      close();
    } catch {
      // The form shows why it was turned down.
    }
  }

  const error = errorText(createMutation.error);
  const emailField = (
    <Field
      className={passwordRequired ? undefined : "sm:col-span-2"}
      validate={(value) => emailProblem(String(value))}
      label={passwordRequired ? "邮箱" : "工作邮箱"}
    >
      <Input
        autoCapitalize="none"
        autoComplete="off"
        inputMode="email"
        onChange={(event) => change({ email: event.target.value })}
        value={email}
      />
    </Field>
  );

  return (
    <DialogForm onSubmit={(event) => void handleSubmit(event)}>
      <DialogBody>
        <div data-expandable-form="" inert={createMutation.isPending}>
          <SheetSection>
            <div className="grid gap-3 sm:grid-cols-2">
              {!passwordRequired && emailField}
              <Field
                validate={(value) => (String(value).trim() ? null : "请填写姓名")}
                label="姓名"
              >
                <Input
                  maxLength={300}
                  onChange={(event) => change({ name: event.target.value })}
                  value={name}
                />
              </Field>
              {passwordRequired && emailField}
              {passwordRequired && (
                <Field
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
                </Field>
              )}
              <RoleSelect onChange={(next) => change({ role: next })} role={grant.role} />
            </div>
          </SheetSection>
          <AccessFields {...permissions} directory={directory} grant={grant} onChange={change} />
        </div>
      </DialogBody>
      <FormError>{error}</FormError>
      <DialogFooter>
        {!passwordRequired && email.trim() && (
          <span className="mr-auto max-h-20 min-w-0 overflow-y-auto wrap-anywhere text-caption text-secondary">
            登录邮箱 {email.trim()}
          </span>
        )}
        <DialogClose disabled={createMutation.isPending} render={<Button variant="tertiary" />}>
          取消
        </DialogClose>
        <Button loading={createMutation.isPending} type="submit" variant="primary">
          创建成员
        </Button>
      </DialogFooter>
    </DialogForm>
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
  const { shown, onClosed } = useOverlayTarget(user);
  const updateMutation = useUpdateUserAuthMutation();
  const { reset } = updateMutation;
  useLayoutEffect(() => {
    if (user) reset();
  }, [user, reset]);
  return (
    <Sheet
      open={user != null}
      onOpenChange={(open) => !open && onClose()}
      onClosed={onClosed}
      busy={updateMutation.isPending}
      title={shown?.name}
      description={shown?.banned ? `${shown.email} · 已停用，恢复后权限生效` : shown?.email}
    >
      {shown && (
        <EditAuthorizationForm
          {...permissions}
          currentPrincipal={currentPrincipal}
          directory={directory}
          key={`${shown.id}@${shown.revision}`}
          onClose={onClose}
          user={shown}
          updateMutation={updateMutation}
        />
      )}
    </Sheet>
  );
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

function EditAuthorizationForm({
  updateMutation,
  user,
  directory,
  currentPrincipal,
  onClose,
  ...permissions
}: Omit<EditAuthorizationSheetProps, "user"> & {
  user: AdminUser;
  updateMutation: ReturnType<typeof useUpdateUserAuthMutation>;
}): ReactElement {
  const formId = useId();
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
  usePageDraft(changes.length > 0);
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
      onClose();
    } catch {
      // The form shows why it was turned down.
    }
  }

  const error = errorText(updateMutation.error);

  return (
    <>
      <SheetBody>
        <div className="mb-3 flex items-center gap-1 text-caption text-secondary">
          <span className="shrink-0">成员 ID</span>
          <code className="min-w-0 select-all wrap-anywhere">{user.id}</code>
          <CopyButton
            iconOnly
            label="复制成员 ID"
            size="icon-xs"
            value={user.id}
            variant="tertiary-subtle"
          />
        </div>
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
      </SheetBody>
      <FormError>{error}</FormError>
      <SheetFooter>
        <span
          aria-live="polite"
          className="mr-auto min-w-0 text-pretty text-caption text-secondary tabular-nums"
        >
          {changes.join(" · ")}
        </span>
        <Button
          unavailable={updateMutation.isPending}
          onClick={onClose}
          type="button"
          variant="tertiary"
        >
          取消
        </Button>
        <Button
          form={formId}
          unavailable={!changes.length}
          loading={updateMutation.isPending}
          type="submit"
          variant="primary"
        >
          保存权限
        </Button>
      </SheetFooter>
    </>
  );
}
