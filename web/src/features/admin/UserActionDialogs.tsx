import type { AdminUser, PrincipalView } from "@pa/server/console-protocol";
import { type FormEvent, type ReactElement, useEffect, useId, useState } from "react";
import { errorText } from "#/lib/errors";
import { useResetUserPasswordMutation, useSetUserBannedMutation } from "#/queries";
import {
  Alert,
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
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
  Hint,
  Input,
  toastManager,
  toastMutationFailure,
} from "#/ui/index";
import { guardSelfBan } from "./users_guard";
import { MIN_PASSWORD_LENGTH } from "./users_helpers";

export function ResetPasswordDialog({
  user,
  onClose,
}: {
  user: AdminUser | null;
  onClose: () => void;
}): ReactElement {
  const inputId = useId();
  const resetMutation = useResetUserPasswordMutation();
  const { reset } = resetMutation;
  const [password, setPassword] = useState("");

  useEffect(() => {
    if (!user) return;
    reset();
    setPassword("");
  }, [user, reset]);

  async function handleSubmit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (!user || password.length < MIN_PASSWORD_LENGTH || resetMutation.isPending) return;
    try {
      await resetMutation.mutateAsync({ id: user.id, password });
      toastManager.add({
        type: "success",
        title: `已重置「${user.name}」的密码`,
        description: "该账号的现有会话已失效，需使用新密码重新登录。",
      });
      onClose();
    } catch {
      // Inline error alert renders mutation failure.
    }
  }

  const error = errorText(resetMutation.error);

  return (
    <Dialog onOpenChange={(open) => !open && onClose()} open={user != null}>
      <DialogPopup className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>重置密码</DialogTitle>
          <DialogDescription className="sr-only">为所选账号设置新的登录密码</DialogDescription>
        </DialogHeader>
        {user ? (
          <Form className="contents" onSubmit={(event) => void handleSubmit(event)}>
            <DialogPanel className="grid gap-4">
              <p className="text-secondary text-xs">
                目标账号：<strong className="font-book text-primary">{user.name}</strong>（
                {user.email}）
              </p>
              <div className="flex flex-col gap-1.5">
                <Field>
                  <FieldLabel htmlFor={inputId}>新密码（至少 8 位）</FieldLabel>
                  <Input
                    aria-describedby={`${inputId}-hint`}
                    autoComplete="new-password"
                    id={inputId}
                    maxLength={128}
                    minLength={MIN_PASSWORD_LENGTH}
                    onChange={(event) => setPassword(event.target.value)}
                    required
                    type="password"
                    value={password}
                  />
                </Field>
                <Hint id={`${inputId}-hint`}>重置后该账号现有登录会话将立即失效。</Hint>
              </div>
              {error ? (
                <Alert variant="error">
                  <AlertTitle>{error}</AlertTitle>
                </Alert>
              ) : null}
            </DialogPanel>
            <DialogFooter>
              <DialogClose render={<Button variant="tertiary" />}>取消</DialogClose>
              <Button
                disabled={password.length < MIN_PASSWORD_LENGTH}
                loading={resetMutation.isPending}
                type="submit"
                variant="primary"
              >
                确认重置
              </Button>
            </DialogFooter>
          </Form>
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}

export function BanUserAlertDialog({
  user,
  currentPrincipal,
  onClose,
}: {
  user: AdminUser | null;
  currentPrincipal: PrincipalView;
  onClose: () => void;
}): ReactElement {
  const reasonId = useId();
  const banMutation = useSetUserBannedMutation();
  const { reset } = banMutation;
  const [reason, setReason] = useState("");

  useEffect(() => {
    if (!user) return;
    reset();
    setReason("");
  }, [user, reset]);

  const willBan = user ? !user.banned : true;
  const guard = user ? guardSelfBan(user.id, currentPrincipal.userId) : { allowed: false };

  async function handleConfirm(): Promise<void> {
    if (!user || !guard.allowed || banMutation.isPending) return;
    try {
      await banMutation.mutateAsync({
        id: user.id,
        banned: willBan,
        ...(willBan && reason.trim() ? { reason: reason.trim() } : {}),
      });
      toastManager.add({
        type: "success",
        title: willBan ? `已封禁账号「${user.name}」` : `已解除「${user.name}」的封禁`,
      });
      onClose();
    } catch (error) {
      toastMutationFailure(willBan ? "封禁账号失败" : "解封账号失败", error);
    }
  }

  return (
    <AlertDialog onOpenChange={(open) => !open && onClose()} open={user != null}>
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {user
              ? willBan
                ? `封禁「${user.name}」？`
                : `解除封禁「${user.name}」？`
              : "确认操作"}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {willBan
              ? "封禁后该成员将被立即登出，且无法继续访问控制台或调用分析接口。"
              : "解除封禁后该成员可恢复登录并按现有权限访问数据。"}
          </AlertDialogDescription>
        </AlertDialogHeader>

        {user && willBan ? (
          <div className="px-6 pb-2">
            <Field>
              <FieldLabel htmlFor={reasonId}>封禁原因（可选）</FieldLabel>
              <Input
                id={reasonId}
                maxLength={200}
                onChange={(event) => setReason(event.target.value)}
                placeholder="例如：账号离职停用"
                value={reason}
              />
            </Field>
          </div>
        ) : null}

        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="tertiary" />}>取消</AlertDialogClose>
          <Button
            disabled={!guard.allowed}
            loading={banMutation.isPending}
            onClick={() => void handleConfirm()}
            variant={willBan ? "primary-destructive" : "primary"}
          >
            {willBan ? "确认封禁" : "确认解封"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
