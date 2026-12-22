import type { KernelOrgDirectoryView, OrgScope } from "@pa/kernel/protocol";
import type { AdminUser, GrantableSensitivity, PrincipalView } from "@pa/server/console-protocol";
import { type FormEvent, type ReactElement, useEffect, useId, useState } from "react";
import { errorText } from "#/lib/errors";
import { useCreateUserMutation, useUpdateUserAuthMutation } from "#/queries";
import { ROLE_LABELS } from "#/shared/labels";
import {
  Alert,
  AlertTitle,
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
  FieldLabel,
  Form,
  Input,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  Sheet,
  SheetDescription,
  SheetHeader,
  SheetPanel,
  SheetPopup,
  SheetSection,
  SheetTitle,
  toastManager,
} from "#/ui/index";
import { OrgScopeFields, SensitiveScopesEditor } from "./UserPermissionFields";
import {
  guardSelfRoleChange,
  isSelfAccount,
  SELF_ROLE_DEMOTION_HINT,
  USER_ROLE_OPTIONS,
  type UserRole,
} from "./users_guard";
import {
  canSubmitCreateUser,
  type CreateUserForm,
  isUserRole,
  MIN_PASSWORD_LENGTH,
  NEW_USER_FORM,
  pruneSensitiveScopesForRole,
} from "./users_helpers";

export function CreateUserDialog({
  open,
  onOpenChange,
  directory,
  sensitivities,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  directory: KernelOrgDirectoryView | undefined;
  sensitivities: readonly GrantableSensitivity[];
}): ReactElement {
  const idPrefix = useId();
  const createMutation = useCreateUserMutation();
  const { reset } = createMutation;

  const [form, setForm] = useState(NEW_USER_FORM);
  const { name, email, password, role, orgScope, allowDrilldown, sensitiveScopes } = form;
  const change = (patch: Partial<CreateUserForm>) =>
    setForm((current) => ({ ...current, ...patch }));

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
        role,
        orgScope,
        allowDrilldown: role === "analyst" && allowDrilldown,
        sensitiveScopes:
          role === "admin" ? [] : pruneSensitiveScopesForRole(sensitiveScopes, sensitivities, role),
      });
      toastManager.add({ type: "success", title: `已创建用户「${created.name}」` });
      onOpenChange(false);
    } catch {
      // Inline error alert renders mutation failure.
    }
  }

  const error = errorText(createMutation.error);
  const canSubmit = canSubmitCreateUser({ name, email, password });

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>新建用户</DialogTitle>
          <DialogDescription className="sr-only">
            创建成员账号并分配初始角色与数据权限
          </DialogDescription>
        </DialogHeader>
        <Form className="contents" onSubmit={(event) => void handleSubmit(event)}>
          <DialogPanel className="grid gap-5">
            {error ? (
              <Alert variant="error">
                <AlertTitle>{error}</AlertTitle>
              </Alert>
            ) : null}

            <div className="grid gap-4 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor={`${idPrefix}-name`}>姓名</FieldLabel>
                <Input
                  id={`${idPrefix}-name`}
                  maxLength={300}
                  onChange={(event) => change({ name: event.target.value })}
                  placeholder="显示名称"
                  required
                  value={name}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor={`${idPrefix}-email`}>邮箱</FieldLabel>
                <Input
                  id={`${idPrefix}-email`}
                  onChange={(event) => change({ email: event.target.value })}
                  placeholder="name@example.com"
                  required
                  type="email"
                  value={email}
                />
              </Field>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor={`${idPrefix}-password`}>初始密码（至少 8 位）</FieldLabel>
                <Input
                  autoComplete="new-password"
                  id={`${idPrefix}-password`}
                  maxLength={128}
                  minLength={MIN_PASSWORD_LENGTH}
                  onChange={(event) => change({ password: event.target.value })}
                  required
                  type="password"
                  value={password}
                />
              </Field>

              <div className="flex flex-col justify-center">
                <Select
                  items={USER_ROLE_OPTIONS}
                  onValueChange={(next) => {
                    if (isUserRole(next))
                      setForm((current) => ({
                        ...current,
                        role: next,
                        sensitiveScopes: pruneSensitiveScopesForRole(
                          current.sensitiveScopes,
                          sensitivities,
                          next,
                        ),
                      }));
                  }}
                  value={role}
                >
                  <SelectTrigger label="角色">
                    <SelectValue>{ROLE_LABELS[role]}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {USER_ROLE_OPTIONS.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
            </div>

            <OrgScopeFields
              directory={directory}
              label="组织范围"
              maxHeightClassName="max-h-56"
              onChange={(next) => change({ orgScope: next })}
              orgScope={orgScope}
            />

            <SheetSection title="敏感域与实名权限">
              <SensitiveScopesEditor
                domains={sensitivities}
                idPrefix={idPrefix}
                onChange={(next) => change({ sensitiveScopes: next })}
                role={role}
                allowDrilldown={allowDrilldown}
                onDrilldownChange={(next) => change({ allowDrilldown: next })}
                selectedScopes={sensitiveScopes}
              />
            </SheetSection>
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button variant="tertiary" />}>取消</DialogClose>
            <Button
              disabled={!canSubmit}
              loading={createMutation.isPending}
              type="submit"
              variant="primary"
            >
              创建用户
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
  directory: KernelOrgDirectoryView | undefined;
  sensitivities: readonly GrantableSensitivity[];
  currentPrincipal: PrincipalView;
  onClose: () => void;
}): ReactElement {
  const idPrefix = useId();
  const updateMutation = useUpdateUserAuthMutation();
  const { reset } = updateMutation;

  const [role, setRole] = useState<UserRole>("viewer");
  const [orgScope, setOrgScope] = useState<OrgScope>({ kind: "scoped" });
  const [allowDrilldown, setAllowDrilldown] = useState(false);
  const [sensitiveScopes, setSensitiveScopes] = useState<string[]>([]);

  const isSelf = user ? isSelfAccount(user.id, currentPrincipal.userId) : false;

  useEffect(() => {
    if (!user) return;
    reset();
    setRole(user.role);
    setOrgScope(user.orgScope);
    setAllowDrilldown(user.role === "analyst" && user.allowDrilldown);
    setSensitiveScopes(user.role === "admin" ? [] : user.sensitiveScopes);
  }, [user, reset]);

  function handleRoleChange(nextRole: UserRole): void {
    if (!user) return;
    const guard = guardSelfRoleChange(user.id, currentPrincipal.userId, nextRole);
    if (!guard.allowed) return;
    setRole(nextRole);
    setSensitiveScopes((current) => pruneSensitiveScopesForRole(current, sensitivities, nextRole));
  }

  async function handleSubmit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (!user || updateMutation.isPending) return;
    const guard = guardSelfRoleChange(user.id, currentPrincipal.userId, role);
    if (!guard.allowed) return;

    try {
      await updateMutation.mutateAsync({
        id: user.id,
        role,
        orgScope,
        allowDrilldown: role === "analyst" && allowDrilldown,
        sensitiveScopes:
          role === "admin" ? [] : pruneSensitiveScopesForRole(sensitiveScopes, sensitivities, role),
      });
      toastManager.add({ type: "success", title: `已更新「${user.name}」的权限配置` });
      onClose();
    } catch {
      // Inline error alert renders mutation failure.
    }
  }

  const error = errorText(updateMutation.error);

  return (
    <Sheet onOpenChange={(open) => !open && onClose()} open={user != null}>
      <SheetPopup side="right">
        <SheetHeader>
          <SheetTitle>编辑权限</SheetTitle>
          {user ? (
            <SheetDescription>
              {user.name} · {user.email}
            </SheetDescription>
          ) : null}
        </SheetHeader>
        {user ? (
          <Form
            className="flex min-h-0 flex-1 flex-col"
            onSubmit={(event) => void handleSubmit(event)}
          >
            <SheetPanel className="flex flex-col gap-5">
              {error ? (
                <Alert variant="error">
                  <AlertTitle>{error}</AlertTitle>
                </Alert>
              ) : null}

              <SheetSection title="角色">
                <Select
                  disabled={isSelf}
                  items={USER_ROLE_OPTIONS}
                  onValueChange={(next) => {
                    if (isUserRole(next)) {
                      handleRoleChange(next);
                    }
                  }}
                  value={role}
                >
                  <SelectTrigger disabled={isSelf} label="账号角色">
                    <SelectValue>{ROLE_LABELS[role]}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {USER_ROLE_OPTIONS.map((option) => (
                      <SelectItem
                        disabled={isSelf && option.value !== "admin"}
                        key={option.value}
                        value={option.value}
                      >
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
                {isSelf ? (
                  <p className="text-secondary text-2xs">{SELF_ROLE_DEMOTION_HINT}</p>
                ) : null}
              </SheetSection>

              <OrgScopeFields
                directory={directory}
                label="授权范围"
                maxHeightClassName="max-h-72"
                onChange={setOrgScope}
                orgScope={orgScope}
              />

              <SheetSection title="敏感域与实名权限">
                <SensitiveScopesEditor
                  domains={sensitivities}
                  idPrefix={idPrefix}
                  onChange={setSensitiveScopes}
                  role={role}
                  allowDrilldown={allowDrilldown}
                  onDrilldownChange={setAllowDrilldown}
                  selectedScopes={sensitiveScopes}
                />
              </SheetSection>
            </SheetPanel>
            <div className="flex shrink-0 items-center justify-end gap-2 border-trans-10 border-t px-6 py-4">
              <Button onClick={onClose} variant="tertiary">
                取消
              </Button>
              <Button loading={updateMutation.isPending} type="submit" variant="primary">
                保存权限
              </Button>
            </div>
          </Form>
        ) : null}
      </SheetPopup>
    </Sheet>
  );
}
