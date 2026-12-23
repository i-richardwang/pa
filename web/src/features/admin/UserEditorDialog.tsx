import type {
  AdminUser,
  AuthorizationGrant,
  GrantableSensitivity,
  PrincipalView,
} from "@pa/server/console-protocol";
import { type FormEvent, type ReactElement, useEffect, useId, useState } from "react";
import { errorText } from "#/lib/errors";
import { useCreateUserMutation, useUpdateUserAuthMutation } from "#/queries";
import {
  Button,
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  Field,
  FieldError,
  FieldLabel,
  Form,
  FormError,
  Hint,
  Input,
  PasswordInput,
  Sheet,
  SheetDescription,
  SheetHeader,
  SheetPanel,
  SheetPopup,
  SheetSection,
  SheetTitle,
  toastManager,
} from "#/ui/index";
import { AccessFields, RoleSelect } from "./UserPermissionFields";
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
  pruneSensitiveScopesForRole,
} from "./users_helpers";
import type { OrgDirectoryState } from "./UserPermissionFields";

export function CreateUserDialog({
  open,
  onOpenChange,
  directory,
  sensitivities,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  directory: OrgDirectoryState;
  sensitivities: readonly GrantableSensitivity[];
}): ReactElement {
  const id = useId();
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
        ...permittedGrant(grant, sensitivities),
      });
      toastManager.add({ type: "success", title: `已创建成员「${created.name}」` });
      onOpenChange(false);
    } catch {
      // The form shows why it was turned down.
    }
  }

  const error = errorText(createMutation.error);

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>新建成员</DialogTitle>
          <DialogDescription className="sr-only">创建账号并设置可查看的数据</DialogDescription>
        </DialogHeader>
        <Form className="contents" onSubmit={(event) => void handleSubmit(event)}>
          <DialogPanel>
            <SheetSection>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field validate={(value) => (String(value).trim() ? null : "请填写姓名")}>
                  <FieldLabel htmlFor={`${id}-name`}>姓名</FieldLabel>
                  <Input
                    id={`${id}-name`}
                    maxLength={300}
                    onChange={(event) => change({ name: event.target.value })}
                    value={name}
                  />
                  <FieldError />
                </Field>
                <Field validate={(value) => emailProblem(String(value))}>
                  <FieldLabel htmlFor={`${id}-email`}>邮箱</FieldLabel>
                  <Input
                    autoCapitalize="none"
                    autoComplete="off"
                    id={`${id}-email`}
                    inputMode="email"
                    onChange={(event) => change({ email: event.target.value })}
                    value={email}
                  />
                  <FieldError />
                </Field>
                <Field className="relative" validate={(value) => passwordProblem(String(value))}>
                  <FieldLabel htmlFor={`${id}-password`}>初始密码（至少 8 位）</FieldLabel>
                  <PasswordInput
                    autoComplete="new-password"
                    id={`${id}-password`}
                    maxLength={128}
                    onChange={(event) => change({ password: event.target.value })}
                    value={password}
                  />
                  <FieldError />
                </Field>
                <RoleSelect
                  onChange={(next) =>
                    change({
                      role: next,
                      sensitiveScopes: pruneSensitiveScopesForRole(
                        grant.sensitiveScopes,
                        sensitivities,
                        next,
                      ),
                    })
                  }
                  role={grant.role}
                />
              </div>
            </SheetSection>
            <AccessFields
              directory={directory}
              domains={sensitivities}
              grant={grant}
              onChange={change}
            />
          </DialogPanel>
          <FormError>{error}</FormError>
          <DialogFooter>
            <DialogClose render={<Button variant="tertiary" />}>取消</DialogClose>
            <Button loading={createMutation.isPending} type="submit" variant="primary">
              创建成员
            </Button>
          </DialogFooter>
        </Form>
      </DialogPopup>
    </Dialog>
  );
}

export function EditAuthorizationSheet({
  user,
  directory,
  sensitivities,
  currentPrincipal,
  onClose,
}: {
  user: AdminUser | null;
  directory: OrgDirectoryState;
  sensitivities: readonly GrantableSensitivity[];
  currentPrincipal: PrincipalView;
  onClose: () => void;
}): ReactElement {
  const updateMutation = useUpdateUserAuthMutation();
  const { reset } = updateMutation;
  const [grant, setGrant] = useState<AuthorizationGrant>(NEW_USER_FORM);
  const change = (patch: Partial<AuthorizationGrant>) => {
    reset();
    setGrant((current) => ({ ...current, ...patch }));
  };

  useEffect(() => {
    if (!user) return;
    reset();
    const { role, orgScope } = user;
    setGrant({
      role,
      orgScope,
      allowDrilldown: role === "analyst" && user.allowDrilldown,
      sensitiveScopes: role === "admin" ? [] : user.sensitiveScopes,
    });
  }, [user, reset]);

  const selfId = currentPrincipal.userId;
  const isSelf = user ? isSelfAccount(user.id, selfId) : false;

  function changeRole(next: UserRole): void {
    if (!user || !guardSelfRoleChange(user.id, selfId, next).allowed) return;
    change({
      role: next,
      sensitiveScopes: pruneSensitiveScopesForRole(grant.sensitiveScopes, sensitivities, next),
    });
  }

  async function handleSubmit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (!user || updateMutation.isPending) return;
    if (!guardSelfRoleChange(user.id, selfId, grant.role).allowed) return;
    try {
      await updateMutation.mutateAsync({ id: user.id, ...permittedGrant(grant, sensitivities) });
      toastManager.add({ type: "success", title: `已更新「${user.name}」的权限` });
      onClose();
    } catch {
      // The form shows why it was turned down.
    }
  }

  const error = errorText(updateMutation.error);

  return (
    <Sheet onOpenChange={(open) => !open && onClose()} open={user != null}>
      <SheetPopup className="max-w-xl" side="right">
        <SheetHeader>
          <SheetTitle>{user?.name}</SheetTitle>
          <SheetDescription>
            {user?.email}
            {user?.banned ? " · 账号已停用，权限在恢复后生效" : null}
          </SheetDescription>
        </SheetHeader>
        {user ? (
          <Form
            className="flex min-h-0 flex-1 flex-col"
            onSubmit={(event) => void handleSubmit(event)}
          >
            <SheetPanel>
              <SheetSection>
                <RoleSelect disabled={isSelf} onChange={changeRole} role={grant.role} />
                {isSelf ? <Hint>{SELF_ROLE_DEMOTION_HINT}</Hint> : null}
              </SheetSection>
              <AccessFields
                directory={directory}
                domains={sensitivities}
                grant={grant}
                onChange={change}
              />
            </SheetPanel>
            <FormError>{error}</FormError>
            <DialogFooter className="mt-auto border-trans-10 border-t-0.5 pt-4">
              <Button onClick={onClose} variant="tertiary">
                取消
              </Button>
              <Button loading={updateMutation.isPending} type="submit" variant="primary">
                保存权限
              </Button>
            </DialogFooter>
          </Form>
        ) : null}
      </SheetPopup>
    </Sheet>
  );
}
